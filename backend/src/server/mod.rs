pub mod rest;
pub mod ws;

use crate::{
    engine::EngineHandle,
    feeds::{self, FeedConnectionStatus, MarketFeedProvider},
    types::raw::RawMarketEvent,
};
use axum::Router;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio::sync::{broadcast, mpsc, watch, RwLock};
use tokio_util::sync::CancellationToken;

#[derive(Clone)]
pub struct AppState {
    pub engine: Arc<EngineHandle>,
    pub db: Arc<Mutex<rusqlite::Connection>>,
    pub feed_config: Arc<RwLock<FeedConfiguration>>,
    pub feed_status: Arc<RwLock<FeedStatus>>,
    pub feed_config_tx: watch::Sender<FeedConfiguration>,
    pub feed_status_tx: broadcast::Sender<FeedStatus>,
    pub market_tx: mpsc::Sender<RawMarketEvent>,
    pub replay: Arc<Mutex<Option<ReplayControl>>>,
    pub oauth_states: Arc<Mutex<HashMap<String, Instant>>>,
}

pub struct ReplayControl {
    pub id: String,
    pub cancel: CancellationToken,
    pub pause_tx: watch::Sender<bool>,
    pub session_date: String,
    pub speed: f64,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FeedConfiguration {
    pub provider: String,
    pub fyers_app_id: Option<String>,
    pub fyers_secret_key: Option<String>,
    pub fyers_redirect_uri: String,
    pub fyers_access_token: Option<String>,
    pub fyers_token_date: Option<String>,
    pub angel_api_key: Option<String>,
    pub angel_client_code: Option<String>,
    pub angel_password: Option<String>,
    pub angel_totp_secret: Option<String>,
}

impl FeedConfiguration {
    pub(crate) fn credentials_ready(&self) -> bool {
        match self.provider.as_str() {
            "fyers" => present(&self.fyers_app_id) && present(&self.fyers_access_token),
            "angel_one" => {
                present(&self.angel_api_key)
                    && present(&self.angel_client_code)
                    && present(&self.angel_password)
                    && present(&self.angel_totp_secret)
            }
            _ => false,
        }
    }

