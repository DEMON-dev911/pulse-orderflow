use crate::types::price::PriceTicks;

#[derive(Clone, Debug)]
pub struct DomLevelRaw {
    pub price: PriceTicks,
    pub qty: i64,
    pub orders: i64,
}

#[derive(Clone, Copy, Debug)]
pub enum AggressorSide {
    Buy,
    Sell,
}

#[derive(Clone, Debug)]
pub enum RawMarketEvent {
    Trade {
        ts_ms: i64,
        ltp: PriceTicks,
        qty: i64,
        oi: i64,
        best_bid: PriceTicks,
        best_ask: PriceTicks,
        side: Option<AggressorSide>,
    },
    DomSnapshot {
        ts_ms: i64,
        bids: Vec<DomLevelRaw>,
        asks: Vec<DomLevelRaw>,
    },
    DomDiff {
        ts_ms: i64,
    },
    Quote {
        ts_ms: i64,
        ltp: PriceTicks,
        oi: i64,
        best_bid: PriceTicks,
        best_ask: PriceTicks,
    },
    Oi {
        ts_ms: i64,
        oi: i64,
    },
    Status {
        connected: bool,
        provider: String,
        latency_ms: i64,
        tps: i64,
        error: Option<String>,
    },
}
