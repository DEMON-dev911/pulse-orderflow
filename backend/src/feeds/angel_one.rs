use super::{FeedConnectionStatus, InstrumentInfo, MarketFeedProvider};
use crate::{
    engine::aggressor::{AggressorTracker, Side},
    storage::{historical::HistoricalCandle, writer::PersistItem},
    types::{
        price::PriceTicks,
        raw::{AggressorSide, DomLevelRaw, RawMarketEvent},
    },
};
use async_trait::async_trait;
use chrono::{DateTime, Datelike, NaiveDate, TimeZone, Utc, Weekday};
use chrono_tz::Asia::Kolkata;
use futures_util::{SinkExt, StreamExt};
use reqwest::{
    header::{HeaderMap, HeaderValue, ACCEPT, AUTHORIZATION, CONTENT_TYPE},
    Client, StatusCode,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::VecDeque,
    fs,
    path::{Path, PathBuf},
    sync::Arc,
    time::{Duration, Instant},
};
use tokio::sync::{mpsc, Mutex, RwLock};
use tokio_tungstenite::{
    connect_async,
    tungstenite::{client::IntoClientRequest, Message},
};
use tokio_util::sync::CancellationToken;
use totp_rs::{Algorithm, Secret, TOTP};

pub const LOGIN_URL: &str =
    "https://apiconnect.angelone.in/rest/auth/angelbroking/user/v1/loginByPassword";
pub const REFRESH_URL: &str =
    "https://apiconnect.angelone.in/rest/auth/angelbroking/jwt/v1/generateTokens";
pub const CANDLE_DATA_URL: &str =
    "https://apiconnect.angelone.in/rest/secure/angelbroking/historical/v1/getCandleData";
pub const WS_URL: &str = "wss://smartapisocket.angelone.in/smart-stream";

pub const SCRIP_MASTER_URLS: &[&str] = &[
    "https://margincalculator.angelbroking.com/OpenAPI_File/files/OpenAPIScripMaster.json",
    "https://margincalculator.angelone.in/OpenAPI_File/files/OpenAPIScripMaster.json",
];

const CLIENT_LOCAL_IP: &str = "127.0.0.1";
const CLIENT_PUBLIC_IP: &str = "127.0.0.1";
const CLIENT_MAC_ADDRESS: &str = "02:00:00:00:00:01";

#[derive(Clone)]
pub struct AngelCredentials {
    pub api_key: String,
    pub client_code: String,
    pub password: String,
    pub totp_secret: String,
}

#[derive(Clone)]
pub struct AngelSession {
    pub jwt_token: String,
    pub refresh_token: String,
    pub feed_token: String,
    pub session_date_ist: String,
}

