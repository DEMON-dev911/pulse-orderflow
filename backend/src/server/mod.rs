pub mod rest;
pub mod ws;

use crate::{
    engine::{EngineCommand, EngineHandle},
    feeds::{
        self,
        angel_one::{AngelCredentials, AngelOneProvider, AngelSession},
        FeedConnectionStatus, MarketFeedProvider,
    },
    market_hours,
    storage::{historical, writer::PersistItem},
    types::{price::PriceTicks, raw::RawMarketEvent},
};
use axum::Router;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    sync::{atomic::AtomicU64, Arc, Mutex},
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
    pub persist_tx: mpsc::Sender<PersistItem>,
    pub replay: Arc<Mutex<Option<ReplayControl>>>,
    pub oauth_states: Arc<Mutex<HashMap<String, Instant>>>,
    pub angel_session: Arc<RwLock<Option<AngelSession>>>,
    pub reconnect_seq: Arc<AtomicU64>,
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
            "angel_one" => self.missing_angel_vars().is_empty(),
            _ => false,
        }
    }

    pub(crate) fn missing_angel_vars(&self) -> Vec<&'static str> {
        let mut missing = Vec::new();
        if !present(&self.angel_api_key) {
            missing.push("ANGEL_API_KEY");
        }
        if !present(&self.angel_client_code) {
            missing.push("ANGEL_CLIENT_CODE");
        }
        if !present(&self.angel_password) {
            missing.push("ANGEL_PASSWORD");
        }
        if !present(&self.angel_totp_secret) {
            missing.push("ANGEL_TOTP_SECRET");
        }
        missing
    }

    fn missing_credentials_error(&self) -> String {
        match self.provider.as_str() {
            "angel_one" => {
                let missing = self.missing_angel_vars();
                format!(
                    "Missing required Angel One credentials in backend/.env: {}.",
                    missing.join(", ")
                )
            }
            "fyers" => "Standby: connect FYERS or switch to Angel One SmartAPI.".into(),
            "replay" => "Replay is stopped. Start a SQLite session or reconnect Angel One.".into(),
            "standby" => {
                "No SQLite replay session is available. Reconnect Angel One or add recorded ticks."
                    .into()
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
    pub lot_size: Option<i64>,
    pub session_date: Option<String>,
    pub is_estimated_delta: bool,
    pub market_open: bool,
    pub last_error: Option<String>,
}

impl FeedStatus {
    pub fn for_configuration(config: &FeedConfiguration) -> Self {
        let ready = config.credentials_ready();
        let market_open =
            market_hours::state_at(chrono::Utc::now().timestamp_millis()) == market_hours::MarketState::Live;
        let mode = if ready {
            "CONNECTING"
        } else if config.provider == "angel_one" {
            "AUTH_REQUIRED"
        } else {
            "STANDBY"
        };
        Self {
            mode: mode.into(),
            provider: Some(config.provider.clone()),
            connected: false,
            latency_ms: 0,
            tps: 0,
            resolved_symbol: None,
            lot_size: None,
            session_date: None,
            is_estimated_delta: false,
            market_open,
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
                let retry_delay = match result {
                    Ok(delay) => delay,
                    Err(error) => {
                        tracing::error!(%error, "Feed supervisor task failed");
                        Some(Duration::from_secs(15))
                    }
                };
                if let Some(delay) = retry_delay {
                    tokio::select! {
                        changed = config_rx.changed() => if changed.is_err() { return; },
                        _ = tokio::time::sleep(delay) => {}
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
) -> Option<Duration> {
    if matches!(config.provider.as_str(), "replay" | "standby") {
        return None;
    }

    if !config.credentials_ready() {
        publish_status(&state, FeedStatus::for_configuration(&config)).await;
        return None;
    }

    if config.provider == "angel_one" {
        return run_angel_one(state, config, shutdown).await;
    }

    if config.provider != "fyers" {
        publish_status(&state, FeedStatus::for_configuration(&config)).await;
        return None;
    }

    let provider = feeds::fyers::FyersProvider {
        app_id: config.fyers_app_id.clone().unwrap_or_default(),
        access_token: config.fyers_access_token.clone().unwrap_or_default(),
    };

    publish_status(&state, FeedStatus::for_configuration(&config)).await;

    let resolved = tokio::select! {
        _ = shutdown.cancelled() => return None,
        result = tokio::time::timeout(Duration::from_secs(20), provider.resolve_active_nifty_future()) => {
            match result {
                Ok(Ok(instrument)) => instrument,
                Ok(Err(error)) => {
                    publish_status(&state, failed_status(&config.provider, "OFFLINE", None, None, error)).await;
                    return Some(Duration::from_secs(10));
                }
                Err(_) => {
                    publish_status(&state, failed_status(
                        &config.provider,
                        "OFFLINE",
                        None,
                        None,
                        "Timed out resolving the active NIFTY futures contract.".into(),
                    )).await;
                    return Some(Duration::from_secs(10));
                }
            }
        }
    };

    let symbol = resolved.symbol.clone();
    let _ = state
        .engine
        .tx
        .send(EngineCommand::SetInstrument {
            symbol: symbol.clone(),
        })
        .await;
    let market_open =
        market_hours::state_at(chrono::Utc::now().timestamp_millis()) == market_hours::MarketState::Live;
    publish_status(
        &state,
        FeedStatus {
            mode: "CONNECTING".into(),
            provider: Some(config.provider.clone()),
            connected: false,
            latency_ms: 0,
            tps: 0,
            resolved_symbol: Some(symbol.clone()),
            lot_size: (resolved.lot_size > 0).then_some(resolved.lot_size),
            session_date: None,
            is_estimated_delta: false,
            market_open,
            last_error: None,
        },
    )
    .await;

    let (status_tx, mut status_rx) = mpsc::channel::<FeedConnectionStatus>(16);
    let status_state = state.clone();
    let status_provider = config.provider.clone();
    let status_symbol = symbol.clone();
    let status_task = tokio::spawn(async move {
        while let Some(status) = status_rx.recv().await {
            let market_open = market_hours::state_at(chrono::Utc::now().timestamp_millis())
                == market_hours::MarketState::Live;
            publish_status(
                &status_state,
                FeedStatus {
                    mode: if status.connected { "LIVE" } else { "OFFLINE" }.into(),
                    provider: Some(status_provider.clone()),
                    connected: status.connected,
                    latency_ms: status.latency_ms,
                    tps: status.tps,
                    resolved_symbol: Some(status_symbol.clone()),
                    lot_size: None,
                    session_date: None,
                    is_estimated_delta: false,
                    market_open,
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
        if !shutdown.is_cancelled() {
            tracing::error!(provider = %config.provider, error = %error, "Broker market stream failed");
            publish_status(
                &state,
                failed_status(&config.provider, "OFFLINE", Some(symbol), None, error),
            )
            .await;
            return Some(Duration::from_secs(10));
        }
        None
    } else {
        status_task.abort();
        None
    }
}

async fn run_angel_one(
    state: AppState,
    config: FeedConfiguration,
    shutdown: CancellationToken,
) -> Option<Duration> {
    let creds = AngelCredentials {
        api_key: config.angel_api_key.clone().unwrap_or_default(),
        client_code: config.angel_client_code.clone().unwrap_or_default(),
        password: config.angel_password.clone().unwrap_or_default(),
        totp_secret: config.angel_totp_secret.clone().unwrap_or_default(),
    };
    let provider = AngelOneProvider::new(creds, Some(state.persist_tx.clone()));
    if let Some(existing) = state.angel_session.read().await.clone() {
        *provider.session.write().await = Some(existing);
    }

    let market_open =
        market_hours::state_at(chrono::Utc::now().timestamp_millis()) == market_hours::MarketState::Live;

    publish_status(
        &state,
        FeedStatus {
            mode: "CONNECTING".into(),
            provider: Some("angel_one".into()),
            connected: false,
            latency_ms: 0,
            tps: 0,
            resolved_symbol: None,
            lot_size: None,
            session_date: None,
            is_estimated_delta: false,
            market_open,
            last_error: None,
        },
    )
    .await;

    // 1. Resolve active near-month NIFTY Futures contract (allow generous timeout for ~37 MB download)
    let resolved = tokio::select! {
        _ = shutdown.cancelled() => return None,
        result = tokio::time::timeout(Duration::from_secs(180), provider.resolve_active_nifty_future()) => {
            match result {
                Ok(Ok(instrument)) => instrument,
                Ok(Err(error)) => {
                    tracing::error!(error = %error, "Angel One scrip master resolution failed");
                    publish_status(&state, failed_status("angel_one", "OFFLINE", None, None, error)).await;
                    return Some(Duration::from_secs(60));
                }
                Err(_) => {
                    publish_status(
                        &state,
                        failed_status(
                            "angel_one",
                            "OFFLINE",
                            None,
                            None,
                            "Timed out resolving active NIFTY futures contract from Angel One scrip master.".into(),
                        ),
                    )
                    .await;
                    return Some(Duration::from_secs(60));
                }
            }
        }
    };

    let symbol = resolved.symbol.clone();
    let lot_size = (resolved.lot_size > 0).then_some(resolved.lot_size);
    tracing::info!(
        symbol = %symbol,
        token = %resolved.token,
        lot_size = resolved.lot_size,
        "Resolved active NIFTY futures contract from Angel One"
    );
    let _ = state
        .engine
        .tx
        .send(EngineCommand::SetInstrument {
            symbol: symbol.clone(),
        })
        .await;

    publish_status(
        &state,
        FeedStatus {
            mode: "CONNECTING".into(),
            provider: Some("angel_one".into()),
            connected: false,
            latency_ms: 0,
            tps: 0,
            resolved_symbol: Some(symbol.clone()),
            lot_size,
            session_date: None,
            is_estimated_delta: false,
            market_open,
            last_error: None,
        },
    )
    .await;

    // 2. Authenticate TOTP session (in-memory only)
    let session = tokio::select! {
        _ = shutdown.cancelled() => return None,
        res = provider.ensure_session(false) => res,
    };
    let session = match session {
        Ok(s) => {
            *state.angel_session.write().await = Some(s.clone());
            s
        }
        Err(error) => {
            tracing::error!(error = %error, "Angel One SmartAPI authentication failed");
            let mode = if error.contains("Base32") || error.contains("empty") {
                "AUTH_REQUIRED"
            } else {
                "OFFLINE"
            };
            publish_status(
                &state,
                failed_status("angel_one", mode, Some(symbol), lot_size, error),
            )
            .await;
            return Some(Duration::from_secs(if mode == "AUTH_REQUIRED" { 120 } else { 30 }));
        }
    };

    // 3. Determine whether historical hydration is needed (after-hours, weekend, or 0 bars today)
    let today_ist = feeds::angel_one::today_ist();
    let today_str = today_ist.format("%Y-%m-%d").to_string();
    let recorded_today = state
        .db
        .lock()
        .ok()
        .map(|db| {
            let ticks: i64 = db
                .query_row(
                    "SELECT COUNT(*) FROM raw_ticks WHERE session_date = ?1",
                    [&today_str],
                    |row| row.get(0),
                )
                .unwrap_or(0);
            let hist = historical::count_candles_for_date(&db, &today_str);
            (ticks, hist)
        })
        .unwrap_or((0, 0));

    let mut hydrated_date: Option<String> = None;
    let mut hydration_error: Option<String> = None;

    let need_hydration = !market_open || (recorded_today.0 == 0 && recorded_today.1 == 0);
    if need_hydration {
        // First check SQLite historical cache so restarts do NOT re-hit SmartAPI
        let cached = state
            .db
            .lock()
            .ok()
            .and_then(|db| historical::latest_cached_session(&db, &symbol).ok().flatten());

        let expected_latest = feeds::angel_one::candidate_trading_dates(today_ist, 1)
            .into_iter()
            .next()
            .map(|d| d.format("%Y-%m-%d").to_string());

        let use_cache = cached.as_ref().is_some_and(|(cached_date, candles)| {
            !candles.is_empty()
                && (!market_open
                    && expected_latest
                        .as_deref()
                        .is_some_and(|exp| cached_date.as_str() >= exp))
        });

        let hist_result = if use_cache {
            let (date, candles) = cached.unwrap();
            tracing::info!(symbol = %symbol, session_date = %date, bars = candles.len(), "Loaded cached historical candles from SQLite");
            Ok((date, candles))
        } else {
            tracing::info!(symbol = %symbol, "Fetching real 1-minute historical candles from Angel One getCandleData");
            match provider
                .fetch_latest_session_candles(&resolved.token, today_ist)
                .await
            {
                Ok((date, candles)) => {
                    if let Ok(mut db) = state.db.lock() {
                        if let Err(err) = historical::save_candles(&mut db, &symbol, &date, &candles)
                        {
                            tracing::warn!(error = %err, "Could not cache historical candles in SQLite");
                        }
                    }
                    Ok((date, candles))
                }
                Err(err) => {
                    if let Some((date, candles)) = cached {
                        tracing::warn!(
                            error = %err,
                            session_date = %date,
                            "SmartAPI getCandleData failed; falling back to latest cached SQLite candles"
                        );
                        hydration_error = Some(err);
                        Ok((date, candles))
                    } else {
                        Err(err)
                    }
                }
            }
        };

        match hist_result {
            Ok((date, candles)) => {
                let prev_close = candles
                    .first()
                    .map(|c| PriceTicks(c.open_paise).to_f64())
                    .unwrap_or(0.0);
                let _ = state.persist_tx.try_send(PersistItem::Session {
                    session_date: date.clone(),
                    symbol: symbol.clone(),
                    provider: "angel_one".into(),
                    open_oi: 0,
                    prev_close,
                    created_at: chrono::Utc::now().timestamp_millis(),
                });
                let bar_count = candles.len();
                let _ = state
                    .engine
                    .tx
                    .send(EngineCommand::LoadHistoricalCandles {
                        symbol: symbol.clone(),
                        session_date: date.clone(),
                        candles,
                        prev_close,
                    })
                    .await;
                hydrated_date = Some(date.clone());
                tracing::info!(symbol = %symbol, session_date = %date, bars = bar_count, "Hydrated terminal with real historical candles");
            }
            Err(err) => {
                tracing::warn!(error = %err, "Could not hydrate historical candles from Angel One");
                hydration_error = Some(err);
            }
        }
    }

    // 4. If NSE is closed, stay in HISTORY mode cleanly without opening a dead loop
    if !market_open {
        let mode = if hydrated_date.is_some() {
            "HISTORY"
        } else {
            "OFFLINE"
        };
        publish_status(
            &state,
            FeedStatus {
                mode: mode.into(),
                provider: Some("angel_one".into()),
                connected: hydrated_date.is_some(),
                latency_ms: 0,
                tps: 0,
                resolved_symbol: Some(symbol),
                lot_size,
                session_date: hydrated_date,
                is_estimated_delta: true,
                market_open: false,
                last_error: hydration_error,
            },
        )
        .await;
        // Re-check periodically (every 60s) so when market opens at 09:15 IST it seamlessly connects live
        let _ = session;
        return Some(Duration::from_secs(60));
    }

    // 5. Market is LIVE: run WebSocket 2.0 SnapQuote stream
    let (status_tx, mut status_rx) = mpsc::channel::<FeedConnectionStatus>(16);
    let status_state = state.clone();
    let status_symbol = symbol.clone();
    let status_lot = lot_size;
    let status_task = tokio::spawn(async move {
        while let Some(status) = status_rx.recv().await {
            let market_open = market_hours::state_at(chrono::Utc::now().timestamp_millis())
                == market_hours::MarketState::Live;
            publish_status(
                &status_state,
                FeedStatus {
                    mode: if status.connected { "LIVE" } else { "OFFLINE" }.into(),
                    provider: Some("angel_one".into()),
                    connected: status.connected,
                    latency_ms: status.latency_ms,
                    tps: status.tps,
                    resolved_symbol: Some(status_symbol.clone()),
                    lot_size: status_lot,
                    session_date: Some(feeds::angel_one::today_ist().format("%Y-%m-%d").to_string()),
                    is_estimated_delta: true,
                    market_open,
                    last_error: status.error,
                },
            )
            .await;
        }
    });

    let stream_res = provider
        .run_stream(
            resolved,
            state.market_tx.clone(),
            status_tx,
            shutdown.clone(),
        )
        .await;
    status_task.abort();

    if let Err(error) = stream_res {
        if !shutdown.is_cancelled() {
            tracing::error!(error = %error, "Angel One WebSocket 2.0 stream failed");
            publish_status(
                &state,
                failed_status("angel_one", "OFFLINE", Some(symbol), lot_size, error),
            )
            .await;
            return Some(Duration::from_secs(15));
        }
    }
    None
}

fn failed_status(
    provider: &str,
    mode: &str,
    symbol: Option<String>,
    lot_size: Option<i64>,
    error: String,
) -> FeedStatus {
    let market_open =
        market_hours::state_at(chrono::Utc::now().timestamp_millis()) == market_hours::MarketState::Live;
    FeedStatus {
        mode: mode.into(),
        provider: Some(provider.into()),
        connected: false,
        latency_ms: 0,
        tps: 0,
        resolved_symbol: symbol,
        lot_size,
        session_date: None,
        is_estimated_delta: false,
        market_open,
        last_error: Some(error),
    }
}

pub async fn update_feed_status(state: &AppState, status: FeedStatus) {
    publish_status(state, status).await;
}

pub fn router(state: AppState) -> Router {
    Router::new()
        .route(
            "/api/auth/angel/reconnect",
            axum::routing::post(rest::angel_reconnect),
        )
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
