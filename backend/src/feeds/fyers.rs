use super::{FeedConnectionStatus, InstrumentInfo, MarketFeedProvider};
use crate::types::{
    price::PriceTicks,
    raw::{DomLevelRaw, RawMarketEvent},
};
use async_trait::async_trait;
use chrono::{Datelike, NaiveDate, TimeZone, Utc, Weekday};
use chrono_tz::Asia::Kolkata;
use futures_util::{SinkExt, StreamExt};
use prost::Message as ProstMessage;
use std::collections::BTreeMap;
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::{
    client::IntoClientRequest,
    http::{header::AUTHORIZATION, HeaderValue},
    Message,
};
use tokio_util::sync::CancellationToken;

mod wire {
    include!(concat!(env!("OUT_DIR"), "/fyers.tbt.rs"));
}

pub struct FyersProvider {
    pub app_id: String,
    pub access_token: String,
}

#[async_trait]
impl MarketFeedProvider for FyersProvider {
    async fn resolve_active_nifty_future(&self) -> Result<InstrumentInfo, String> {
        let text = reqwest::get("https://public.fyers.in/sym_details/NSE_FO.csv")
            .await
            .map_err(|error| format!("Could not download FYERS NSE futures symbols: {error}"))?
            .error_for_status()
            .map_err(|error| format!("FYERS symbol master returned an error: {error}"))?
            .text()
            .await
            .map_err(|error| format!("Could not read FYERS symbol master: {error}"))?;

        let today = Utc::now().with_timezone(&Kolkata).date_naive();
        let mut candidates = text
            .lines()
            .skip(1)
            .filter_map(|row| {
                let columns = row.split(',').map(str::trim).collect::<Vec<_>>();
                if !row.to_ascii_uppercase().contains("NIFTY")
                    || !row.to_ascii_uppercase().contains("FUTIDX")
                {
                    return None;
                }

                let symbol = columns.iter().find(|field| {
                    let upper = field.to_ascii_uppercase();
                    upper.contains("NIFTY") && upper.contains("FUT")
                })?;
                let expiry = columns
                    .iter()
                    .find_map(|field| parse_expiry(field, today))
                    .or_else(|| expiry_from_symbol(symbol))?;
                if expiry < today {
                    return None;
                }

                let normalized = if symbol.starts_with("NSE:") {
                    (*symbol).to_owned()
                } else {
                    format!("NSE:{symbol}")
                };
                Some((
                    expiry,
                    InstrumentInfo {
                        symbol: normalized,
                        token: (*symbol).to_owned(),
                        lot_size: 0,
                    },
                ))
            })
            .collect::<Vec<_>>();

        candidates.sort_by_key(|(expiry, _)| *expiry);
        candidates
            .into_iter()
            .next()
            .map(|(_, instrument)| instrument)
            .ok_or_else(|| {
                "No unexpired NIFTY futures contract was found in the FYERS symbol master.".into()
            })
    }