impl std::fmt::Debug for AngelSession {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("AngelSession")
            .field("jwt_token", &"<redacted>")
            .field("refresh_token", &"<redacted>")
            .field("feed_token", &"<redacted>")
            .field("session_date_ist", &self.session_date_ist)
            .finish()
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct LoginRequestBody {
    pub clientcode: String,
    pub password: String,
    pub totp: String,
    pub state: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct BestFiveLevel {
    pub flag: u16,
    pub quantity: i64,
    pub price: PriceTicks,
    pub orders: u16,
}

#[derive(Clone, Debug, PartialEq)]
pub struct SnapQuotePacket {
    pub subscription_mode: u8,
    pub exchange_type: u8,
    pub token: String,
    pub sequence_number: i64,
    pub exchange_timestamp: i64,
    pub last_traded_price: PriceTicks,
    pub last_traded_qty: i64,
    pub avg_traded_price: PriceTicks,
    pub volume_traded_today: i64,
    pub total_buy_qty: f64,
    pub total_sell_qty: f64,
    pub open_price: PriceTicks,
    pub high_price: PriceTicks,
    pub low_price: PriceTicks,
    pub closed_price: PriceTicks,
    pub last_traded_timestamp: i64,
    pub open_interest: i64,
    pub open_interest_change_pct: f64,
    pub best_5_buy: Vec<BestFiveLevel>,
    pub best_5_sell: Vec<BestFiveLevel>,
    pub upper_circuit_limit: PriceTicks,
    pub lower_circuit_limit: PriceTicks,
    pub week_52_high: PriceTicks,
    pub week_52_low: PriceTicks,
}

pub struct RateLimiter {
    min_gap: Duration,
    max_per_min: usize,
    recent: VecDeque<Instant>,
    backoff_until: Option<Instant>,
    consecutive_errors: u32,
}

impl RateLimiter {
    pub fn new(min_gap: Duration, max_per_min: usize) -> Self {
        Self {
            min_gap,
            max_per_min,
            recent: VecDeque::new(),
            backoff_until: None,
            consecutive_errors: 0,
        }
    }

    pub fn next_delay(&mut self, now: Instant) -> Duration {
        let one_min = Duration::from_secs(60);
        while let Some(front) = self.recent.front() {
            if now.duration_since(*front) >= one_min {
                self.recent.pop_front();
            } else {
                break;
            }
        }
        let mut wait = Duration::ZERO;
        if let Some(until) = self.backoff_until {
            if until > now {
                wait = wait.max(until.duration_since(now));
            }
        }
        if let Some(last) = self.recent.back() {
            let gap = now.duration_since(*last);
            if gap < self.min_gap {
                wait = wait.max(self.min_gap - gap);
            }
        }
        if self.recent.len() >= self.max_per_min {
            if let Some(oldest) = self.recent.front() {
                let elapsed = now.duration_since(*oldest);
                if elapsed < one_min {
                    wait = wait.max(one_min - elapsed + Duration::from_millis(50));
                }
            }
        }
        wait
    }

    pub async fn wait_turn(&mut self) {
        loop {
            let delay = self.next_delay(Instant::now());
            if delay.is_zero() {
                self.recent.push_back(Instant::now());
                return;
            }
            tokio::time::sleep(delay).await;
        }
    }

    pub fn record_success(&mut self) {
        self.consecutive_errors = 0;
        self.backoff_until = None;
    }

    pub fn record_error(&mut self, is_rate_limit: bool) -> Duration {
        self.consecutive_errors = self.consecutive_errors.saturating_add(1);
        let base_secs = if is_rate_limit { 4u64 } else { 2u64 };
        let exp = (self.consecutive_errors - 1).min(5);
        let delay = Duration::from_secs((base_secs << exp).min(120));
        self.backoff_until = Some(Instant::now() + delay);
        delay
    }
}

pub struct AngelOneProvider {
    pub credentials: AngelCredentials,
    pub persist_tx: Option<mpsc::Sender<PersistItem>>,
    pub session: Arc<RwLock<Option<AngelSession>>>,
    login_limiter: Arc<Mutex<RateLimiter>>,
    candle_limiter: Arc<Mutex<RateLimiter>>,
    http: Client,
    data_dir: PathBuf,
}

impl AngelOneProvider {
    pub fn new(
        credentials: AngelCredentials,
        persist_tx: Option<mpsc::Sender<PersistItem>>,
    ) -> Self {
        let http = Client::builder()
            .timeout(Duration::from_secs(30))
            .http1_only()
            .build()
            .unwrap_or_else(|_| Client::new());
        let data_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("data");
        Self {
            credentials,
            persist_tx,
            session: Arc::new(RwLock::new(None)),
            login_limiter: Arc::new(Mutex::new(RateLimiter::new(Duration::from_secs(1), 20))),
            candle_limiter: Arc::new(Mutex::new(RateLimiter::new(
                Duration::from_millis(1100),
                30,
            ))),
            http,
            data_dir,
        }
    }

    pub fn build_base_headers(api_key: &str, jwt_token: Option<&str>) -> Result<HeaderMap, String> {
        let mut headers = HeaderMap::new();
        headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
        headers.insert(ACCEPT, HeaderValue::from_static("application/json"));
        headers.insert("X-UserType", HeaderValue::from_static("USER"));
        headers.insert("X-SourceID", HeaderValue::from_static("WEB"));
        headers.insert(
            "X-ClientLocalIP",
            HeaderValue::from_static(CLIENT_LOCAL_IP),
        );
        headers.insert(
            "X-ClientPublicIP",
            HeaderValue::from_static(CLIENT_PUBLIC_IP),
        );
        headers.insert(
            "X-MACAddress",
            HeaderValue::from_static(CLIENT_MAC_ADDRESS),
        );
        headers.insert(
            "X-PrivateKey",
            HeaderValue::from_str(api_key.trim())
                .map_err(|_| "ANGEL_API_KEY contains invalid header characters.".to_owned())?,
        );
        if let Some(jwt) = jwt_token {
            let trimmed = jwt.trim().strip_prefix("Bearer ").unwrap_or(jwt.trim());
            headers.insert(
                AUTHORIZATION,
                HeaderValue::from_str(&format!("Bearer {trimmed}"))
                    .map_err(|_| "Session token contains invalid header characters.".to_owned())?,
            );
        }
        Ok(headers)
    }

    pub fn build_login_body(client_code: &str, password: &str, totp: &str) -> LoginRequestBody {
        LoginRequestBody {
            clientcode: client_code.trim().to_owned(),
            password: password.trim().to_owned(),
            totp: totp.trim().to_owned(),
            state: "pulsetrade".to_owned(),
        }
    }

    pub async fn ensure_session(&self, force_login: bool) -> Result<AngelSession, String> {
        let today = today_ist().to_string();
        if !force_login {
            let current = self.session.read().await.clone();
            if let Some(session) = current {
                if session.session_date_ist == today {
                    return Ok(session);
                }
                tracing::info!("Angel One session date changed (midnight IST); refreshing token");
                if let Ok(refreshed) = self.refresh_session(&session).await {
                    *self.session.write().await = Some(refreshed.clone());
                    return Ok(refreshed);
                }
                tracing::warn!("Angel One generateTokens failed; falling back to loginByPassword");
            }
        }
        let fresh = self.login().await?;
        *self.session.write().await = Some(fresh.clone());
        Ok(fresh)
    }

    pub async fn login(&self) -> Result<AngelSession, String> {
        let totp_code = generate_totp(&self.credentials.totp_secret)?;
        let headers = Self::build_base_headers(&self.credentials.api_key, None)?;
        let body = Self::build_login_body(
            &self.credentials.client_code,
            &self.credentials.password,
            &totp_code,
        );

        self.login_limiter.lock().await.wait_turn().await;
        let response = match self
            .http
            .post(LOGIN_URL)
            .headers(headers)
            .json(&body)
            .send()
            .await
        {
            Ok(resp) => resp,
            Err(err) => {
                self.login_limiter.lock().await.record_error(false);
                return Err(format!("Could not reach Angel One loginByPassword: {err}"));
            }
        };

        let status = response.status();
        let text = response
            .text()
            .await
            .map_err(|e| format!("Could not read Angel One login response: {e}"))?;

        if status == StatusCode::FORBIDDEN || is_rate_limit_text(&text) {
            let backoff = self.login_limiter.lock().await.record_error(true);
            return Err(format!(
                "Angel One login rate-limited (HTTP {}); retry after {}s.",
                status.as_u16(),
                backoff.as_secs()
            ));
        }

        let payload: Value = serde_json::from_str(&text).map_err(|_| {
            "Angel One loginByPassword returned non-JSON response.".to_owned()
        })?;
        let ok = payload
            .get("status")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        if !status.is_success() || !ok {
            self.login_limiter.lock().await.record_error(false);
            return Err(format_angel_error("Angel One login failed", status, &payload));
        }

        let data = payload
            .get("data")
            .ok_or_else(|| "Angel One login response missing data object.".to_owned())?;
        let jwt_token = extract_non_empty_str(data, "jwtToken")
            .ok_or_else(|| "Angel One login response missing jwtToken.".to_owned())?;
        let refresh_token = extract_non_empty_str(data, "refreshToken").unwrap_or_default();
        let feed_token = extract_non_empty_str(data, "feedToken")
            .ok_or_else(|| "Angel One login response missing feedToken.".to_owned())?;

        self.login_limiter.lock().await.record_success();
        tracing::info!("Angel One SmartAPI session authenticated");
        Ok(AngelSession {
            jwt_token,
            refresh_token,
            feed_token,
            session_date_ist: today_ist().to_string(),
        })
    }

    async fn refresh_session(&self, current: &AngelSession) -> Result<AngelSession, String> {
        if current.refresh_token.trim().is_empty() {
            return Err("No refreshToken available.".into());
        }
        let headers = Self::build_base_headers(&self.credentials.api_key, Some(&current.jwt_token))?;
        let response = self
            .http
            .post(REFRESH_URL)
            .headers(headers)
            .json(&json!({ "refreshToken": current.refresh_token }))
            .send()
            .await
            .map_err(|e| format!("Could not reach Angel One generateTokens: {e}"))?;
        let status = response.status();
        let payload: Value = response
            .json()
            .await
            .map_err(|_| "Angel One generateTokens returned non-JSON response.".to_owned())?;
        let ok = payload
            .get("status")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        if !status.is_success() || !ok {
            return Err(format_angel_error(
                "Angel One token refresh failed",
                status,
                &payload,
            ));
        }
        let data = payload
            .get("data")
            .ok_or_else(|| "Angel One refresh response missing data object.".to_owned())?;
        let jwt_token = extract_non_empty_str(data, "jwtToken")
            .ok_or_else(|| "Angel One refresh response missing jwtToken.".to_owned())?;
        let refresh_token = extract_non_empty_str(data, "refreshToken")
            .unwrap_or_else(|| current.refresh_token.clone());
        let feed_token = extract_non_empty_str(data, "feedToken")
            .unwrap_or_else(|| current.feed_token.clone());
        Ok(AngelSession {
            jwt_token,
            refresh_token,
            feed_token,
            session_date_ist: today_ist().to_string(),
        })
    }

    pub async fn fetch_historical_candles(
        &self,
        token: &str,
        trading_date: NaiveDate,
    ) -> Result<Vec<HistoricalCandle>, String> {
        let session = self.ensure_session(false).await?;
        let date_str = trading_date.format("%Y-%m-%d").to_string();
        let body = json!({
            "exchange": "NFO",
            "symboltoken": token,
            "interval": "ONE_MINUTE",
            "fromdate": format!("{date_str} 09:15"),
            "todate": format!("{date_str} 15:30"),
        });

        let mut last_err = String::new();
        for attempt in 0..3u32 {
            self.candle_limiter.lock().await.wait_turn().await;
            let headers =
                Self::build_base_headers(&self.credentials.api_key, Some(&session.jwt_token))?;
            let resp = self
                .http
                .post(CANDLE_DATA_URL)
                .headers(headers)
                .json(&body)
                .send()
                .await;
            let response = match resp {
                Ok(r) => r,
                Err(e) => {
                    let delay = self.candle_limiter.lock().await.record_error(false);
                    last_err = format!("Could not reach Angel One getCandleData: {e}");
                    if attempt < 2 {
                        tokio::time::sleep(delay).await;
                    }
                    continue;
                }
            };
            let status = response.status();
            let text = response
                .text()
                .await
                .map_err(|e| format!("Could not read Angel One getCandleData body: {e}"))?;

            if status == StatusCode::FORBIDDEN || is_rate_limit_text(&text) {
                let delay = self.candle_limiter.lock().await.record_error(true);
                last_err = format!(
                    "Angel One getCandleData rate-limited (HTTP {}): Access denied because of exceeding access rate",
                    status.as_u16()
                );
                if attempt < 2 {
                    tracing::warn!(delay_secs = delay.as_secs(), "{}", last_err);
                    tokio::time::sleep(delay).await;
                    continue;
                }
                return Err(last_err);
            }

            let parsed = parse_candle_data_response(status, &text);
            match parsed {
                Ok(candles) => {
                    self.candle_limiter.lock().await.record_success();
                    return Ok(candles);
                }
                Err(err) => {
                    self.candle_limiter.lock().await.record_error(false);
                    return Err(err);
                }
            }
        }
        Err(last_err)
    }

    pub async fn fetch_latest_session_candles(
        &self,
        token: &str,
        reference_date: NaiveDate,
    ) -> Result<(String, Vec<HistoricalCandle>), String> {
        let candidates = candidate_trading_dates(reference_date, 5);
        let mut last_err: Option<String> = None;
        for date in candidates {
            match self.fetch_historical_candles(token, date).await {
                Ok(candles) if !candles.is_empty() => {
                    return Ok((date.format("%Y-%m-%d").to_string(), candles));
                }
                Ok(_) => {
                    tracing::info!(date = %date, "No historical candles returned (likely NSE holiday); stepping back");
                }
                Err(err) => {
                    let stop_now = err.contains("rate-limited")
                        || err.contains("AB7001")
                        || err.contains("AG8004")
                        || err.contains("Invalid")
                        || err.contains("Token");
                    last_err = Some(err);
                    if stop_now {
                        break;
                    }
                }
            }
        }
        Err(last_err.unwrap_or_else(|| {
            "Angel One getCandleData returned no candles for the last 5 trading weekdays.".into()
        }))
    }

    async fn load_scrip_master_bytes(&self) -> Result<Vec<u8>, String> {
        fs::create_dir_all(&self.data_dir)
            .map_err(|e| format!("Could not create backend/data directory: {e}"))?;
        let today = today_ist();
        let today_path = self
            .data_dir
            .join(format!("scrip_master_{}.json", today.format("%Y-%m-%d")));

        if today_path.exists() {
            if let Ok(bytes) = fs::read(&today_path) {
                if validate_scrip_master_json(&bytes).is_ok() {
                    tracing::info!(path = %today_path.display(), "Using cached daily Angel One scrip master");
                    return Ok(bytes);
                }
            }
        }

        let download_client = Client::builder()
            .timeout(Duration::from_secs(120))
            .connect_timeout(Duration::from_secs(20))
            .http1_only()
            .build()
            .unwrap_or_else(|_| Client::new());

        let mut last_error = String::new();
        for url in SCRIP_MASTER_URLS {
            for attempt in 0..2u32 {
                tracing::info!(url = %url, attempt = attempt + 1, "Downloading Angel One OpenAPIScripMaster.json");
                match download_client.get(*url).send().await {
                    Ok(resp) if resp.status().is_success() => match resp.bytes().await {
                        Ok(bytes) => {
                            if let Err(err) = validate_scrip_master_json(&bytes) {
                                last_error = format!(
                                    "Downloaded scrip master from {url} failed JSON validation: {err}"
                                );
                                tracing::warn!("{}", last_error);
                            } else {
                                let tmp_path = today_path.with_extension("json.tmp");
                                if let Err(err) = fs::write(&tmp_path, &bytes)
                                    .and_then(|_| fs::rename(&tmp_path, &today_path))
                                {
                                    tracing::warn!(error = %err, "Could not atomically cache scrip master");
                                    let _ = fs::remove_file(&tmp_path);
                                }
                                return Ok(bytes.to_vec());
                            }
                        }
                        Err(err) => {
                            last_error =
                                format!("Truncated scrip master download from {url}: {err}");
                            tracing::warn!("{}", last_error);
                        }
                    },
                    Ok(resp) => {
                        last_error = format!(
                            "Angel One scrip master {url} returned HTTP {}",
                            resp.status().as_u16()
                        );
                        tracing::warn!("{}", last_error);
                    }
                    Err(err) => {
                        last_error = format!("Could not download scrip master from {url}: {err}");
                        tracing::warn!("{}", last_error);
                    }
                }
                if attempt == 0 {
                    tokio::time::sleep(Duration::from_secs(2)).await;
                }
            }
        }

        // Fall back to the most recent valid cached scrip_master_*.json
        if let Some((path, bytes)) = find_latest_valid_scrip_master(&self.data_dir) {
            tracing::warn!(
                path = %path.display(),
                error = %last_error,
                "Falling back to most recent cached Angel One scrip master"
            );
            return Ok(bytes);
        }

        Err(if last_error.is_empty() {
            "Could not download Angel One OpenAPIScripMaster.json and no cached copy exists.".into()
        } else {
            format!("{last_error} (no valid cached scrip_master_*.json found).")
        })
    }
}

#[async_trait]
impl MarketFeedProvider for AngelOneProvider {
    async fn resolve_active_nifty_future(&self) -> Result<InstrumentInfo, String> {
        let bytes = self.load_scrip_master_bytes().await?;
        let today = today_ist();
        resolve_nifty_future_from_json(&bytes, today)
    }

    async fn run_stream(
        &self,
        instrument: InstrumentInfo,
        tx: mpsc::Sender<RawMarketEvent>,
        status_tx: mpsc::Sender<FeedConnectionStatus>,
        shutdown: CancellationToken,
    ) -> Result<(), String> {
        let mut backoff_secs = 2u64;
        let mut aggressor = AggressorTracker::default();
        let mut ticks_in_window: i64 = 0;
        let mut tps_window_start = Instant::now();

        loop {
            if shutdown.is_cancelled() {
                return Ok(());
            }

            let session = match self.ensure_session(false).await {
                Ok(s) => s,
                Err(err) => {
                    let _ = status_tx
                        .send(FeedConnectionStatus {
                            connected: false,
                            latency_ms: 0,
                            tps: 0,
                            error: Some(err.clone()),
                        })
                        .await;
                    return Err(err);
                }
            };

            let mut request = WS_URL
                .into_client_request()
                .map_err(|e| format!("Invalid Angel One WebSocket URI: {e}"))?;
            let headers = request.headers_mut();
            headers.insert(
                "Authorization",
                session
                    .jwt_token
                    .parse()
                    .map_err(|_| "Invalid Authorization header for SmartAPI WebSocket.")?,
            );
            headers.insert(
                "x-api-key",
                self.credentials
                    .api_key
                    .parse()
                    .map_err(|_| "Invalid x-api-key header for SmartAPI WebSocket.")?,
            );
            headers.insert(
                "x-client-code",
                self.credentials
                    .client_code
                    .parse()
                    .map_err(|_| "Invalid x-client-code header for SmartAPI WebSocket.")?,
            );
            headers.insert(
                "x-feed-token",
                session
                    .feed_token
                    .parse()
                    .map_err(|_| "Invalid x-feed-token header for SmartAPI WebSocket.")?,
            );

            let ws_stream = tokio::select! {
                _ = shutdown.cancelled() => return Ok(()),
                res = connect_async(request) => res,
            };

            let (socket, _) = match ws_stream {
                Ok(pair) => pair,
                Err(err) => {
                    let msg = format!("Angel One WebSocket 2.0 connection failed: {err}");
                    tracing::warn!("{}", msg);
                    let _ = status_tx
                        .send(FeedConnectionStatus {
                            connected: false,
                            latency_ms: 0,
                            tps: 0,
                            error: Some(msg),
                        })
                        .await;
                    tokio::select! {
                        _ = shutdown.cancelled() => return Ok(()),
                        _ = tokio::time::sleep(Duration::from_secs(backoff_secs)) => {}
                    }
                    backoff_secs = (backoff_secs * 2).min(30);
                    continue;
                }
            };

            backoff_secs = 2;
            let mut last_total_vol: Option<i64> = None;
            let (mut write, mut read) = socket.split();

            let subscribe = json!({
                "correlationID": "pulsetrade",
                "action": 1,
                "params": {
                    "mode": 3,
                    "tokenList": [
                        {
                            "exchangeType": 2,
                            "tokens": [instrument.token]
                        }
                    ]
                }
            });
            if let Err(err) = write.send(Message::Text(subscribe.to_string().into())).await {
                tracing::warn!(error = %err, "Failed to send Angel One SnapQuote subscription");
                continue;
            }

            let _ = status_tx
                .send(FeedConnectionStatus {
                    connected: true,
                    latency_ms: 0,
                    tps: 0,
                    error: None,
                })
                .await;

            let mut heartbeat = tokio::time::interval(Duration::from_secs(25));
            heartbeat.tick().await;
            let mut last_ping_sent: Option<Instant> = None;
            let mut latency_ms: i64 = 0;

            loop {
                tokio::select! {
                    _ = shutdown.cancelled() => {
                        let _ = write.send(Message::Close(None)).await;
                        return Ok(());
                    }
                    _ = heartbeat.tick() => {
                        // Detect midnight-IST expiry while connected
                        if session.session_date_ist != today_ist().to_string() {
                            tracing::info!("Angel One session crossed midnight IST; re-authenticating");
                            let _ = write.send(Message::Close(None)).await;
                            break;
                        }
                        last_ping_sent = Some(Instant::now());
                        if write.send(Message::Text("ping".into())).await.is_err() {
                            break;
                        }
                    }
                    incoming = read.next() => {
                        match incoming {
                            Some(Ok(Message::Text(text))) => {
                                if text.eq_ignore_ascii_case("pong") {
                                    if let Some(sent) = last_ping_sent.take() {
                                        latency_ms = sent.elapsed().as_millis() as i64;
                                    }
                                }
                            }
                            Some(Ok(Message::Binary(bin))) => {
                                if let Ok(pkt) = parse_snap_quote(&bin) {
                                    let now_ms = Utc::now().timestamp_millis();
                                    let ts_ms = if pkt.exchange_timestamp > 0 {
                                        pkt.exchange_timestamp
                                    } else {
                                        now_ms
                                    };
                                    let best_bid = pkt
                                        .best_5_buy
                                        .iter()
                                        .filter(|l| l.price.0 > 0)
                                        .map(|l| l.price)
                                        .max()
                                        .unwrap_or(PriceTicks(0));
                                    let best_ask = pkt
                                        .best_5_sell
                                        .iter()
                                        .filter(|l| l.price.0 > 0)
                                        .map(|l| l.price)
                                        .min()
                                        .unwrap_or(PriceTicks(0));

                                    // Compute incremental volume cleanly from cumulative day volume
                                    let delta_vol = match last_total_vol {
                                        Some(prev) if pkt.volume_traded_today >= prev => {
                                            pkt.volume_traded_today - prev
                                        }
                                        Some(_) => 0,
                                        None => 0,
                                    };
                                    last_total_vol = Some(pkt.volume_traded_today);

                                    let bids: Vec<DomLevelRaw> = pkt
                                        .best_5_buy
                                        .iter()
                                        .filter(|l| l.price.0 > 0)
                                        .map(|l| DomLevelRaw {
                                            price: l.price,
                                            qty: l.quantity,
                                            orders: l.orders as i64,
                                        })
                                        .collect();
                                    let asks: Vec<DomLevelRaw> = pkt
                                        .best_5_sell
                                        .iter()
                                        .filter(|l| l.price.0 > 0)
                                        .map(|l| DomLevelRaw {
                                            price: l.price,
                                            qty: l.quantity,
                                            orders: l.orders as i64,
                                        })
                                        .collect();

                                    if !bids.is_empty() || !asks.is_empty() {
                                        let _ = tx
                                            .send(RawMarketEvent::DomSnapshot {
                                                ts_ms,
                                                bids: bids.clone(),
                                                asks: asks.clone(),
                                            })
                                            .await;
                                    }

                                    let _ = tx
                                        .send(RawMarketEvent::Quote {
                                            ts_ms,
                                            ltp: pkt.last_traded_price,
                                            oi: pkt.open_interest,
                                            best_bid,
                                            best_ask,
                                        })
                                        .await;

                                    if delta_vol > 0 && pkt.last_traded_price.0 > 0 {
                                        let (side, _) = aggressor.classify(
                                            pkt.last_traded_price,
                                            best_bid,
                                            best_ask,
                                            pkt.volume_traded_today,
                                            Some(delta_vol),
                                        );
                                        let agg_side = match side {
                                            Side::Buy => AggressorSide::Buy,
                                            Side::Sell => AggressorSide::Sell,
                                        };
                                        let _ = tx
                                            .send(RawMarketEvent::Trade {
                                                ts_ms,
                                                ltp: pkt.last_traded_price,
                                                qty: delta_vol,
                                                oi: pkt.open_interest,
                                                best_bid,
                                                best_ask,
                                                side: Some(agg_side),
                                            })
                                            .await;

                                        if let Some(persist) = &self.persist_tx {
                                            let session_date = Utc::now()
                                                .with_timezone(&Kolkata)
                                                .format("%Y-%m-%d")
                                                .to_string();
                                            let _ = persist.try_send(PersistItem::Tick {
                                                session_date: session_date.clone(),
                                                ts_ms,
                                                price_paise: pkt.last_traded_price.0,
                                                qty: delta_vol,
                                                side: if side == Side::Buy {
                                                    "BUY".into()
                                                } else {
                                                    "SELL".into()
                                                },
                                                oi: pkt.open_interest,
                                                best_bid_paise: best_bid.0,
                                                best_ask_paise: best_ask.0,
                                            });
                                            if !bids.is_empty() || !asks.is_empty() {
                                                let bids_json = serde_json::to_string(
                                                    &bids
                                                        .iter()
                                                        .map(|l| json!({"price": l.price.0, "qty": l.qty, "orders": l.orders}))
                                                        .collect::<Vec<_>>(),
                                                )
                                                .unwrap_or_else(|_| "[]".into());
                                                let asks_json = serde_json::to_string(
                                                    &asks
                                                        .iter()
                                                        .map(|l| json!({"price": l.price.0, "qty": l.qty, "orders": l.orders}))
                                                        .collect::<Vec<_>>(),
                                                )
                                                .unwrap_or_else(|_| "[]".into());
                                                let _ = persist.try_send(PersistItem::Dom {
                                                    session_date,
                                                    ts_ms,
                                                    bids_json,
                                                    asks_json,
                                                });
                                            }
                                        }
                                    }

                                    ticks_in_window += 1;
                                    let elapsed = tps_window_start.elapsed();
                                    if elapsed >= Duration::from_secs(1) {
                                        let tps = (ticks_in_window as f64 / elapsed.as_secs_f64())
                                            .round() as i64;
                                        ticks_in_window = 0;
                                        tps_window_start = Instant::now();
                                        let _ = status_tx
                                            .send(FeedConnectionStatus {
                                                connected: true,
                                                latency_ms,
                                                tps,
                                                error: None,
                                            })
                                            .await;
                                        let _ = tx
                                            .send(RawMarketEvent::Status {
                                                connected: true,
                                                provider: "angel_one".into(),
                                                latency_ms,
                                                tps,
                                                error: None,
                                            })
                                            .await;
                                    }
                                }
                            }
                            Some(Ok(Message::Ping(payload))) => {
                                let _ = write.send(Message::Pong(payload)).await;
                            }
                            Some(Ok(Message::Pong(_))) => {
                                if let Some(sent) = last_ping_sent.take() {
                                    latency_ms = sent.elapsed().as_millis() as i64;
                                }
                            }
                            Some(Ok(Message::Close(_))) | Some(Err(_)) | None => {
                                tracing::warn!("Angel One WebSocket 2.0 stream closed; reconnecting");
                                break;
                            }
                            _ => {}
                        }
                    }
                }
            }

            let _ = status_tx
                .send(FeedConnectionStatus {
                    connected: false,
                    latency_ms: 0,
                    tps: 0,
                    error: Some("Angel One WebSocket disconnected; reconnecting…".into()),
                })
                .await;
            tokio::select! {
                _ = shutdown.cancelled() => return Ok(()),
                _ = tokio::time::sleep(Duration::from_secs(backoff_secs)) => {}
            }
            backoff_secs = (backoff_secs * 2).min(30);
        }
    }
}

pub fn generate_totp(secret_base32: &str) -> Result<String, String> {
    generate_totp_at(secret_base32, Utc::now().timestamp().max(0) as u64)
}

pub fn generate_totp_at(secret_base32: &str, unix_secs: u64) -> Result<String, String> {
    let cleaned: String = secret_base32
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '-')
        .collect::<String>()
        .to_ascii_uppercase();
    if cleaned.is_empty() {
        return Err("ANGEL_TOTP_SECRET is empty.".into());
    }
    let decoded = Secret::Encoded(cleaned).to_bytes().map_err(|_| {
        "ANGEL_TOTP_SECRET is not valid Base32. Check the secret in backend/.env.".to_owned()
    })?;
    let totp = TOTP::new_unchecked(Algorithm::SHA1, 6, 1, 30, decoded);
    Ok(totp.generate(unix_secs))
}

pub fn today_ist() -> NaiveDate {
    Utc::now().with_timezone(&Kolkata).date_naive()
}

pub fn candidate_trading_dates(reference: NaiveDate, max_weekdays: usize) -> Vec<NaiveDate> {
    let mut dates = Vec::with_capacity(max_weekdays);
    let mut cursor = reference;
    while dates.len() < max_weekdays {
        if !matches!(cursor.weekday(), Weekday::Sat | Weekday::Sun) {
            dates.push(cursor);
        }
        let Some(prev) = cursor.pred_opt() else {
            break;
        };
        cursor = prev;
    }
    dates
}

pub fn validate_scrip_master_json(bytes: &[u8]) -> Result<(), String> {
    let parsed: Value = serde_json::from_slice(bytes)
        .map_err(|e| format!("Invalid or incomplete JSON: {e}"))?;
    match parsed.as_array() {
        Some(arr) if !arr.is_empty() => Ok(()),
        _ => Err("Scrip master JSON is empty or not an array.".into()),
    }
}

fn find_latest_valid_scrip_master(dir: &Path) -> Option<(PathBuf, Vec<u8>)> {
    let entries = fs::read_dir(dir).ok()?;
    let mut candidates = entries
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            let name = path.file_name()?.to_str()?;
            if name.starts_with("scrip_master_") && name.ends_with(".json") {
                Some((name.to_owned(), path))
            } else {
                None
            }
        })
        .collect::<Vec<_>>();
    candidates.sort_by(|a, b| b.0.cmp(&a.0));
    for (_, path) in candidates {
        if let Ok(bytes) = fs::read(&path) {
            if validate_scrip_master_json(&bytes).is_ok() {
                return Some((path, bytes));
            }
        }
    }
    None
}

