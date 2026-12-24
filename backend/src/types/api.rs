use serde::Serialize;

#[derive(Clone, Debug, Serialize)]
pub struct FootprintLevelDto {
    #[serde(rename = "price")]
    pub price: f64,
    #[serde(rename = "bidVol")]
    pub bid_vol: i64,
    #[serde(rename = "askVol")]
    pub ask_vol: i64,
    #[serde(rename = "totalVol")]
    pub total_vol: i64,
    pub delta: i64,
    #[serde(rename = "bidImbalance")]
    pub bid_imbalance: bool,
    #[serde(rename = "askImbalance")]
    pub ask_imbalance: bool,
    #[serde(rename = "isPoc")]
    pub is_poc: bool,
}

#[derive(Clone, Debug, Serialize)]
pub struct FootprintBarDto {
    pub id: i64,
    #[serde(rename = "openTime")]
    pub open_time: i64,
    #[serde(rename = "closeTime")]
    pub close_time: i64,
    pub open: f64,
    pub high: f64,
    pub low: f64,
    pub close: f64,
    pub volume: i64,
    #[serde(rename = "buyVolume")]
    pub buy_volume: i64,
    #[serde(rename = "sellVolume")]
    pub sell_volume: i64,
    pub delta: i64,
    pub cvd: i64,
    pub vwap: f64,
    #[serde(rename = "pocPrice")]
    pub poc_price: f64,
    #[serde(rename = "maxLevelVol")]
    pub max_level_vol: i64,
    #[serde(rename = "rawLevels")]
    pub raw_levels: serde_json::Map<String, serde_json::Value>,
    pub levels: Vec<FootprintLevelDto>,
    pub sweeps: Vec<serde_json::Value>,
}

#[derive(Clone, Debug, Serialize)]
pub struct DomLevelDto {
    pub price: f64,
    pub qty: i64,
    pub orders: i64,
    pub total: i64,
}

#[derive(Clone, Debug, Serialize)]
pub struct DomSnapshotDto {
    pub timestamp: i64,
    pub ltp: f64,
    #[serde(rename = "bestBid")]
    pub best_bid: f64,
    #[serde(rename = "bestAsk")]
    pub best_ask: f64,
    pub spread: f64,
    pub asks: Vec<DomLevelDto>,
    pub bids: Vec<DomLevelDto>,
    #[serde(rename = "totalBidQty")]
    pub total_bid_qty: i64,
    #[serde(rename = "totalAskQty")]
    pub total_ask_qty: i64,
}

#[derive(Clone, Debug, Serialize)]
pub struct TapePrintDto {
    pub id: i64,
    pub price: f64,
    pub qty: i64,
    pub side: &'static str,
    pub timestamp: i64,
    #[serde(rename = "isSweep")]
    pub is_sweep: bool,
}

#[derive(Clone, Debug, Serialize)]
pub struct SessionStatsDto {
    pub symbol: String,
    pub ltp: f64,
    #[serde(rename = "prevClose")]
    pub prev_close: f64,
    #[serde(rename = "pointChange")]
    pub point_change: f64,
    #[serde(rename = "percentChange")]
    pub percent_change: f64,
    #[serde(rename = "bestBid")]
    pub best_bid: f64,
    #[serde(rename = "bestAsk")]
    pub best_ask: f64,
    pub spread: f64,
    #[serde(rename = "sessionDelta")]
    pub session_delta: i64,
    #[serde(rename = "sessionDeltaPct")]
    pub session_delta_pct: f64,
    #[serde(rename = "deltaSparkline")]
    pub delta_sparkline: Vec<i64>,
    #[serde(rename = "totalVolume")]
    pub total_volume: i64,
    #[serde(rename = "buyVolume")]
    pub buy_volume: i64,
    #[serde(rename = "sellVolume")]
    pub sell_volume: i64,
    #[serde(rename = "buyPct")]
    pub buy_pct: f64,
    #[serde(rename = "sellPct")]
    pub sell_pct: f64,
    #[serde(rename = "openInterest")]
    pub open_interest: i64,
    #[serde(rename = "oiChange")]
    pub oi_change: i64,
    #[serde(rename = "oiChangePct")]
    pub oi_change_pct: f64,
    #[serde(rename = "oiBuildup")]
    pub oi_buildup: &'static str,
    pub vwap: f64,
    #[serde(rename = "vwapDistance")]
    pub vwap_distance: f64,
    #[serde(rename = "sessionPoc")]
    pub session_poc: f64,
    pub vah: f64,
    pub val: f64,
    #[serde(rename = "latencyMs")]
    pub latency_ms: i64,
    #[serde(rename = "tickRate")]
    pub tick_rate: i64,
}

#[derive(Clone, Debug, Serialize)]
pub struct VolumeProfileBucketDto {
    pub price: f64,
    #[serde(rename = "buyVol")]
    pub buy_vol: i64,
    #[serde(rename = "sellVol")]
    pub sell_vol: i64,
    #[serde(rename = "totalVol")]
    pub total_vol: i64,
    #[serde(rename = "isPoc")]
    pub is_poc: bool,
    #[serde(rename = "inValueArea")]
    pub in_value_area: bool,
}

#[derive(Clone, Debug, Serialize)]
pub struct LiquidityZoneDto {
    pub id: String,
    pub side: &'static str,
    #[serde(rename = "priceLow")]
    pub price_low: f64,
    #[serde(rename = "priceHigh")]
    pub price_high: f64,
    pub strength: f64,
    #[serde(rename = "startBarIndex")]
    pub start_bar_index: i64,
    #[serde(rename = "endBarIndex")]
    pub end_bar_index: i64,
    pub label: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct MarketSnapshotDto {
    #[serde(rename = "type")]
    pub type_: String,
    pub timestamp: i64,
    #[serde(rename = "dataSource")]
    pub data_source: String,
    #[serde(rename = "isEstimatedDelta")]
    pub is_estimated_delta: bool,
    #[serde(rename = "sessionDate")]
    pub session_date: Option<String>,
    pub bars: Vec<FootprintBarDto>,
    pub dom: DomSnapshotDto,
    #[serde(rename = "latestPrints")]
    pub latest_prints: Vec<TapePrintDto>,
    #[serde(rename = "tapeBuffer")]
    pub tape_buffer: Vec<TapePrintDto>,
    pub stats: SessionStatsDto,
    #[serde(rename = "liquidityZones")]
    pub liquidity_zones: Vec<LiquidityZoneDto>,
    #[serde(rename = "restingLiquidity")]
    pub resting_liquidity: serde_json::Map<String, serde_json::Value>,
    #[serde(rename = "sessionRawProfile")]
    pub session_raw_profile: serde_json::Map<String, serde_json::Value>,
}