    fn missing_credentials_error(&self) -> String {
        match self.provider.as_str() {
            "fyers" => "Standby: connect FYERS or start a SQLite replay.".into(),
            "replay" => "Replay is stopped. Start a SQLite session or connect FYERS.".into(),
            "standby" => {
                "No SQLite replay session is available. Connect FYERS or add recorded ticks.".into()
            }
            "angel_one" => {
                "Angel One SmartAPI is not configured in this build. Connect FYERS instead.".into()
            }
            _ => format!("Unsupported feed provider '{}'.", self.provider),
        }
    }
}

fn present(value: &Option<String>) -> bool {
    value.as_ref().is_some_and(|value| !value.trim().is_empty())
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FeedStatus {
    pub mode: String,
    pub provider: Option<String>,
    pub connected: bool,
    pub latency_ms: i64,
    pub tps: i64,
    pub resolved_symbol: Option<String>,
    pub last_error: Option<String>,
}

impl FeedStatus {
    pub fn for_configuration(config: &FeedConfiguration) -> Self {
        let ready = config.credentials_ready();
        Self {
            mode: if ready { "CONNECTING" } else { "STANDBY" }.into(),
            provider: Some(config.provider.clone()),
            connected: false,
            latency_ms: 0,
            tps: 0,
            resolved_symbol: None,
            last_error: (!ready).then(|| config.missing_credentials_error()),
        }
    }
}

async fn publish_status(state: &AppState, status: FeedStatus) {
    *state.feed_status.write().await = status.clone();
    let _ = state.feed_status_tx.send(status);
}

pub async fn run_feed_supervisor(
    state: AppState,
    mut config_rx: watch::Receiver<FeedConfiguration>,
) {
    loop {
        let configuration = config_rx.borrow().clone();
        let cancellation = CancellationToken::new();
        let feed_state = state.clone();
        let feed_cancel = cancellation.clone();
        let mut feed_task =
            tokio::spawn(
                async move { run_configuration(feed_state, configuration, feed_cancel).await },
            );

        tokio::select! {
            changed = config_rx.changed() => {
                cancellation.cancel();
                feed_task.abort();
                if changed.is_err() {
                    return;
                }
            }
            result = &mut feed_task => {
                let retry = match result {
                    Ok(retry) => retry,
                    Err(error) => {
                        tracing::error!(%error, "Feed supervisor task failed");
                        true
                    }
                };
                if retry {
                    tokio::select! {
                        changed = config_rx.changed() => if changed.is_err() { return; },
                        _ = tokio::time::sleep(Duration::from_secs(5)) => {}
                    }
                } else if config_rx.changed().await.is_err() {
                    return;
                }
            }
        }
    }
}

async fn run_configuration(
    state: AppState,
    config: FeedConfiguration,
    shutdown: CancellationToken,
) -> bool {
    if matches!(config.provider.as_str(), "replay" | "standby") {
        return false;
    }

    if !config.credentials_ready() {
        publish_status(&state, FeedStatus::for_configuration(&config)).await;
        return false;
    }

    let provider: Box<dyn MarketFeedProvider> = match config.provider.as_str() {
        "fyers" => Box::new(feeds::fyers::FyersProvider {
            app_id: config.fyers_app_id.unwrap_or_default(),
            access_token: config.fyers_access_token.unwrap_or_default(),
        }),
        "angel_one" => Box::new(feeds::angel_one::AngelOneProvider),
        _ => {
            publish_status(&state, FeedStatus::for_configuration(&config)).await;
            return false;
        }
    };

    publish_status(
        &state,
        FeedStatus {
            mode: "CONNECTING".into(),
            provider: Some(config.provider.clone()),
            connected: false,
            latency_ms: 0,
            tps: 0,
            resolved_symbol: None,
            last_error: None,
        },
    )
    .await;

    let resolved = tokio::select! {
        _ = shutdown.cancelled() => return false,
        result = tokio::time::timeout(Duration::from_secs(20), provider.resolve_active_nifty_future()) => {
            match result {
                Ok(Ok(instrument)) => instrument,
                Ok(Err(error)) => {
                    publish_status(&state, failed_status(&config.provider, None, error)).await;
                    return true;
                }
                Err(_) => {
                    publish_status(&state, failed_status(
                        &config.provider,
                        None,
                        "Timed out resolving the active NIFTY futures contract.".into(),
                    )).await;
                    return true;
                }
            }
        }
    };

    tracing::info!(provider = %config.provider, symbol = %resolved.symbol, "Resolved active NIFTY futures contract");
    let symbol = resolved.symbol.clone();
    publish_status(
        &state,
        FeedStatus {
            mode: "CONNECTING".into(),
            provider: Some(config.provider.clone()),
            connected: false,
            latency_ms: 0,
            tps: 0,
            resolved_symbol: Some(symbol.clone()),
            last_error: None,
        },
    )
    .await;

    tracing::info!(provider = %config.provider, symbol = %symbol, "Starting broker market stream");
    let (status_tx, mut status_rx) = mpsc::channel::<FeedConnectionStatus>(16);
    let status_state = state.clone();
    let status_provider = config.provider.clone();
    let status_symbol = symbol.clone();
    let status_task = tokio::spawn(async move {
        while let Some(status) = status_rx.recv().await {
            publish_status(
                &status_state,
                FeedStatus {
                    mode: if status.connected { "LIVE" } else { "OFFLINE" }.into(),
                    provider: Some(status_provider.clone()),
                    connected: status.connected,
                    latency_ms: status.latency_ms,
                    tps: status.tps,
                    resolved_symbol: Some(status_symbol.clone()),
                    last_error: status.error,
                },
            )
            .await;
        }
    });
    if let Err(error) = provider
        .run_stream(
            resolved,
            state.market_tx.clone(),
            status_tx,
            shutdown.clone(),
        )
        .await
    {
        status_task.abort();
        let retry = !shutdown.is_cancelled() && !error.contains("not implemented");
        if !shutdown.is_cancelled() {
            tracing::error!(provider = %config.provider, error = %error, "Broker market stream failed");
            publish_status(&state, failed_status(&config.provider, Some(symbol), error)).await;
        }
        retry
    } else {
        status_task.abort();
        false
    }
}

fn failed_status(provider: &str, symbol: Option<String>, error: String) -> FeedStatus {
    FeedStatus {
        mode: "OFFLINE".into(),
        provider: Some(provider.into()),
        connected: false,
        latency_ms: 0,
        tps: 0,
        resolved_symbol: symbol,
        last_error: Some(error),
    }
}

pub async fn update_feed_status(state: &AppState, status: FeedStatus) {
    publish_status(state, status).await;
}

pub fn router(state: AppState) -> Router {
    Router::new()
        .route(
            "/api/auth/fyers/login",
            axum::routing::get(rest::fyers_login),
        )
        .route(
            "/api/auth/fyers/callback",
            axum::routing::get(rest::fyers_callback),
        )
        .route("/api/auth/logout", axum::routing::post(rest::fyers_logout))
        .route("/api/health", axum::routing::get(rest::health))
        .route(
            "/api/config/feed",
            axum::routing::get(rest::get_feed_config).post(rest::save_feed_config),
        )
        .route("/api/bootstrap", axum::routing::get(rest::bootstrap))
        .route(
            "/api/replay/sessions",
            axum::routing::get(rest::replay_sessions),
        )
        .route("/api/replay/start", axum::routing::post(rest::replay_start))
        .route("/api/replay/pause", axum::routing::post(rest::replay_pause))
        .route(
            "/api/replay/resume",
            axum::routing::post(rest::replay_resume),
        )
        .route(
            "/api/replay/restart",
            axum::routing::post(rest::replay_restart),
        )
        .route("/api/replay/stop", axum::routing::post(rest::replay_stop))
        .route("/ws/stream", axum::routing::get(ws::stream))
        .with_state(state)
}
