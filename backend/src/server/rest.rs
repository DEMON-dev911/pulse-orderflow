use super::{update_feed_status, AppState, FeedStatus, ReplayControl};
use crate::{
    engine::EngineCommand,
    market_hours,
    storage::replay::{self, ReplaySession},
    types::{
        price::PriceTicks,
        raw::{AggressorSide, RawMarketEvent},
    },
};
use axum::{
    body::Body,
    extract::{Query, State},
    http::{header::LOCATION, HeaderValue, StatusCode},
    response::Response,
    Json,
};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::PathBuf,
    time::{Duration, Instant},
};
use tokio::sync::watch;
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

const OAUTH_STATE_TTL: Duration = Duration::from_secs(600);
const FRONTEND_URL: &str = "http://localhost:3000/?connected=1";
const FRONTEND_AUTH_ERROR_URL: &str = "http://localhost:3000/?auth=failed";

fn redirect_found(location: &str) -> Response {
    let mut response = Response::new(Body::empty());
    *response.status_mut() = StatusCode::FOUND;
    response.headers_mut().insert(
        LOCATION,
        HeaderValue::try_from(location).expect("redirect location must be a valid header value"),
    );
    response
}

async fn report_oauth_error(state: &AppState, message: String) -> Response {
    let mut status = state.feed_status.read().await.clone();
    status.last_error = Some(message.clone());
    update_feed_status(state, status).await;
    tracing::warn!(error = %message, "FYERS OAuth failed");
    redirect_found(FRONTEND_AUTH_ERROR_URL)
}

pub async fn fyers_login(State(state): State<AppState>) -> Result<Response, (StatusCode, String)> {
    let config = state.feed_config.read().await.clone();
    let app_id = config
        .fyers_app_id
        .as_deref()
        .filter(|value| !value.trim().is_empty());
    if app_id.is_none()
        || config
            .fyers_secret_key
            .as_deref()
            .is_none_or(|value| value.trim().is_empty())
    {
        return Err((
            StatusCode::SERVICE_UNAVAILABLE,
            "FYERS OAuth is not configured. Set FYERS_APP_ID and FYERS_SECRET_KEY in backend/.env."
                .into(),
        ));
    }

    let state_value = format!("pulsetrade-{}", Uuid::new_v4().simple());
    let mut states = state.oauth_states.lock().map_err(|_| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            "OAuth state store is unavailable.".into(),
        )
    })?;
    let now = Instant::now();
    states.retain(|_, expiry| *expiry > now);
    states.insert(state_value.clone(), now + OAUTH_STATE_TTL);
    drop(states);

    let mut url = reqwest::Url::parse("https://api-t1.fyers.in/api/v3/generate-authcode")
        .expect("static FYERS OAuth URL is valid");
    url.query_pairs_mut()
        .append_pair("client_id", app_id.unwrap())
        .append_pair("redirect_uri", &config.fyers_redirect_uri)
        .append_pair("response_type", "code")
        .append_pair("state", &state_value);
    Ok(redirect_found(url.as_str()))
}

#[derive(Deserialize)]
pub struct FyersCallbackQuery {
    auth_code: Option<String>,
    state: Option<String>,
    error: Option<String>,
    error_description: Option<String>,
}

