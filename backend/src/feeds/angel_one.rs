use super::{FeedConnectionStatus, InstrumentInfo, MarketFeedProvider};
use crate::types::raw::RawMarketEvent;
use async_trait::async_trait;
use chrono::NaiveDate;
use chrono_tz::Asia::Kolkata;
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

pub struct AngelOneProvider;

#[async_trait]
impl MarketFeedProvider for AngelOneProvider {
    async fn resolve_active_nifty_future(&self) -> Result<InstrumentInfo, String> {
        let response = reqwest::get(
            "https://margincalculator.angelone.in/OpenAPI_File/files/OpenAPIScripMaster.json",
        )
        .await
        .map_err(|error| format!("Could not download Angel One instrument master: {error}"))?
        .error_for_status()
        .map_err(|error| format!("Angel One instrument master returned an error: {error}"))?;
        let instruments = response
            .json::<Vec<serde_json::Value>>()
            .await
            .map_err(|error| format!("Could not parse Angel One instrument master: {error}"))?;
        let today = chrono::Utc::now().with_timezone(&Kolkata).date_naive();

        let mut candidates = instruments
            .into_iter()
            .filter_map(|instrument| {
                if instrument
                    .get("name")?
                    .as_str()?
                    .eq_ignore_ascii_case("NIFTY")
                    && instrument
                        .get("instrumenttype")?
                        .as_str()?
                        .eq_ignore_ascii_case("FUTIDX")
                {
                    let expiry = instrument.get("expiry")?.as_str()?;
                    let expiry = NaiveDate::parse_from_str(expiry, "%d%b%Y").ok()?;
                    if expiry < today {
                        return None;
                    }
                    let symbol = instrument.get("symbol")?.as_str()?.to_owned();
                    let token = instrument.get("token")?.as_str()?.to_owned();
                    Some((
                        expiry,
                        InstrumentInfo {
                            symbol: format!("NFO:{symbol}"),
                            token,
                        },
                    ))
                } else {
                    None
                }
            })
            .collect::<Vec<_>>();

        candidates.sort_by_key(|(expiry, _)| *expiry);
        candidates
            .into_iter()
            .next()
            .map(|(_, instrument)| instrument)
            .ok_or_else(|| {
                "No unexpired NIFTY futures contract was found in the Angel One instrument master."
                    .into()
            })
    }

    async fn run_stream(
        &self,
        _instrument: InstrumentInfo,
        tx: mpsc::Sender<RawMarketEvent>,
        _status_tx: mpsc::Sender<FeedConnectionStatus>,
        _shutdown: CancellationToken,
    ) -> Result<(), String> {
        let error = "Angel One credentials were saved, but SmartAPI login and WebSocket handling are not implemented in this build.".to_owned();
        let _ = tx
            .send(RawMarketEvent::Status {
                connected: false,
                provider: "ANGEL_ONE".into(),
                latency_ms: 0,
                tps: 0,
                error: Some(error.clone()),
            })
            .await;
        Err(error)
    }
}