pub fn resolve_nifty_future_from_json(
    bytes: &[u8],
    today: NaiveDate,
) -> Result<InstrumentInfo, String> {
    let instruments: Vec<Value> = serde_json::from_slice(bytes)
        .map_err(|e| format!("Could not parse Angel One instrument master: {e}"))?;
    resolve_nifty_future_from_values(&instruments, today)
}

pub fn resolve_nifty_future_from_values(
    instruments: &[Value],
    today: NaiveDate,
) -> Result<InstrumentInfo, String> {
    let mut candidates = instruments
        .iter()
        .filter_map(|instrument| {
            let exch_seg = instrument.get("exch_seg")?.as_str()?;
            let name = instrument.get("name")?.as_str()?;
            let inst_type = instrument.get("instrumenttype")?.as_str()?;
            if !exch_seg.eq_ignore_ascii_case("NFO")
                || !name.eq_ignore_ascii_case("NIFTY")
                || !inst_type.eq_ignore_ascii_case("FUTIDX")
            {
                return None;
            }
            let expiry_raw = instrument.get("expiry")?.as_str()?.trim();
            let expiry = parse_angel_expiry(expiry_raw)?;
            if expiry < today {
                return None;
            }
            let symbol = instrument.get("symbol")?.as_str()?.trim().to_owned();
            let token = instrument.get("token")?.as_str()?.trim().to_owned();
            if symbol.is_empty() || token.is_empty() {
                return None;
            }
            let lot_size = instrument
                .get("lotsize")
                .and_then(|v| {
                    v.as_i64()
                        .or_else(|| v.as_str().and_then(|s| s.trim().parse::<i64>().ok()))
                })
                .unwrap_or(0);
            Some((
                expiry,
                InstrumentInfo {
                    symbol: format!("NFO:{symbol}"),
                    token,
                    lot_size,
                },
            ))
        })
        .collect::<Vec<_>>();

    candidates.sort_by_key(|(expiry, _)| *expiry);
    candidates
        .into_iter()
        .next()
        .map(|(_, info)| info)
        .ok_or_else(|| {
            "No unexpired NFO NIFTY FUTIDX contract was found in Angel One scrip master.".into()
        })
}