pub async fn fyers_callback(
    State(state): State<AppState>,
    Query(query): Query<FyersCallbackQuery>,
) -> Result<Response, (StatusCode, String)> {
    let state_value = query.state.as_deref().ok_or((
        StatusCode::BAD_REQUEST,
        "OAuth state is missing.".to_owned(),
    ))?;
    let expiry = state
        .oauth_states
        .lock()
        .map_err(|_| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                "OAuth state store is unavailable.".to_owned(),
            )
        })?
        .remove(state_value);
    if !expiry.is_some_and(|expiry| expiry > Instant::now()) {
        return Err((
            StatusCode::BAD_REQUEST,
            "OAuth state is invalid or expired. Start the FYERS login again.".into(),
        ));
    }

    if query.error.is_some() {
        let detail = query
            .error_description
            .as_deref()
            .unwrap_or("FYERS authorization was not completed.");
        return Ok(report_oauth_error(&state, detail.to_owned()).await);
    }

    let Some(auth_code) = query
        .auth_code
        .as_deref()
        .filter(|code| !code.trim().is_empty())
    else {
        return Ok(report_oauth_error(
            &state,
            "FYERS did not return an authorization code.".into(),
        )
        .await);
    };
    let mut config = state.feed_config.read().await.clone();
    let Some(app_id) = config
        .fyers_app_id
        .as_deref()
        .filter(|value| !value.trim().is_empty())
    else {
        return Ok(
            report_oauth_error(&state, "FYERS_APP_ID is missing from backend/.env.".into()).await,
        );
    };
    let Some(secret_key) = config
        .fyers_secret_key
        .as_deref()
        .filter(|value| !value.trim().is_empty())
    else {
        return Ok(report_oauth_error(
            &state,
            "FYERS_SECRET_KEY is missing from backend/.env.".into(),
        )
        .await);
    };
    let app_id_hash = fyers_app_id_hash(app_id, secret_key);
    let response = reqwest::Client::new()
        .post("https://api-t1.fyers.in/api/v3/validate-authcode")
        .timeout(Duration::from_secs(15))
        .json(&serde_json::json!({
            "grant_type": "authorization_code",
            "appIdHash": app_id_hash,
            "code": auth_code
        }))
        .send()
        .await;
    let response = match response {
        Ok(response) => response,
        Err(error) => {
            tracing::error!(%error, "FYERS authorization-code exchange failed");
            return Ok(report_oauth_error(
                &state,
                "Could not reach FYERS to validate the authorization code.".into(),
            )
            .await);
        }
    };
    let status = response.status();
    let payload = match response.json::<serde_json::Value>().await {
        Ok(payload) => payload,
        Err(error) => {
            tracing::error!(%error, "Could not parse FYERS authorization response");
            return Ok(report_oauth_error(
                &state,
                "FYERS returned an unreadable authorization response.".into(),
            )
            .await);
        }
    };
    if !status.is_success() || payload.get("s").and_then(|value| value.as_str()) == Some("error") {
        let message = payload
            .get("message")
            .and_then(|value| value.as_str())
            .unwrap_or("FYERS rejected the authorization code.");
        return Ok(report_oauth_error(&state, message.to_owned()).await);
    }
    let Some(access_token) = payload
        .get("access_token")
        .or_else(|| {
            payload
                .get("data")
                .and_then(|data| data.get("access_token"))
        })
        .and_then(|value| value.as_str())
        .filter(|value| !value.trim().is_empty())
    else {
        return Ok(report_oauth_error(
            &state,
            "FYERS authorization response did not contain an access token.".into(),
        )
        .await);
    };
    let access_token = access_token.trim().to_owned();

    config.provider = "fyers".into();
    config.fyers_access_token = Some(access_token);
    config.fyers_token_date = Some(
        chrono::Utc::now()
            .with_timezone(&chrono_tz::Asia::Kolkata)
            .date_naive()
            .to_string(),
    );
    if let Err(error) = write_env_values(&[
        (
            "FYERS_ACCESS_TOKEN",
            config.fyers_access_token.as_deref().unwrap_or_default(),
        ),
        (
            "FYERS_TOKEN_DATE",
            config.fyers_token_date.as_deref().unwrap_or_default(),
        ),
        ("FEED_PROVIDER", "fyers"),
    ]) {
        tracing::error!(%error, "Could not persist FYERS access token");
        return Ok(report_oauth_error(
            &state,
            "Could not save the FYERS session to backend/.env.".into(),
        )
        .await);
    }

    if let Err((_, message)) = cancel_replay(&state) {
        return Ok(report_oauth_error(&state, message).await);
    }
    let _ = state.engine.tx.send(EngineCommand::ResetSession).await;
    *state.feed_config.write().await = config.clone();
    if state.feed_config_tx.send(config.clone()).is_err() {
        return Ok(report_oauth_error(&state, "Feed supervisor is not running.".into()).await);
    }
    update_feed_status(&state, FeedStatus::for_configuration(&config)).await;
    tracing::info!("FYERS OAuth completed; reconnecting the live market feed");
    Ok(redirect_found(FRONTEND_URL))
}

