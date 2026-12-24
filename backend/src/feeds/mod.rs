pub mod angel_one;
pub mod fyers;

use crate::types::raw::RawMarketEvent;
use async_trait::async_trait;
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

#[derive(Clone, Debug)]
pub struct InstrumentInfo {
    pub symbol: String,
    pub token: String,
    pub lot_size: i64,
}

#[derive(Clone, Debug)]
pub struct FeedConnectionStatus {
    pub connected: bool,
    pub latency_ms: i64,
    pub tps: i64,
    pub error: Option<String>,
}

#[async_trait]
pub trait MarketFeedProvider: Send + Sync {
    async fn resolve_active_nifty_future(&self) -> Result<InstrumentInfo, String>;
    async fn run_stream(
        &self,
        instrument: InstrumentInfo,
        tx: mpsc::Sender<RawMarketEvent>,
        status_tx: mpsc::Sender<FeedConnectionStatus>,
        shutdown: CancellationToken,
    ) -> Result<(), String>;
}
