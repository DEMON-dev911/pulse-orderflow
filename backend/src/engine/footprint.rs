use crate::types::price::PriceTicks;
use chrono::Timelike;
use std::collections::BTreeMap;

#[derive(Clone, Debug, Default)]
pub struct RawLevel {
    pub bid_vol: i64,
    pub ask_vol: i64,
}

#[derive(Clone, Debug)]
pub struct MinuteBar {
    pub open_time: i64,
    pub open: PriceTicks,
    pub high: PriceTicks,
    pub low: PriceTicks,
    pub close: PriceTicks,
    pub cvd: i64,
    pub levels: BTreeMap<PriceTicks, RawLevel>,
}

impl MinuteBar {
    pub fn new(ts_ms: i64, price: PriceTicks) -> Self {
        let open_time = session_aligned_bar_start(ts_ms, 60_000);
        Self {
            open_time,
            open: price,
            high: price,
            low: price,
            close: price,
            cvd: 0,
            levels: BTreeMap::new(),
        }
    }

    pub fn add(&mut self, price: PriceTicks, qty: i64, is_buy: bool) {
        let level = self.levels.entry(price.bucket(100)).or_default();
        if is_buy {
            level.ask_vol += qty;
        } else {
            level.bid_vol += qty;
        }
        self.close = price;
        self.high = self.high.max(price);
        self.low = self.low.min(price);
    }
}

pub fn session_aligned_bar_start(ts_ms: i64, interval_ms: i64) -> i64 {
    let date = chrono::DateTime::<chrono::Utc>::from_timestamp_millis(ts_ms)
        .unwrap_or_else(|| chrono::DateTime::UNIX_EPOCH);
    let ist = date.with_timezone(&chrono_tz::Asia::Kolkata);
    let open = ist
        .with_hour(9)
        .unwrap()
        .with_minute(15)
        .unwrap()
        .with_second(0)
        .unwrap()
        .with_nanosecond(0)
        .unwrap();
    let open_ms = open.timestamp_millis();
    let elapsed = (ts_ms - open_ms).max(0);
    open_ms + (elapsed / interval_ms) * interval_ms
}

pub fn rollup_bar(bars: &[MinuteBar]) -> Option<(i64, i64, i64, i64)> {
    if bars.is_empty() {
        return None;
    }
    let open = bars.first()?.open;
    let close = bars.last()?.close;
    let high = bars.iter().map(|b| b.high).max()?;
    let low = bars.iter().map(|b| b.low).min()?;
    Some((open.0, high.0, low.0, close.0))
}