pub async fn fyers_logout(
    State(state): State<AppState>,
) -> Result<Json<serde_json::Value>, (StatusCode, Json<serde_json::Value>)> {
    let mut config = state.feed_config.read().await.clone();
    config.provider = "fyers".into();
    config.fyers_access_token = None;
    config.fyers_token_date = None;
    write_env_values(&[
        ("FYERS_ACCESS_TOKEN", ""),
        ("FYERS_TOKEN_DATE", ""),
        ("FEED_PROVIDER", "fyers"),
    ])
    .map_err(|error| {
        config_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            &format!("Could not clear the FYERS session: {error}"),
        )
    })?;
    cancel_replay(&state).map_err(|(status, message)| config_error(status, &message))?;
    *state.feed_config.write().await = config.clone();
    state.feed_config_tx.send(config.clone()).map_err(|_| {
        config_error(
            StatusCode::SERVICE_UNAVAILABLE,
            "Feed supervisor is not running.",
        )
    })?;

    let replay_started = start_latest_replay(&state).await;
    if !replay_started {
        let mut standby = state.feed_config.read().await.clone();
        standby.provider = "standby".into();
        *state.feed_config.write().await = standby.clone();
        let _ = state.feed_config_tx.send(standby.clone());
        update_feed_status(&state, FeedStatus::for_configuration(&standby)).await;
    }
    Ok(Json(
        serde_json::json!({"ok": true, "replayStarted": replay_started}),
    ))
}

fn fyers_app_id_hash(app_id: &str, secret_key: &str) -> String {
    let digest = Sha256::digest(format!("{app_id}:{secret_key}").as_bytes());
    hex::encode(digest)
}

#[derive(Deserialize)]
pub struct BootstrapQuery {
    timeframe: Option<String>,
    step: Option<i64>,
    imbalance: Option<f64>,
}

pub async fn angel_reconnect(
    State(state): State<AppState>,
) -> Result<Json<serde_json::Value>, (StatusCode, Json<serde_json::Value>)> {
    cancel_replay(&state).map_err(|(status, message)| config_error(status, &message))?;
    let mut config = state.feed_config.read().await.clone();
    config.provider = "angel_one".into();
    if !config.credentials_ready() {
        let msg = format!(
            "Missing required Angel One credentials in backend/.env: {}.",
            config.missing_angel_vars().join(", ")
        );
        update_feed_status(&state, FeedStatus::for_configuration(&config)).await;
        return Err(config_error(StatusCode::SERVICE_UNAVAILABLE, &msg));
    }

    // Drop cached in-memory session so supervisor performs a fresh TOTP loginByPassword.
    *state.angel_session.write().await = None;
    state
        .reconnect_seq
        .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    *state.feed_config.write().await = config.clone();
    update_feed_status(&state, FeedStatus::for_configuration(&config)).await;
    state.feed_config_tx.send(config).map_err(|_| {
        config_error(
            StatusCode::SERVICE_UNAVAILABLE,
            "Feed supervisor is not running.",
        )
    })?;
    Ok(Json(serde_json::json!({
        "ok": true,
        "provider": "angel_one",
        "message": "Re-authenticating Angel One SmartAPI session via TOTP."
    })))
}