    async fn run_stream(
        &self,
        instrument: InstrumentInfo,
        tx: mpsc::Sender<RawMarketEvent>,
        status_tx: mpsc::Sender<FeedConnectionStatus>,
        shutdown: CancellationToken,
    ) -> Result<(), String> {
        if self.app_id.trim().is_empty() || self.access_token.trim().is_empty() {
            return Err(
                "FYERS credentials required: set FYERS_APP_ID and FYERS_ACCESS_TOKEN.".into(),
            );
        }

        let mut request = "wss://rtsocket-api.fyers.in/versova"
            .into_client_request()
            .map_err(|error| format!("Could not create FYERS TBT WebSocket request: {error}"))?;
        let authorization =
            HeaderValue::from_str(&format!("{}:{}", self.app_id, self.access_token)).map_err(
                |_| "FYERS app ID or access token contains invalid header characters.".to_owned(),
            )?;
        request.headers_mut().insert(AUTHORIZATION, authorization);

        tracing::info!(symbol = %instrument.symbol, "Opening FYERS TBT WebSocket");
        let (mut socket, _) = tokio_tungstenite::connect_async(request)
            .await
            .map_err(|error| match error {
                tokio_tungstenite::tungstenite::Error::Http(response) => format!(
                    "FYERS TBT WebSocket rejected authentication or connection (HTTP {}).",
                    response.status()
                ),
                other => format!("FYERS TBT WebSocket connection failed: {other}"),
            })?;

        let subscribe = serde_json::json!({
            "type": 1,
            "data": {
                "subs": 1,
                "symbols": [instrument.symbol],
                "mode": "depth",
                "channel": "1"
            }
        });
        socket
            .send(Message::Text(subscribe.to_string().into()))
            .await
            .map_err(|error| format!("Could not subscribe to FYERS TBT market depth: {error}"))?;
        let resume = serde_json::json!({
            "type": 2,
            "data": {
                "resumeChannels": ["1"],
                "pauseChannels": []
            }
        });
        socket
            .send(Message::Text(resume.to_string().into()))
            .await
            .map_err(|error| format!("Could not resume FYERS TBT channel: {error}"))?;

        let _ = status_tx
            .send(FeedConnectionStatus {
                connected: true,
                latency_ms: 0,
                tps: 0,
                error: None,
            })
            .await;
        let _ = tx
            .send(RawMarketEvent::Status {
                connected: true,
                provider: "FYERS".into(),
                latency_ms: 0,
                tps: 0,
                error: None,
            })
            .await;
        tracing::info!(symbol = %instrument.symbol, "FYERS TBT channel subscribed and resumed");

        let mut bids = BTreeMap::<u32, DomLevelRaw>::new();
        let mut asks = BTreeMap::<u32, DomLevelRaw>::new();
        let mut ping = tokio::time::interval(std::time::Duration::from_secs(15));
        let mut ticks_since_update = 0i64;
        let mut tps_window = tokio::time::Instant::now();

        loop {
            tokio::select! {
                _ = shutdown.cancelled() => {
                    let _ = socket.close(None).await;
                    let _ = status_tx.send(FeedConnectionStatus {
                        connected: false,
                        latency_ms: 0,
                        tps: 0,
                        error: None,
                    }).await;
                    return Ok(());
                }
                _ = ping.tick() => {
                    socket.send(Message::Text("ping".into())).await
                        .map_err(|error| format!("FYERS TBT keepalive failed: {error}"))?;
                }
                message = socket.next() => {
                    let Some(message) = message else {
                        return Err("FYERS TBT WebSocket closed without a close frame.".into());
                    };
                    match message.map_err(|error| format!("FYERS TBT WebSocket read failed: {error}"))? {
                        Message::Binary(bytes) => {
                            let packet = wire::SocketMessage::decode(bytes.as_ref())
                                .map_err(|error| format!("Could not decode FYERS TBT protobuf packet: {error}"))?;
                            if packet.error {
                                return Err(if packet.msg.is_empty() {
                                    "FYERS TBT server reported a feed error.".into()
                                } else {
                                    format!("FYERS TBT server error: {}", packet.msg)
                                });
                            }
                            for (_, feed) in packet.feeds {
                                let timestamp = feed.feed_time
                                    .map(to_milliseconds)
                                    .or_else(|| feed.quote.as_ref().and_then(|quote| quote.ltt).map(|time| i64::from(time) * 1_000))
                                    .unwrap_or_else(|| Utc::now().timestamp_millis());
                                if let Some(depth) = feed.depth {
                                    if feed.snapshot || packet.snapshot {
                                        bids.clear();
                                        asks.clear();
                                    }
                                    apply_levels(&mut bids, depth.bids);
                                    apply_levels(&mut asks, depth.asks);
                                    let _ = tx.send(RawMarketEvent::DomSnapshot {
                                        ts_ms: timestamp,
                                        bids: bids.values().cloned().collect(),
                                        asks: asks.values().cloned().collect(),
                                    }).await;
                                }
                                if let Some(quote) = feed.quote {
                                    if let Some(ltp) = quote.ltp {
                                        let price = PriceTicks(ltp);
                                        let best_bid = bids.values().map(|level| level.price).max().unwrap_or(PriceTicks(0));
                                        let best_ask = asks.values().map(|level| level.price).min().unwrap_or(PriceTicks(0));
                                        let oi = quote.oi.unwrap_or_default().min(i64::MAX as u64) as i64;
                                        let qty = quote.ltq.map(i64::from)
                                            .or_else(|| quote.vtt_diff.map(|volume| volume.min(i64::MAX as u64) as i64))
                                            .unwrap_or_default();
                                        let event = if qty > 0 {
                                            RawMarketEvent::Trade {
                                                ts_ms: timestamp,
                                                ltp: price,
                                                qty,
                                                oi,
                                                best_bid,
                                                best_ask,
                                                side: None,
                                            }
                                        } else {
                                            RawMarketEvent::Quote {
                                                ts_ms: timestamp,
                                                ltp: price,
                                                oi,
                                                best_bid,
                                                best_ask,
                                            }
                                        };
                                        let _ = tx.send(event).await;
                                        ticks_since_update += 1;
                                    }
                                }
                                let elapsed = tps_window.elapsed();
                                if elapsed >= std::time::Duration::from_secs(1) {
                                    let tps = (ticks_since_update as f64 / elapsed.as_secs_f64()).round() as i64;
                                    let _ = status_tx.send(FeedConnectionStatus {
                                        connected: true,
                                        latency_ms: 0,
                                        tps,
                                        error: None,
                                    }).await;
                                    ticks_since_update = 0;
                                    tps_window = tokio::time::Instant::now();
                                }
                            }
                        }
                        Message::Text(text) => {
                            if let Ok(value) = serde_json::from_str::<serde_json::Value>(&text) {
                                if value.get("error").and_then(serde_json::Value::as_bool) == Some(true) {
                                    let message = value.get("msg").and_then(serde_json::Value::as_str)
                                        .unwrap_or("FYERS rejected the TBT stream request.");
                                    return Err(format!("FYERS TBT server error: {message}"));
                                }
                            }
                        }
                        Message::Ping(payload) => {
                            socket.send(Message::Pong(payload)).await
                                .map_err(|error| format!("FYERS TBT pong failed: {error}"))?;
                        }
                        Message::Close(_) => return Err("FYERS TBT WebSocket closed by the server.".into()),
                        Message::Pong(_) | Message::Frame(_) => {}
                    }
                }
            }
        }
    }
}