fn parse_angel_expiry(raw: &str) -> Option<NaiveDate> {
    NaiveDate::parse_from_str(raw, "%d%b%Y")
        .or_else(|_| NaiveDate::parse_from_str(raw, "%d-%b-%Y"))
        .or_else(|_| NaiveDate::parse_from_str(raw, "%Y-%m-%d"))
        .ok()
}

/// Parse an Angel One WebSocket 2.0 SnapQuote (mode 3) little-endian binary packet.
/// Verified against official `angel-one/smartapi-python` `SmartApi/smartWebSocketV2.py`
/// and `angel-one/smartapi-java` `SnapQuote.java` / `SmartApiBBSInfo.java`:
/// - `[75..83]` and `[83..91]` (`total_buy_qty`, `total_sell_qty`) are `f64`.
/// - `[147..347]` contains 10 × 20-byte Best-5 entries (`flag == 1` is Buy/Bid, `flag == 0` is Sell/Ask).
pub fn parse_snap_quote(data: &[u8]) -> Result<SnapQuotePacket, String> {
    if data.len() < 379 {
        return Err(format!(
            "SnapQuote frame too short: expected >= 379 bytes, got {}",
            data.len()
        ));
    }
    let subscription_mode = data[0];
    if subscription_mode != 3 {
        return Err(format!(
            "Expected SnapQuote mode 3, got mode {subscription_mode}"
        ));
    }
    let exchange_type = data[1];
    let token_bytes = &data[2..27];
    let token_end = token_bytes
        .iter()
        .position(|&b| b == 0)
        .unwrap_or(token_bytes.len());
    let token = String::from_utf8_lossy(&token_bytes[..token_end]).into_owned();

    let sequence_number = read_i64_le(data, 27);
    let exchange_timestamp = read_i64_le(data, 35);
    let last_traded_price = PriceTicks(read_i64_le(data, 43));
    let last_traded_qty = read_i64_le(data, 51);
    let avg_traded_price = PriceTicks(read_i64_le(data, 59));
    let volume_traded_today = read_i64_le(data, 67);
    let total_buy_qty = read_f64_le(data, 75);
    let total_sell_qty = read_f64_le(data, 83);
    let open_price = PriceTicks(read_i64_le(data, 91));
    let high_price = PriceTicks(read_i64_le(data, 99));
    let low_price = PriceTicks(read_i64_le(data, 107));
    let closed_price = PriceTicks(read_i64_le(data, 115));
    let last_traded_timestamp = read_i64_le(data, 123);
    let open_interest = read_i64_le(data, 131);
    let open_interest_change_pct = read_f64_le(data, 139);

    let mut best_5_buy = Vec::with_capacity(5);
    let mut best_5_sell = Vec::with_capacity(5);
    for idx in 0..10 {
        let base = 147 + idx * 20;
        let flag = read_u16_le(data, base);
        let quantity = read_i64_le(data, base + 2);
        let price = PriceTicks(read_i64_le(data, base + 10));
        let orders = read_u16_le(data, base + 18);
        let entry = BestFiveLevel {
            flag,
            quantity,
            price,
            orders,
        };
        // Verified against official Java SDK (SmartApiBBSInfo.java) and Python SDK swap:
        // flag == 1 => BUY (bid), flag == 0 => SELL (ask)
        if flag == 1 {
            best_5_buy.push(entry);
        } else {
            best_5_sell.push(entry);
        }
    }

    let upper_circuit_limit = PriceTicks(read_i64_le(data, 347));
    let lower_circuit_limit = PriceTicks(read_i64_le(data, 355));
    let week_52_high = PriceTicks(read_i64_le(data, 363));
    let week_52_low = PriceTicks(read_i64_le(data, 371));

    Ok(SnapQuotePacket {
        subscription_mode,
        exchange_type,
        token,
        sequence_number,
        exchange_timestamp,
        last_traded_price,
        last_traded_qty,
        avg_traded_price,
        volume_traded_today,
        total_buy_qty,
        total_sell_qty,
        open_price,
        high_price,
        low_price,
        closed_price,
        last_traded_timestamp,
        open_interest,
        open_interest_change_pct,
        best_5_buy,
        best_5_sell,
        upper_circuit_limit,
        lower_circuit_limit,
        week_52_high,
        week_52_low,
    })
}