pub async fn health(State(state): State<AppState>) -> Json<serde_json::Value> {
    let status = state.feed_status.read().await.clone();
    let config = state.feed_config.read().await.clone();
    let today_str = chrono::Utc::now()
        .with_timezone(&chrono_tz::Asia::Kolkata)
        .format("%Y-%m-%d")
        .to_string();
    let (recorded_ticks, cached_candles, database_error) = match state.db.lock() {
        Ok(db) => {
            let ticks = db.query_row(
                "SELECT COUNT(*) FROM raw_ticks WHERE session_date = ?1",
                [&today_str],
                |row| row.get::<_, i64>(0),
            );
            let hist = crate::storage::historical::count_candles_for_date(&db, &today_str);
            match ticks {
                Ok(count) => (count, hist, None),
                Err(error) => (0, hist, Some(error.to_string())),
            }
        }
        Err(_) => (0, 0, Some("SQLite database lock is poisoned.".into())),
    };
    let now = chrono::Utc::now().timestamp_millis();
    let market_state = market_hours::state_at(now);
    let market_open = market_state == market_hours::MarketState::Live;

    Json(serde_json::json!({
        "status": "ok",
        "mode": status.mode,
        "provider": status.provider.clone().unwrap_or_else(|| config.provider.clone()),
        "symbol": status.resolved_symbol,
        "resolvedSymbol": status.resolved_symbol,
        "lotSize": status.lot_size,
        "sessionDate": status.session_date,
        "isEstimatedDelta": status.is_estimated_delta,
        "connected": status.connected,
        "latencyMs": status.latency_ms,
        "tps": status.tps,
        "lastError": status.last_error,
        "marketOpen": market_open,
        "marketState": format!("{:?}", market_state),
        "angelConfigured": config.missing_angel_vars().is_empty(),
        "oauthConfigured": present(&config.fyers_app_id) && present(&config.fyers_secret_key),
        "databaseError": database_error,
        "recordedTicksToday": recorded_ticks,
        "cachedCandlesToday": cached_candles
    }))
}

