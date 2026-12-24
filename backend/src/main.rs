#![allow(dead_code)]

mod config;
mod engine;
mod feeds;
mod market_hours;
mod server;
mod storage;
mod types;

use server::{router, AppState, FeedConfiguration, FeedStatus};
use std::{
    collections::HashMap,
    fs,
    path::PathBuf,
    sync::{Arc, Mutex},
};

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    tracing_subscriber::fmt()
        .with_env_filter(tracing_subscriber::EnvFilter::from_default_env())
        .init();

    let backend_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let env_path = backend_dir.join(".env");
    if !env_path.exists() {
        fs::copy(backend_dir.join(".env.example"), &env_path)?;
        tracing::info!("Created backend/.env from .env.example");
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&env_path, fs::Permissions::from_mode(0o600))?;
    }
    dotenvy::from_path(&env_path)?;

    let config = config::Config::from_env()?;
    let db = storage::open(&config.sqlite_path)?;
    let (market_tx, market_rx) = tokio::sync::mpsc::channel(65_536);
    let (persist_tx, persist_rx) = tokio::sync::mpsc::channel(65_536);
    storage::writer::spawn_writer(persist_rx, config.sqlite_path.clone());
    let engine = engine::spawn_engine(market_rx);
    let feed_config = FeedConfiguration {
        provider: config.feed_provider,
        fyers_app_id: config.fyers_app_id,
        fyers_secret_key: config.fyers_secret_key,
        fyers_redirect_uri: config.fyers_redirect_uri,
        fyers_access_token: config.fyers_access_token,
        fyers_token_date: config.fyers_token_date,
        angel_api_key: config.angel_api_key,
        angel_client_code: config.angel_client_code,
        angel_password: config.angel_password,
        angel_totp_secret: config.angel_totp_secret,
    };
    let initial_status = FeedStatus::for_configuration(&feed_config);
    let (feed_config_tx, feed_config_rx) = tokio::sync::watch::channel(feed_config.clone());
    let (feed_status_tx, _) = tokio::sync::broadcast::channel(32);

    let state = AppState {
        engine: Arc::new(engine),
        db: Arc::new(Mutex::new(db)),
        feed_config: Arc::new(tokio::sync::RwLock::new(feed_config.clone())),
        feed_status: Arc::new(tokio::sync::RwLock::new(initial_status)),
        feed_config_tx,
        feed_status_tx,
        market_tx,
        persist_tx,
        replay: Arc::new(Mutex::new(None)),
        oauth_states: Arc::new(Mutex::new(HashMap::new())),
        angel_session: Arc::new(tokio::sync::RwLock::new(None)),
        reconnect_seq: Arc::new(std::sync::atomic::AtomicU64::new(0)),
    };

    // For FYERS, preserve existing off-hours replay fallback behavior.
    // For Angel One, the feed supervisor handles both live streaming and after-hours/weekend historical hydration.
    let now = chrono::Utc::now().timestamp_millis();
    let market_is_live = market_hours::state_at(now) == market_hours::MarketState::Live;
    if feed_config.provider == "fyers" && (!feed_config.credentials_ready() || !market_is_live) {
        if !server::rest::start_latest_replay(&state).await {
            let mut standby = state.feed_config.read().await.clone();
            standby.provider = "standby".into();
            *state.feed_config.write().await = standby.clone();
            let _ = state.feed_config_tx.send(standby.clone());
            server::update_feed_status(&state, FeedStatus::for_configuration(&standby)).await;
        }
    }

    tokio::spawn(server::run_feed_supervisor(state.clone(), feed_config_rx));
    let app = router(state).layer(
        tower_http::cors::CorsLayer::new()
            .allow_origin([
                "http://localhost:3000".parse()?,
                "http://127.0.0.1:3000".parse()?,
                "http://[::1]:3000".parse()?,
            ])
            .allow_methods([
                axum::http::Method::GET,
                axum::http::Method::POST,
                axum::http::Method::OPTIONS,
            ])
            .allow_headers([axum::http::header::CONTENT_TYPE]),
    );
    let addr = format!("{}:{}", config.host, config.port);
    let listener = tokio::net::TcpListener::bind(&addr).await?;
    tracing::info!(
        provider = %feed_config.provider,
        addr = %addr,
        "Pulse backend listening"
    );

    axum::serve(listener, app)
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await?;
    Ok(())
}