fn apply_levels(target: &mut BTreeMap<u32, DomLevelRaw>, levels: Vec<wire::MarketLevel>) {
    for level in levels {
        let (Some(index), Some(price)) = (level.num, level.price) else {
            continue;
        };
        let qty = i64::from(level.qty.unwrap_or_default());
        if qty == 0 {
            target.remove(&index);
        } else {
            target.insert(
                index,
                DomLevelRaw {
                    price: PriceTicks(price),
                    qty,
                    orders: i64::from(level.nord.unwrap_or_default()),
                },
            );
        }
    }
}

fn to_milliseconds(timestamp: u64) -> i64 {
    if timestamp > 10_000_000_000 {
        timestamp.min(i64::MAX as u64) as i64
    } else {
        timestamp.min((i64::MAX / 1_000) as u64) as i64 * 1_000
    }
}

fn parse_expiry(value: &str, today: NaiveDate) -> Option<NaiveDate> {
    let value = value.trim().trim_matches('"');
    for format in ["%Y-%m-%d", "%d-%m-%Y", "%Y%m%d", "%d/%m/%Y", "%d%b%Y"] {
        if let Ok(date) = NaiveDate::parse_from_str(value, format) {
            return Some(date);
        }
    }
    if let Ok(year_month) = NaiveDate::parse_from_str(&format!("{value}01"), "%Y%m%d") {
        return Some(last_tuesday(year_month.year(), year_month.month()));
    }
    if let Ok(timestamp) = value.parse::<i64>() {
        let seconds = if timestamp > 10_000_000_000 {
            timestamp / 1_000
        } else {
            timestamp
        };
        if let Some(date) = Utc
            .timestamp_opt(seconds, 0)
            .single()
            .map(|ts| ts.date_naive())
        {
            if date.year() >= today.year() && date.year() <= today.year() + 2 {
                return Some(date);
            }
        }
    }
    None
}

fn expiry_from_symbol(symbol: &str) -> Option<NaiveDate> {
    let upper = symbol.to_ascii_uppercase();
    let index = upper.find("NIFTY")? + "NIFTY".len();
    let code = upper.get(index..index + 5)?;
    let year = 2000 + code.get(..2)?.parse::<i32>().ok()?;
    let month = match code.get(2..5)? {
        "JAN" => 1,
        "FEB" => 2,
        "MAR" => 3,
        "APR" => 4,
        "MAY" => 5,
        "JUN" => 6,
        "JUL" => 7,
        "AUG" => 8,
        "SEP" => 9,
        "OCT" => 10,
        "NOV" => 11,
        "DEC" => 12,
        _ => return None,
    };
    Some(last_tuesday(year, month))
}

fn last_tuesday(year: i32, month: u32) -> NaiveDate {
    let (next_year, next_month) = if month == 12 {
        (year + 1, 1)
    } else {
        (year, month + 1)
    };
    let mut date = NaiveDate::from_ymd_opt(next_year, next_month, 1)
        .expect("next month is a valid calendar date")
        .pred_opt()
        .expect("month has a previous date");
    while date.weekday() != Weekday::Tue {
        date = date.pred_opt().expect("calendar date has a previous day");
    }
    date
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_nifty_month_code_to_its_contract_expiry() {
        assert_eq!(
            expiry_from_symbol("NSE:NIFTY26DECFUT"),
            NaiveDate::from_ymd_opt(2026, 12, 29),
        );
    }

    #[test]
    fn parses_symbol_master_expiry_dates() {
        let today = NaiveDate::from_ymd_opt(2026, 12, 14).expect("date is valid");
        assert_eq!(
            parse_expiry("20261124", today),
            NaiveDate::from_ymd_opt(2026, 11, 24)
        );
        assert_eq!(
            parse_expiry("20261229", today),
            NaiveDate::from_ymd_opt(2026, 12, 29)
        );
    }
}