pub async fn get_feed_config(
    State(state): State<AppState>,
) -> Result<Json<serde_json::Value>, StatusCode> {
    let config = state.feed_config.read().await.clone();
    let status = state.feed_status.read().await.clone();
    let sessions = state
        .db
        .lock()
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)
        .map(|db| replay::sessions(&db))
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    let market_open =
        market_hours::state_at(chrono::Utc::now().timestamp_millis()) == market_hours::MarketState::Live;

    Ok(Json(serde_json::json!({
        "provider": config.provider,
        "angelConfigured": config.missing_angel_vars().is_empty(),
        "angelApiKeySet": present(&config.angel_api_key),
        "angelClientCodeSet": present(&config.angel_client_code),
        "angelPasswordSet": present(&config.angel_password),
        "angelTotpSecretSet": present(&config.angel_totp_secret),
        "missingAngelVars": config.missing_angel_vars(),
        "hasFyersToken": present(&config.fyers_app_id) && present(&config.fyers_access_token),
        "oauthConfigured": present(&config.fyers_app_id) && present(&config.fyers_secret_key),
        "resolvedSymbol": status.resolved_symbol,
        "lotSize": status.lot_size,
        "sessionDate": status.session_date,
        "isEstimatedDelta": status.is_estimated_delta,
        "marketOpen": market_open,
        "lastError": status.last_error,
        "mode": status.mode,
        "connected": status.connected,
        "activeReplay": state
            .replay
            .lock()
            .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
            .as_ref()
            .map(|active| serde_json::json!({
                "sessionDate": active.session_date,
                "speed": active.speed,
                "paused": *active.pause_tx.borrow()
            })),
        "replaySessions": sessions
    })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FeedConfigRequest {
    provider: String,
}

pub async fn save_feed_config(
    State(state): State<AppState>,
    Json(body): Json<FeedConfigRequest>,
) -> Result<Json<serde_json::Value>, (StatusCode, Json<serde_json::Value>)> {
    let normalized = crate::config::normalize_provider(&body.provider);
    if !matches!(normalized.as_str(), "angel_one" | "fyers") {
        return Err(config_error(
            StatusCode::BAD_REQUEST,
            "Supported feed providers are 'angel_one' and 'fyers'.",
        ));
    }

    let mut config = state.feed_config.read().await.clone();
    config.provider = normalized.clone();

    write_env_values(&[("FEED_PROVIDER", config.provider.as_str())]).map_err(|error| {
        config_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            &format!("Could not save backend/.env: {error}"),
        )
    })?;

    cancel_replay(&state).map_err(|(status, message)| config_error(status, &message))?;

    if normalized == "angel_one" {
        *state.angel_session.write().await = None;
    }

    *state.feed_config.write().await = config.clone();
    state.feed_config_tx.send(config.clone()).map_err(|_| {
        config_error(
            StatusCode::SERVICE_UNAVAILABLE,
            "Feed supervisor is not running.",
        )
    })?;
    update_feed_status(&state, FeedStatus::for_configuration(&config)).await;

    Ok(Json(serde_json::json!({
        "ok": true,
        "provider": config.provider,
        "angelConfigured": config.missing_angel_vars().is_empty(),
        "hasFyersToken": present(&config.fyers_app_id) && present(&config.fyers_access_token),
        "message": if normalized == "angel_one" {
            "Switched to Angel One SmartAPI. Reconnecting session."
        } else {
            "Switched to FYERS. Use Connect FYERS to authorize a live session."
        }
    })))
}

fn config_error(status: StatusCode, message: &str) -> (StatusCode, Json<serde_json::Value>) {
    (
        status,
        Json(serde_json::json!({ "ok": false, "error": message })),
    )
}

fn write_env_values(entries: &[(&str, &str)]) -> Result<(), std::io::Error> {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(".env");
    let mut lines = fs::read_to_string(&path)?
        .lines()
        .map(str::to_owned)
        .collect::<Vec<_>>();
    for (key, value) in entries {
        let mut found = false;
        for line in &mut lines {
            let Some((line_key, _)) = line.split_once('=') else {
                continue;
            };
            if line_key.trim() == *key {
                *line = format!("{key}=\"{}\"", escape_env_value(value));
                found = true;
            }
        }
        if !found {
            lines.push(format!("{key}=\"{}\"", escape_env_value(value)));
        }
    }
    fs::write(&path, format!("{}\n", lines.join("\n")))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o600))?;
    }
    Ok(())
}

fn escape_env_value(value: &str) -> String {
    value.replace('\\', "\\\\").replace('"', "\\\"")
}

fn present(value: &Option<String>) -> bool {
    value.as_ref().is_some_and(|value| !value.trim().is_empty())
}

pub async fn bootstrap(
    State(state): State<AppState>,
    Query(query): Query<BootstrapQuery>,
) -> Result<Json<crate::types::api::MarketSnapshotDto>, StatusCode> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    state
        .engine
        .tx
        .send(EngineCommand::GetBootstrap {
            timeframe: query.timeframe.unwrap_or_else(|| "5m".into()),
            step: query.step.unwrap_or(2),
            imbalance_ratio: query.imbalance.unwrap_or(3.0) / 100.0,
            reply: tx,
        })
        .await
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    let snapshot = rx.await.map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    Ok(Json(snapshot))
}

pub async fn replay_sessions(
    State(state): State<AppState>,
) -> Result<Json<Vec<ReplaySession>>, StatusCode> {
    let sessions = state
        .db
        .lock()
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)
        .map(|db| replay::sessions(&db))
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    Ok(Json(sessions))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReplayStartRequest {
    session_date: String,
    #[serde(default = "default_replay_speed")]
    speed: f64,
}

struct ReplayTick {
    ts_ms: i64,
    price: i64,
    qty: i64,
    side: String,
    oi: i64,
    best_bid: i64,
    best_ask: i64,
}