fn read_u16_le(data: &[u8], offset: usize) -> u16 {
    u16::from_le_bytes(data[offset..offset + 2].try_into().unwrap())
}

fn read_i64_le(data: &[u8], offset: usize) -> i64 {
    i64::from_le_bytes(data[offset..offset + 8].try_into().unwrap())
}

fn read_f64_le(data: &[u8], offset: usize) -> f64 {
    f64::from_le_bytes(data[offset..offset + 8].try_into().unwrap())
}

pub fn parse_candle_data_response(
    status: StatusCode,
    body: &str,
) -> Result<Vec<HistoricalCandle>, String> {
    if status == StatusCode::FORBIDDEN || is_rate_limit_text(body) {
        return Err(format!(
            "Angel One getCandleData rate-limited (HTTP {}): Access denied because of exceeding access rate",
            status.as_u16()
        ));
    }
    let payload: Value = serde_json::from_str(body)
        .map_err(|_| "Angel One getCandleData returned non-JSON response.".to_owned())?;
    let ok = payload
        .get("status")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    if !status.is_success() || !ok {
        return Err(format_angel_error(
            "Angel One getCandleData failed",
            status,
            &payload,
        ));
    }

    let rows = match payload.get("data").and_then(|d| d.as_array()) {
        Some(rows) => rows,
        None => return Ok(Vec::new()),
    };

    let mut candles = Vec::with_capacity(rows.len());
    for row in rows {
        let Some(arr) = row.as_array() else {
            continue;
        };
        if arr.len() < 6 {
            continue;
        }
        let Some(ts_str) = arr[0].as_str() else {
            continue;
        };
        let Some(ts_ms) = parse_candle_ts_ms(ts_str) else {
            continue;
        };
        let (Some(o), Some(h), Some(l), Some(c)) = (
            arr[1].as_f64(),
            arr[2].as_f64(),
            arr[3].as_f64(),
            arr[4].as_f64(),
        ) else {
            continue;
        };
        let volume = arr[5]
            .as_i64()
            .or_else(|| arr[5].as_f64().map(|v| v.round() as i64))
            .unwrap_or(0);
        candles.push(HistoricalCandle {
            ts_ms,
            open_paise: (o * 100.0).round() as i64,
            high_paise: (h * 100.0).round() as i64,
            low_paise: (l * 100.0).round() as i64,
            close_paise: (c * 100.0).round() as i64,
            volume,
        });
    }
    Ok(candles)
}