pub async fn replay_start(
    State(state): State<AppState>,
    Json(body): Json<ReplayStartRequest>,
) -> Result<Json<serde_json::Value>, (StatusCode, Json<serde_json::Value>)> {
    if !valid_replay_speed(body.speed) {
        return Err(config_error(
            StatusCode::BAD_REQUEST,
            "Replay speed must be 1x, 5x, 10x, or 20x.",
        ));
    }
    let tick_count = start_replay_session(&state, &body.session_date, body.speed)
        .await
        .map_err(|message| config_error(StatusCode::NOT_FOUND, &message))?;
    Ok(Json(serde_json::json!({
        "ok": true,
        "sessionDate": body.session_date,
        "speed": body.speed,
        "tickCount": tick_count
    })))
}

pub async fn start_latest_replay(state: &AppState) -> bool {
    let session_date = match state.db.lock() {
        Ok(db) => replay::sessions(&db)
            .into_iter()
            .find(|session| session.tick_count > 0)
            .map(|session| session.session_date),
        Err(_) => None,
    };
    let Some(session_date) = session_date else {
        return false;
    };
    match start_replay_session(state, &session_date, 1.0).await {
        Ok(_) => true,
        Err(error) => {
            tracing::warn!(%error, "Could not start the latest SQLite replay session");
            false
        }
    }
}

async fn start_replay_session(
    state: &AppState,
    session_date: &str,
    speed: f64,
) -> Result<usize, String> {
    if chrono::NaiveDate::parse_from_str(session_date, "%Y-%m-%d").is_err() {
        return Err("Replay session date must use YYYY-MM-DD.".into());
    }
    let (session_symbol, ticks) = {
        let db = state
            .db
            .lock()
            .map_err(|_| "SQLite database is unavailable.".to_owned())?;
        let symbol = db
            .query_row(
                "SELECT symbol FROM sessions WHERE session_date = ?1",
                [session_date],
                |row| row.get::<_, String>(0),
            )
            .map_err(|_| "Replay session was not found in SQLite.".to_owned())?;
        let mut statement = db
            .prepare(
                "SELECT ts_ms, price_paise, qty, side, oi, best_bid_paise, best_ask_paise
             FROM raw_ticks WHERE session_date = ?1 ORDER BY ts_ms",
            )
            .map_err(|error| format!("Could not read replay ticks: {error}"))?;
        let rows = statement
            .query_map([session_date], |row| {
                Ok(ReplayTick {
                    ts_ms: row.get(0)?,
                    price: row.get(1)?,
                    qty: row.get(2)?,
                    side: row.get(3)?,
                    oi: row.get(4)?,
                    best_bid: row.get(5)?,
                    best_ask: row.get(6)?,
                })
            })
            .map_err(|error| format!("Could not read replay ticks: {error}"))?;
        let ticks = rows
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| format!("Could not load replay ticks: {error}"))?;
        (symbol, ticks)
    };

    if ticks.is_empty() {
        return Err("No recorded SQLite ticks exist for that replay session.".into());
    }
    let tick_count = ticks.len();

    let cancel = CancellationToken::new();
    cancel_replay(state).map_err(|(_, message)| message)?;
    let (pause_tx, mut pause_rx) = watch::channel(false);
    let replay_id = Uuid::new_v4().simple().to_string();
    let replay_session_date = session_date.to_owned();
    let mut config = state.feed_config.read().await.clone();
    config.provider = "replay".into();
    *state.feed_config.write().await = config.clone();
    state
        .feed_config_tx
        .send(config)
        .map_err(|_| "Feed supervisor is not running.".to_owned())?;
    let _ = state.engine.tx.send(EngineCommand::ResetSession).await;
    {
        let mut active = state
            .replay
            .lock()
            .map_err(|_| "Replay controller is unavailable.".to_owned())?;
        *active = Some(ReplayControl {
            id: replay_id.clone(),
            cancel: cancel.clone(),
            pause_tx,
            session_date: replay_session_date.clone(),
            speed,
        });
    }

    let status = FeedStatus {
        mode: "REPLAY".into(),
        provider: Some("sqlite".into()),
        connected: true,
        latency_ms: 0,
        tps: 0,
        resolved_symbol: Some(session_symbol),
        lot_size: None,
        session_date: Some(replay_session_date.clone()),
        is_estimated_delta: false,
        market_open: market_hours::state_at(chrono::Utc::now().timestamp_millis())
            == market_hours::MarketState::Live,
        last_error: None,
    };
    update_feed_status(&state, status).await;

    let task_state = state.clone();
    let task_cancel = cancel;
    tokio::spawn(async move {
        let mut previous_ts = None;
        for tick in ticks {
            if let Some(previous) = previous_ts {
                let elapsed_ms = tick.ts_ms.saturating_sub(previous).max(0) as f64;
                let mut remaining = Duration::from_secs_f64((elapsed_ms / 1_000.0) / speed);
                while !remaining.is_zero() {
                    if *pause_rx.borrow() {
                        tokio::select! {
                            _ = task_cancel.cancelled() => return,
                            changed = pause_rx.changed() => if changed.is_err() { return; }
                        }
                        continue;
                    }
                    let started = tokio::time::Instant::now();
                    tokio::select! {
                        _ = task_cancel.cancelled() => return,
                        changed = pause_rx.changed() => {
                            if changed.is_err() { return; }
                            if *pause_rx.borrow() {
                                remaining = remaining.saturating_sub(started.elapsed());
                            }
                        }
                        _ = tokio::time::sleep(remaining) => remaining = Duration::ZERO
                    }
                }
            }
            previous_ts = Some(tick.ts_ms);
            let event = RawMarketEvent::Trade {
                ts_ms: tick.ts_ms,
                ltp: PriceTicks(tick.price),
                qty: tick.qty,
                oi: tick.oi,
                best_bid: PriceTicks(tick.best_bid),
                best_ask: PriceTicks(tick.best_ask),
                side: Some(if tick.side.eq_ignore_ascii_case("BUY") {
                    AggressorSide::Buy
                } else {
                    AggressorSide::Sell
                }),
            };
            if task_state.market_tx.send(event).await.is_err() {
                break;
            }
        }
        if !task_cancel.is_cancelled() {
            let is_current_replay = task_state
                .replay
                .lock()
                .ok()
                .and_then(|mut active| {
                    if active.as_ref().is_some_and(|active| active.id == replay_id) {
                        active.take();
                        Some(true)
                    } else {
                        None
                    }
                })
                .unwrap_or(false);
            if is_current_replay {
                let mut config = task_state.feed_config.read().await.clone();
                config.provider = "standby".into();
                *task_state.feed_config.write().await = config.clone();
                let _ = task_state.feed_config_tx.send(config.clone());
                update_feed_status(&task_state, FeedStatus::for_configuration(&config)).await;
            }
        }
        tracing::info!(session_date = %replay_session_date, "SQLite replay session finished");
    });

    Ok(tick_count)
}

pub async fn replay_pause(
    State(state): State<AppState>,
) -> Result<Json<serde_json::Value>, StatusCode> {
    let (session_date, speed) = {
        let active = state
            .replay
            .lock()
            .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
        let Some(active) = active.as_ref() else {
            return Err(StatusCode::CONFLICT);
        };
        active
            .pause_tx
            .send(true)
            .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
        (active.session_date.clone(), active.speed)
    };
    update_feed_status(
        &state,
        FeedStatus {
            mode: "REPLAY_PAUSED".into(),
            provider: Some("sqlite".into()),
            connected: true,
            latency_ms: 0,
            tps: 0,
            resolved_symbol: state.feed_status.read().await.resolved_symbol.clone(),
            lot_size: None,
            session_date: Some(session_date.clone()),
            is_estimated_delta: false,
            market_open: market_hours::state_at(chrono::Utc::now().timestamp_millis())
                == market_hours::MarketState::Live,
            last_error: None,
        },
    )
    .await;
    Ok(Json(serde_json::json!({
        "ok": true,
        "sessionDate": session_date,
        "speed": speed,
        "paused": true
    })))
}