fn parse_candle_ts_ms(ts: &str) -> Option<i64> {
    if let Ok(dt) = DateTime::parse_from_rfc3339(ts) {
        return Some(dt.timestamp_millis());
    }
    if let Ok(dt) = DateTime::parse_from_str(ts, "%Y-%m-%dT%H:%M:%S%z") {
        return Some(dt.timestamp_millis());
    }
    if let Ok(naive) = chrono::NaiveDateTime::parse_from_str(ts, "%Y-%m-%d %H:%M:%S") {
        return Kolkata
            .from_local_datetime(&naive)
            .single()
            .map(|dt| dt.timestamp_millis());
    }
    None
}

fn is_rate_limit_text(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    lower.contains("exceeding access rate") || lower.contains("ab1004") || lower.contains("too many requests")
}

fn extract_non_empty_str(obj: &Value, key: &str) -> Option<String> {
    obj.get(key)
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
}

fn format_angel_error(prefix: &str, status: StatusCode, payload: &Value) -> String {
    let code = payload
        .get("errorcode")
        .or_else(|| payload.get("errorCode"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();
    let msg = payload
        .get("message")
        .and_then(|v| v.as_str())
        .unwrap_or("Unknown SmartAPI error")
        .trim();
    if code.is_empty() {
        format!("{prefix} (HTTP {}): {msg}", status.as_u16())
    } else {
        format!("{prefix} (HTTP {}, {code}): {msg}", status.as_u16())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generates_6_digit_totp_and_rejects_bad_base32() {
        // RFC 6238 test secret ("12345678901234567890" base32-encoded)
        let code = generate_totp_at("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ", 59).unwrap();
        assert_eq!(code.len(), 6);
        assert!(code.chars().all(|c| c.is_ascii_digit()));
        assert_eq!(code, "287082");

        let err = generate_totp_at("NOT!VALID!BASE32!!!", 59).unwrap_err();
        assert!(err.contains("Base32"));
        assert!(!err.contains("NOT!VALID"));
    }

    #[test]
    fn login_payload_and_headers_match_smartapi_spec() {
        let headers = AngelOneProvider::build_base_headers("test_api_key", None).unwrap();
        assert_eq!(headers.get(CONTENT_TYPE).unwrap(), "application/json");
        assert_eq!(headers.get(ACCEPT).unwrap(), "application/json");
        assert_eq!(headers.get("X-UserType").unwrap(), "USER");
        assert_eq!(headers.get("X-SourceID").unwrap(), "WEB");
        assert_eq!(headers.get("X-ClientLocalIP").unwrap(), CLIENT_LOCAL_IP);
        assert_eq!(headers.get("X-ClientPublicIP").unwrap(), CLIENT_PUBLIC_IP);
        assert_eq!(headers.get("X-MACAddress").unwrap(), CLIENT_MAC_ADDRESS);
        assert_eq!(headers.get("X-PrivateKey").unwrap(), "test_api_key");

        let body = AngelOneProvider::build_login_body(" C12345 ", " 1234 ", " 654321 ");
        let value = serde_json::to_value(&body).unwrap();
        assert_eq!(
            value,
            json!({
                "clientcode": "C12345",
                "password": "1234",
                "totp": "654321",
                "state": "pulsetrade"
            })
        );
    }

    #[test]
    fn resolves_near_month_nifty_tuesday_expiry_and_lotsize() {
        let today = NaiveDate::from_ymd_opt(2026, 12, 19).unwrap();
        let master = json!([
            {
                "exch_seg": "NFO",
                "instrumenttype": "FUTIDX",
                "name": "NIFTY",
                "symbol": "NIFTY24NOV26FUT",
                "token": "11111",
                "expiry": "24NOV2026",
                "lotsize": "75"
            },
            {
                "exch_seg": "NFO",
                "instrumenttype": "FUTIDX",
                "name": "NIFTY",
                "symbol": "NIFTY29DEC26FUT",
                "token": "49501",
                "expiry": "29DEC2026",
                "lotsize": "65"
            },
            {
                "exch_seg": "NFO",
                "instrumenttype": "FUTIDX",
                "name": "NIFTY",
                "symbol": "NIFTY26JAN27FUT",
                "token": "49502",
                "expiry": "26JAN2027",
                "lotsize": "65"
            },
            {
                "exch_seg": "BFO",
                "instrumenttype": "FUTIDX",
                "name": "NIFTY",
                "symbol": "NIFTY22DEC26FUT",
                "token": "99999",
                "expiry": "22DEC2026",
                "lotsize": "75"
            },
            {
                "exch_seg": "NFO",
                "instrumenttype": "OPTIDX",
                "name": "NIFTY",
                "symbol": "NIFTY22DEC2624000CE",
                "token": "88888",
                "expiry": "22DEC2026",
                "lotsize": "65"
            }
        ]);
        let bytes = serde_json::to_vec(&master).unwrap();
        let resolved = resolve_nifty_future_from_json(&bytes, today).unwrap();
        assert_eq!(resolved.symbol, "NFO:NIFTY29DEC26FUT");
        assert_eq!(resolved.token, "49501");
        assert_eq!(resolved.lot_size, 65);
        assert_eq!(
            NaiveDate::from_ymd_opt(2026, 12, 29).unwrap().weekday(),
            Weekday::Tue
        );
    }

    #[test]
    fn parses_every_snap_quote_binary_field_offset() {
        let mut buf = vec![0u8; 379];
        buf[0] = 3; // SNAP_QUOTE
        buf[1] = 2; // NSE_FO
        let tok = b"49501";
        buf[2..2 + tok.len()].copy_from_slice(tok);
        buf[27..35].copy_from_slice(&42i64.to_le_bytes()); // sequence_number
        buf[35..43].copy_from_slice(&1766041200000i64.to_le_bytes()); // exchange_timestamp
        buf[43..51].copy_from_slice(&2452350i64.to_le_bytes()); // ltp (24523.50)
        buf[51..59].copy_from_slice(&75i64.to_le_bytes()); // ltq
        buf[59..67].copy_from_slice(&2451100i64.to_le_bytes()); // atp
        buf[67..75].copy_from_slice(&123456i64.to_le_bytes()); // volume_traded_today
        buf[75..83].copy_from_slice(&9876.5f64.to_le_bytes()); // total_buy_qty (f64!)
        buf[83..91].copy_from_slice(&8765.25f64.to_le_bytes()); // total_sell_qty (f64!)
        buf[91..99].copy_from_slice(&2449000i64.to_le_bytes()); // open
        buf[99..107].copy_from_slice(&2455000i64.to_le_bytes()); // high
        buf[107..115].copy_from_slice(&2448000i64.to_le_bytes()); // low
        buf[115..123].copy_from_slice(&2449500i64.to_le_bytes()); // close
        buf[123..131].copy_from_slice(&1766041199000i64.to_le_bytes()); // last_traded_timestamp
        buf[131..139].copy_from_slice(&11223344i64.to_le_bytes()); // open_interest
        buf[139..147].copy_from_slice(&1.25f64.to_le_bytes()); // oi_change_pct

        // First 5 entries: flag=1 (BUY/BID)
        for i in 0..5 {
            let base = 147 + i * 20;
            buf[base..base + 2].copy_from_slice(&1u16.to_le_bytes());
            buf[base + 2..base + 10].copy_from_slice(&((100 + i as i64) * 65).to_le_bytes());
            buf[base + 10..base + 18].copy_from_slice(&(2452300 - i as i64 * 50).to_le_bytes());
            buf[base + 18..base + 20].copy_from_slice(&((i + 1) as u16).to_le_bytes());
        }
        // Next 5 entries: flag=0 (SELL/ASK)
        for i in 0..5 {
            let base = 147 + (5 + i) * 20;
            buf[base..base + 2].copy_from_slice(&0u16.to_le_bytes());
            buf[base + 2..base + 10].copy_from_slice(&((200 + i as i64) * 65).to_le_bytes());
            buf[base + 10..base + 18].copy_from_slice(&(2452400 + i as i64 * 50).to_le_bytes());
            buf[base + 18..base + 20].copy_from_slice(&((i + 6) as u16).to_le_bytes());
        }

        buf[347..355].copy_from_slice(&2694450i64.to_le_bytes()); // upper circuit
        buf[355..363].copy_from_slice(&2204550i64.to_le_bytes()); // lower circuit
        buf[363..371].copy_from_slice(&2620000i64.to_le_bytes()); // 52w high
        buf[371..379].copy_from_slice(&2180000i64.to_le_bytes()); // 52w low

        let pkt = parse_snap_quote(&buf).unwrap();
        assert_eq!(pkt.subscription_mode, 3);
        assert_eq!(pkt.exchange_type, 2);
        assert_eq!(pkt.token, "49501");
        assert_eq!(pkt.sequence_number, 42);
        assert_eq!(pkt.exchange_timestamp, 1766041200000);
        assert_eq!(pkt.last_traded_price, PriceTicks(2452350));
        assert_eq!(pkt.last_traded_qty, 75);
        assert_eq!(pkt.avg_traded_price, PriceTicks(2451100));
        assert_eq!(pkt.volume_traded_today, 123456);
        assert!((pkt.total_buy_qty - 9876.5).abs() < f64::EPSILON);
        assert!((pkt.total_sell_qty - 8765.25).abs() < f64::EPSILON);
        assert_eq!(pkt.open_price, PriceTicks(2449000));
        assert_eq!(pkt.high_price, PriceTicks(2455000));
        assert_eq!(pkt.low_price, PriceTicks(2448000));
        assert_eq!(pkt.closed_price, PriceTicks(2449500));
        assert_eq!(pkt.last_traded_timestamp, 1766041199000);
        assert_eq!(pkt.open_interest, 11223344);
        assert!((pkt.open_interest_change_pct - 1.25).abs() < f64::EPSILON);
        assert_eq!(pkt.best_5_buy.len(), 5);
        assert_eq!(pkt.best_5_sell.len(), 5);
        assert_eq!(pkt.best_5_buy[0].flag, 1);
        assert_eq!(pkt.best_5_buy[0].price, PriceTicks(2452300));
        assert_eq!(pkt.best_5_buy[0].quantity, 6500);
        assert_eq!(pkt.best_5_buy[0].orders, 1);
        assert_eq!(pkt.best_5_sell[0].flag, 0);
        assert_eq!(pkt.best_5_sell[0].price, PriceTicks(2452400));
        assert_eq!(pkt.best_5_sell[0].quantity, 13000);
        assert_eq!(pkt.best_5_sell[0].orders, 6);
        assert_eq!(pkt.upper_circuit_limit, PriceTicks(2694450));
        assert_eq!(pkt.lower_circuit_limit, PriceTicks(2204550));
        assert_eq!(pkt.week_52_high, PriceTicks(2620000));
        assert_eq!(pkt.week_52_low, PriceTicks(2180000));
    }

    #[test]
    fn parses_candle_data_and_rate_limit_errors_and_walkback() {
        let sat = NaiveDate::from_ymd_opt(2026, 12, 19).unwrap();
        let dates = candidate_trading_dates(sat, 5);
        assert_eq!(dates[0], NaiveDate::from_ymd_opt(2026, 12, 18).unwrap());
        assert_eq!(dates[1], NaiveDate::from_ymd_opt(2026, 12, 17).unwrap());
        assert!(dates
            .iter()
            .all(|d| !matches!(d.weekday(), Weekday::Sat | Weekday::Sun)));

        let ok_json = json!({
            "status": true,
            "message": "SUCCESS",
            "errorcode": "",
            "data": [
                ["2026-12-18T09:15:00+05:30", 24500.0, 24515.5, 24495.25, 24510.75, 1820],
                ["2026-12-18T09:16:00+05:30", 24511.0, 24520.0, 24508.0, 24512.5, 975]
            ]
        })
        .to_string();
        let candles = parse_candle_data_response(StatusCode::OK, &ok_json).unwrap();
        assert_eq!(candles.len(), 2);
        assert_eq!(candles[0].open_paise, 2450000);
        assert_eq!(candles[0].high_paise, 2451550);
        assert_eq!(candles[0].low_paise, 2449525);
        assert_eq!(candles[0].close_paise, 2451075);
        assert_eq!(candles[0].volume, 1820);

        let rl_err = parse_candle_data_response(
            StatusCode::FORBIDDEN,
            "Access denied because of exceeding access rate",
        )
        .unwrap_err();
        assert!(rl_err.contains("rate-limited"));

        let api_err = parse_candle_data_response(
            StatusCode::OK,
            &json!({
                "status": false,
                "message": "Invalid Token",
                "errorcode": "AG8004"
            })
            .to_string(),
        )
        .unwrap_err();
        assert!(api_err.contains("AG8004"));

        let mut limiter = RateLimiter::new(Duration::from_secs(1), 30);
        let d1 = limiter.record_error(true);
        let d2 = limiter.record_error(true);
        assert!(d2 > d1);
        limiter.record_success();
        assert_eq!(limiter.consecutive_errors, 0);
    }
}