pub async fn replay_resume(
    State(state): State<AppState>,
) -> Result<Json<serde_json::Value>, StatusCode> {
    let (session_date, speed) = {
        let active = state
            .replay
            .lock()
            .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
        let Some(active) = active.as_ref() else {
            return Err(StatusCode::CONFLICT);
        };
        active
            .pause_tx
            .send(false)
            .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
        (active.session_date.clone(), active.speed)
    };
    let resolved_symbol = state.feed_status.read().await.resolved_symbol.clone();
    update_feed_status(
        &state,
        FeedStatus {
            mode: "REPLAY".into(),
            provider: Some("sqlite".into()),
            connected: true,
            latency_ms: 0,
            tps: 0,
            resolved_symbol,
            lot_size: None,
            session_date: Some(session_date.clone()),
            is_estimated_delta: false,
            market_open: market_hours::state_at(chrono::Utc::now().timestamp_millis())
                == market_hours::MarketState::Live,
            last_error: None,
        },
    )
    .await;
    Ok(Json(serde_json::json!({
        "ok": true,
        "sessionDate": session_date,
        "speed": speed,
        "paused": false
    })))
}

pub async fn replay_restart(
    State(state): State<AppState>,
) -> Result<Json<serde_json::Value>, (StatusCode, Json<serde_json::Value>)> {
    let (session_date, speed) = state
        .replay
        .lock()
        .map_err(|_| {
            config_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Replay controller is unavailable.",
            )
        })?
        .as_ref()
        .map(|active| (active.session_date.clone(), active.speed))
        .ok_or_else(|| config_error(StatusCode::CONFLICT, "No replay session is active."))?;
    let tick_count = start_replay_session(&state, &session_date, speed)
        .await
        .map_err(|message| config_error(StatusCode::NOT_FOUND, &message))?;
    Ok(Json(serde_json::json!({
        "ok": true,
        "sessionDate": session_date,
        "speed": speed,
        "tickCount": tick_count
    })))
}

pub async fn replay_stop(
    State(state): State<AppState>,
) -> Result<Json<serde_json::Value>, StatusCode> {
    cancel_replay(&state).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    let mut config = state.feed_config.read().await.clone();
    config.provider = "standby".into();
    *state.feed_config.write().await = config.clone();
    let _ = state.feed_config_tx.send(config.clone());
    update_feed_status(&state, FeedStatus::for_configuration(&config)).await;
    Ok(Json(serde_json::json!({"ok": true})))
}

pub fn cancel_replay(state: &AppState) -> Result<(), (StatusCode, String)> {
    let active = state
        .replay
        .lock()
        .map_err(|_| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                "Replay controller is unavailable.".into(),
            )
        })?
        .take();
    if let Some(active) = active {
        active.cancel.cancel();
    }
    Ok(())
}

fn default_replay_speed() -> f64 {
    1.0
}

fn valid_replay_speed(speed: f64) -> bool {
    [1.0, 5.0, 10.0, 20.0].contains(&speed)
}

#[cfg(test)]
mod tests {
    use super::{fyers_app_id_hash, redirect_found};
    use axum::http::{header::LOCATION, StatusCode};

    #[test]
    fn fyers_app_id_hash_is_sha256_hex_of_app_id_and_secret() {
        assert_eq!(
            fyers_app_id_hash("client", "secret"),
            "3ed7c177466b2fec4af181236e47cc2bbe9fb77fc6e6e31ff18507a2b8d6028e"
        );
    }

    #[test]
    fn oauth_redirects_use_http_302() {
        let response = redirect_found("https://example.test/login");

        assert_eq!(response.status(), StatusCode::FOUND);
        assert_eq!(
            response.headers().get(LOCATION).unwrap(),
            "https://example.test/login"
        );
    }
}
