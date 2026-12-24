pub mod aggressor;
pub mod footprint;
pub mod profile;

use crate::engine::{
    aggressor::{AggressorTracker, Side},
    footprint::{session_aligned_bar_start, MinuteBar},
    profile::VolumeProfile,
};
use crate::storage::historical::HistoricalCandle;
use crate::types::{
    api::*,
    price::PriceTicks,
    raw::{AggressorSide, DomLevelRaw, RawMarketEvent},
};
use std::collections::{BTreeMap, VecDeque};
use tokio::sync::{broadcast, mpsc, oneshot};

#[derive(Clone, Debug)]
pub struct DomState {
    pub timestamp: i64,
    pub ltp: PriceTicks,
    pub best_bid: PriceTicks,
    pub best_ask: PriceTicks,
    pub bids: BTreeMap<PriceTicks, DomLevelRaw>,
    pub asks: BTreeMap<PriceTicks, DomLevelRaw>,
}

impl Default for DomState {
    fn default() -> Self {
        Self {
            timestamp: 0,
            ltp: PriceTicks(0),
            best_bid: PriceTicks(0),
            best_ask: PriceTicks(0),
            bids: BTreeMap::new(),
            asks: BTreeMap::new(),
        }
    }
}

#[derive(Clone, Debug)]
pub struct TapePrint {
    pub id: i64,
    pub ts_ms: i64,
    pub price: PriceTicks,
    pub qty: i64,
    pub side: Side,
    pub is_sweep: bool,
}

pub struct OrderFlowState {
    pub symbol: String,
    pub data_source: String,
    pub is_estimated_delta: bool,
    pub session_date: Option<String>,
    pub prev_close: f64,
    pub day_open_oi: i64,
    pub current_oi: i64,
    pub ltp: PriceTicks,
    pub dom: DomState,
    pub bars: Vec<MinuteBar>,
    pub profile: VolumeProfile,
    pub tape: VecDeque<TapePrint>,
    pub aggressor: AggressorTracker,
    pub session_delta: i64,
    pub buy_volume: i64,
    pub sell_volume: i64,
    pub total_volume: i64,
    pub cvd: i64,
    pub print_id: i64,
    pub latency_ms: i64,
    pub tps: i64,
}

impl OrderFlowState {
    pub fn new(symbol: impl Into<String>) -> Self {
        Self {
            symbol: symbol.into(),
            data_source: "none".into(),
            is_estimated_delta: false,
            session_date: None,
            prev_close: 0.0,
            day_open_oi: 0,
            current_oi: 0,
            ltp: PriceTicks(0),
            dom: DomState::default(),
            bars: Vec::new(),
            profile: VolumeProfile::default(),
            tape: VecDeque::with_capacity(2_000),
            aggressor: AggressorTracker::default(),
            session_delta: 0,
            buy_volume: 0,
            sell_volume: 0,
            total_volume: 0,
            cvd: 0,
            print_id: 0,
            latency_ms: 0,
            tps: 0,
        }
    }

    pub fn load_historical_candles(
        &mut self,
        symbol: String,
        session_date: String,
        candles: Vec<HistoricalCandle>,
        prev_close: f64,
    ) {
        *self = Self::new(symbol);
        self.data_source = "historical".into();
        self.is_estimated_delta = true;
        self.session_date = Some(session_date);
        self.prev_close = if prev_close > 0.0 {
            prev_close
        } else {
            candles
                .first()
                .map(|c| PriceTicks(c.open_paise).to_f64())
                .unwrap_or(0.0)
        };

        for candle in candles {
            if candle.volume < 0 {
                continue;
            }
            let open = PriceTicks(candle.open_paise);
            let high = PriceTicks(candle.high_paise);
            let low = PriceTicks(candle.low_paise);
            let close = PriceTicks(candle.close_paise);
            let vol = candle.volume.max(0);

            // Estimate buy/sell volume split from the real OHLC candle body position.
            // This is explicitly flagged via `is_estimated_delta = true` and `data_source = "historical"`.
            let range = (high.0 - low.0).max(0);
            let buy_fraction = if range > 0 {
                ((close.0 - low.0) as f64 / range as f64).clamp(0.05, 0.95)
            } else if close.0 >= open.0 {
                0.55
            } else {
                0.45
            };
            let buy_vol = (vol as f64 * buy_fraction).round() as i64;
            let sell_vol = vol.saturating_sub(buy_vol);

            let mut bar = MinuteBar::new(candle.ts_ms, open);
            bar.open = open;
            bar.high = high;
            bar.low = low;
            bar.close = close;

            // Distribute candle volume across 1pt buckets between low and high using real prices.
            let low_bucket = low.bucket(100);
            let high_bucket = high.bucket(100);
            let mut bucket_prices = Vec::new();
            let mut p = low_bucket.0;
            while p <= high_bucket.0 && bucket_prices.len() < 40 {
                bucket_prices.push(PriceTicks(p));
                p += 100;
            }
            if bucket_prices.is_empty() {
                bucket_prices.push(close.bucket(100));
            }
            let n = bucket_prices.len() as i64;
            let close_bucket = close.bucket(100);

            // Triangular weight centered around close so POC reflects real closing acceptance.
            let mut weights = Vec::with_capacity(bucket_prices.len());
            for bp in &bucket_prices {
                let dist = ((bp.0 - close_bucket.0).abs() / 100).max(0);
                weights.push((n - dist).max(1));
            }
            let weight_sum: i64 = weights.iter().sum::<i64>().max(1);

            let mut buy_rem = buy_vol;
            let mut sell_rem = sell_vol;
            for (i, (bp, w)) in bucket_prices.iter().zip(weights.iter()).enumerate() {
                let is_last = i + 1 == bucket_prices.len();
                let b_buy = if is_last {
                    buy_rem
                } else {
                    ((buy_vol as i128 * *w as i128) / weight_sum as i128) as i64
                }
                .min(buy_rem);
                let b_sell = if is_last {
                    sell_rem
                } else {
                    ((sell_vol as i128 * *w as i128) / weight_sum as i128) as i64
                }
                .min(sell_rem);
                buy_rem -= b_buy;
                sell_rem -= b_sell;

                let entry = bar.levels.entry(*bp).or_default();
                entry.ask_vol += b_buy;
                entry.bid_vol += b_sell;

                if b_buy > 0 {
                    self.profile.add(*bp, b_buy, true);
                }
                if b_sell > 0 {
                    self.profile.add(*bp, b_sell, false);
                }
            }

            self.buy_volume = self.buy_volume.saturating_add(buy_vol);
            self.sell_volume = self.sell_volume.saturating_add(sell_vol);
            self.total_volume = self.total_volume.saturating_add(vol);
            let bar_delta = buy_vol - sell_vol;
            self.session_delta = self.session_delta.saturating_add(bar_delta);
            self.cvd = self.cvd.saturating_add(bar_delta);
            bar.cvd = self.cvd;

            self.ltp = close;
            self.dom.timestamp = candle.ts_ms;
            self.dom.ltp = close;
            self.dom.best_bid = PriceTicks(0);
            self.dom.best_ask = PriceTicks(0);

            self.bars.push(bar);
        }
    }

    pub fn process(&mut self, event: RawMarketEvent) {
        match event {
            RawMarketEvent::Trade {
                ts_ms,
                ltp,
                qty,
                oi,
                best_bid,
                best_ask,
                side,
            } => {
                if self.data_source == "historical" {
                    // Transition cleanly when real live ticks arrive
                    let sym = self.symbol.clone();
                    *self = Self::new(sym);
                    self.data_source = "live".into();
                    self.is_estimated_delta = true;
                } else if self.data_source == "none" {
                    self.data_source = "live".into();
                }
                if side.is_none() {
                    self.is_estimated_delta = true;
                }
                let curr_vol = self.total_volume.saturating_add(qty);
                let side = match side {
                    Some(AggressorSide::Buy) => Side::Buy,
                    Some(AggressorSide::Sell) => Side::Sell,
                    None => {
                        self.aggressor
                            .classify(ltp, best_bid, best_ask, curr_vol, Some(qty))
                            .0
                    }
                };
                if self.day_open_oi == 0 && oi > 0 {
                    self.day_open_oi = oi;
                }
                let volume = if qty > 0 { qty } else { 0 };
                self.apply_trade_recovery(ts_ms, ltp, volume, oi, best_bid, best_ask, side);
            }
            RawMarketEvent::Quote {
                ts_ms,
                ltp,
                oi,
                best_bid,
                best_ask,
            } => {
                if ltp.0 > 0 {
                    self.ltp = ltp;
                    self.dom.ltp = ltp;
                }
                if oi > 0 {
                    if self.day_open_oi == 0 {
                        self.day_open_oi = oi;
                    }
                    self.current_oi = oi;
                }
                self.dom.timestamp = ts_ms;
                if best_bid.0 > 0 {
                    self.dom.best_bid = best_bid;
                }
                if best_ask.0 > 0 {
                    self.dom.best_ask = best_ask;
                }
            }
            RawMarketEvent::Oi { oi, .. } => {
                if self.day_open_oi == 0 && oi > 0 {
                    self.day_open_oi = oi;
                }
                self.current_oi = oi;
            }
            RawMarketEvent::DomSnapshot { ts_ms, bids, asks } => {
                self.dom.timestamp = ts_ms;
                self.dom.bids = bids.into_iter().map(|l| (l.price, l)).collect();
                self.dom.asks = asks.into_iter().map(|l| (l.price, l)).collect();
                if let Some(v) = self.dom.bids.values().next_back() {
                    self.dom.best_bid = v.price;
                }
                if let Some(v) = self.dom.asks.values().next() {
                    self.dom.best_ask = v.price;
                }
            }
            RawMarketEvent::DomDiff { .. } => {}
            RawMarketEvent::Status {
                latency_ms, tps, ..
            } => {
                self.latency_ms = latency_ms;
                self.tps = tps;
            }
        }
    }

    pub fn apply_trade_recovery(
        &mut self,
        ts_ms: i64,
        ltp: PriceTicks,
        qty: i64,
        oi: i64,
        bid: PriceTicks,
        ask: PriceTicks,
        side: Side,
    ) {
        if qty == 0 {
            return;
        }
        self.ltp = ltp;
        self.current_oi = oi;
        self.dom.timestamp = ts_ms;
        self.dom.ltp = ltp;
        self.dom.best_bid = bid;
        self.dom.best_ask = ask;
        self.total_volume = self.total_volume.saturating_add(qty);
        match side {
            Side::Buy => {
                self.buy_volume += qty;
                self.session_delta += qty;
                self.cvd += qty;
            }
            Side::Sell => {
                self.sell_volume += qty;
                self.session_delta -= qty;
                self.cvd -= qty;
            }
        }

        let bar_start = session_aligned_bar_start(ts_ms, 60_000);
        let needs_new = self
            .bars
            .last()
            .map(|b| b.open_time != bar_start)
            .unwrap_or(true);
        if needs_new {
            self.bars.push(MinuteBar::new(ts_ms, ltp));
        }
        let bar = self.bars.last_mut().unwrap();
        bar.add(ltp, qty, side == Side::Buy);
        bar.cvd = self.cvd;
        self.profile.add(ltp, qty, side == Side::Buy);

        self.print_id += 1;
        if self.tape.len() == 2_000 {
            self.tape.pop_back();
        }
        self.tape.push_front(TapePrint {
            id: self.print_id,
            ts_ms,
            price: ltp,
            qty,
            side,
            is_sweep: qty >= 500,
        });
    }

    pub fn bootstrap(&self, timeframe: &str, step: i64, imbalance_ratio: f64) -> MarketSnapshotDto {
        let bars = aggregate_bars(&self.bars, timeframe, step, imbalance_ratio);
        let dom = dom_snapshot_dto(&self.dom);
        let tape = tape_dto(&self.tape);
        let (val, poc, vah) = self
            .profile
            .value_area()
            .unwrap_or((self.ltp, self.ltp, self.ltp));
        let vwap = self.profile.vwap().unwrap_or(self.ltp);
        let oi_change = if self.day_open_oi > 0 {
            self.current_oi - self.day_open_oi
        } else {
            0
        };
        let oi_pct = if self.day_open_oi != 0 {
            oi_change as f64 * 100.0 / self.day_open_oi as f64
        } else {
            0.0
        };
        let point_change = if self.prev_close > 0.0 && self.ltp.0 > 0 {
            self.ltp.to_f64() - self.prev_close
        } else {
            0.0
        };
        let pct_change = if self.prev_close > 0.0 && self.ltp.0 > 0 {
            point_change * 100.0 / self.prev_close
        } else {
            0.0
        };
        let buildup = if oi_change == 0 {
            "Short Covering"
        } else if point_change > 0.0 && oi_change > 0 {
            "Long Buildup"
        } else if point_change < 0.0 && oi_change > 0 {
            "Short Buildup"
        } else if point_change < 0.0 && oi_change < 0 {
            "Long Unwinding"
        } else {
            "Short Covering"
        };
        let buy_pct = if self.total_volume > 0 {
            self.buy_volume as f64 * 100.0 / self.total_volume as f64
        } else {
            0.0
        };
        let sell_pct = if self.total_volume > 0 {
            100.0 - buy_pct
        } else {
            0.0
        };
        let spread = if self.dom.best_ask.0 > 0 && self.dom.best_bid.0 > 0 {
            (self.dom.best_ask.0 - self.dom.best_bid.0).max(0) as f64 / 100.0
        } else {
            0.0
        };

        let mut profile_buckets = Vec::new();
        for (price, level) in &self.profile.levels {
            let in_va = *price >= val && *price <= vah;
            profile_buckets.push(VolumeProfileBucketDto {
                price: price.to_f64(),
                buy_vol: level.buy_vol,
                sell_vol: level.sell_vol,
                total_vol: level.total(),
                is_poc: *price == poc,
                in_value_area: in_va,
            });
        }

        let stats = SessionStatsDto {
            symbol: self.symbol.clone(),
            ltp: self.ltp.to_f64(),
            prev_close: self.prev_close,
            point_change,
            percent_change: pct_change,
            best_bid: self.dom.best_bid.to_f64(),
            best_ask: self.dom.best_ask.to_f64(),
            spread,
            session_delta: self.session_delta,
            session_delta_pct: if self.total_volume > 0 {
                self.session_delta as f64 * 100.0 / self.total_volume as f64
            } else {
                0.0
            },
            delta_sparkline: bars.iter().rev().take(40).rev().map(|b| b.delta).collect(),
            total_volume: self.total_volume,
            buy_volume: self.buy_volume,
            sell_volume: self.sell_volume,
            buy_pct,
            sell_pct,
            open_interest: self.current_oi,
            oi_change,
            oi_change_pct: oi_pct,
            oi_buildup: buildup,
            vwap: vwap.to_f64(),
            vwap_distance: self.ltp.to_f64() - vwap.to_f64(),
            session_poc: poc.to_f64(),
            vah: vah.to_f64(),
            val: val.to_f64(),
            latency_ms: self.latency_ms,
            tick_rate: self.tps,
        };

        let mut resting = serde_json::Map::new();
        for (price, level) in &self.profile.levels {
            resting.insert(
                price.0.to_string(),
                serde_json::json!({
                    "bidQty": level.buy_vol,
                    "askQty": level.sell_vol
                }),
            );
        }

        MarketSnapshotDto {
            type_: "init".into(),
            timestamp: self.dom.timestamp,
            data_source: self.data_source.clone(),
            is_estimated_delta: self.is_estimated_delta,
            session_date: self.session_date.clone(),
            bars,
            dom,
            latest_prints: tape.clone(),
            tape_buffer: tape,
            stats,
            liquidity_zones: Vec::new(),
            resting_liquidity: resting,
            session_raw_profile: profile_buckets
                .iter()
                .fold(serde_json::Map::new(), |mut m, b| {
                    m.insert(
                        (b.price * 100.0).round().to_string(),
                        serde_json::json!({"buyVol": b.buy_vol, "sellVol": b.sell_vol}),
                    );
                    m
                }),
        }
    }
}

pub enum EngineCommand {
    ResetSession,
    SetInstrument {
        symbol: String,
    },
    SetDataSource {
        data_source: String,
        is_estimated_delta: bool,
        session_date: Option<String>,
    },
    SetPrevClose {
        prev_close: f64,
    },
    LoadHistoricalCandles {
        symbol: String,
        session_date: String,
        candles: Vec<HistoricalCandle>,
        prev_close: f64,
    },
    GetBootstrap {
        timeframe: String,
        step: i64,
        imbalance_ratio: f64,
        reply: oneshot::Sender<MarketSnapshotDto>,
    },
}

pub struct EngineHandle {
    pub tx: mpsc::Sender<EngineCommand>,
    pub broadcast: broadcast::Sender<String>,
}

pub fn spawn_engine(mut market_rx: mpsc::Receiver<RawMarketEvent>) -> EngineHandle {
    let (tx, mut rx) = mpsc::channel::<EngineCommand>(4096);
    let (broadcast_tx, _) = broadcast::channel::<String>(4096);
    let out = broadcast_tx.clone();
    tokio::spawn(async move {
        let mut state = OrderFlowState::new("NIFTY FUT");
        loop {
            tokio::select! {
                Some(cmd) = rx.recv() => {
                    match cmd {
                        EngineCommand::ResetSession => {
                            let sym = state.symbol.clone();
                            state = OrderFlowState::new(sym);
                        }
                        EngineCommand::SetInstrument { symbol } => {
                            state.symbol = symbol;
                        }
                        EngineCommand::SetDataSource { data_source, is_estimated_delta, session_date } => {
                            state.data_source = data_source;
                            state.is_estimated_delta = is_estimated_delta;
                            state.session_date = session_date;
                        }
                        EngineCommand::SetPrevClose { prev_close } => {
                            if prev_close > 0.0 {
                                state.prev_close = prev_close;
                            }
                        }
                        EngineCommand::LoadHistoricalCandles { symbol, session_date, candles, prev_close } => {
                            state.load_historical_candles(symbol, session_date, candles, prev_close);
                        }
                        EngineCommand::GetBootstrap { timeframe, step, imbalance_ratio, reply } => {
                            let _ = reply.send(state.bootstrap(&timeframe, step, imbalance_ratio));
                        }
                    }
                }
                Some(event) = market_rx.recv() => {
                    state.process(event);
                }
            }
        }
    });
    EngineHandle { tx, broadcast: out }
}

fn dom_snapshot_dto(dom: &DomState) -> DomSnapshotDto {
    let mut bid_total = 0i64;
    let mut bids = Vec::new();
    for level in dom.bids.values().rev().take(50) {
        bid_total += level.qty;
        bids.push(DomLevelDto {
            price: level.price.to_f64(),
            qty: level.qty,
            orders: level.orders,
            total: bid_total,
        });
    }
    let mut ask_total = 0i64;
    let mut asks = Vec::new();
    for level in dom.asks.values().take(50) {
        ask_total += level.qty;
        asks.push(DomLevelDto {
            price: level.price.to_f64(),
            qty: level.qty,
            orders: level.orders,
            total: ask_total,
        });
    }
    let spread = if dom.best_ask.0 > 0 && dom.best_bid.0 > 0 {
        (dom.best_ask.0 - dom.best_bid.0).max(0) as f64 / 100.0
    } else {
        0.0
    };
    DomSnapshotDto {
        timestamp: dom.timestamp,
        ltp: dom.ltp.to_f64(),
        best_bid: dom.best_bid.to_f64(),
        best_ask: dom.best_ask.to_f64(),
        spread,
        asks,
        bids,
        total_bid_qty: bid_total,
        total_ask_qty: ask_total,
    }
}

fn tape_dto(tape: &VecDeque<TapePrint>) -> Vec<TapePrintDto> {
    tape.iter()
        .take(200)
        .map(|p| TapePrintDto {
            id: p.id,
            price: p.price.to_f64(),
            qty: p.qty,
            side: match p.side {
                Side::Buy => "BUY",
                Side::Sell => "SELL",
            },
            timestamp: p.ts_ms,
            is_sweep: p.is_sweep,
        })
        .collect()
}

fn aggregate_bars(
    bars: &[MinuteBar],
    timeframe: &str,
    step: i64,
    ratio: f64,
) -> Vec<FootprintBarDto> {
    let interval = match timeframe {
        "3m" => 3,
        "5m" => 5,
        "15m" => 15,
        "30m" => 30,
        "1h" => 60,
        _ => 1,
    };
    let mut groups: Vec<&[MinuteBar]> = Vec::new();
    let mut start = 0;
    while start < bars.len() {
        let group_start = bars[start].open_time;
        let end = bars[start..]
            .iter()
            .position(|b| b.open_time >= group_start + interval as i64 * 60_000)
            .map(|i| start + i)
            .unwrap_or(bars.len());
        if end <= start {
            break;
        }
        groups.push(&bars[start..end]);
        start = end;
    }

    // step is whole index points; clamp so a bad client value cannot explode bucket counts
    let step_paise = step.clamp(1, 100) * 100;
    let mut out = Vec::new();
    let mut cvd = 0i64;
    // session VWAP from traded volume at each price (before bucketing)
    let (mut cum_pv, mut cum_vol) = (0f64, 0f64);
    for (id, group) in groups.into_iter().enumerate() {
        let mut levels: BTreeMap<PriceTicks, (i64, i64)> = BTreeMap::new();
        for bar in group {
            for (price, raw) in &bar.levels {
                let vol = (raw.bid_vol + raw.ask_vol) as f64;
                cum_pv += price.to_f64() * vol;
                cum_vol += vol;
                let bucket = price.bucket(step_paise);
                let e = levels.entry(bucket).or_default();
                e.0 += raw.bid_vol;
                e.1 += raw.ask_vol;
            }
        }
        let (open, high, low, close) =
            crate::engine::footprint::rollup_bar(group).unwrap_or((0, 0, 0, 0));
        let buy: i64 = levels.values().map(|v| v.1).sum();
        let sell: i64 = levels.values().map(|v| v.0).sum();
        let delta = buy - sell;
        cvd += delta;
        let poc = levels
            .iter()
            .max_by_key(|(_, v)| v.0 + v.1)
            .map(|(p, _)| *p)
            .unwrap_or(PriceTicks(0));
        let max_level = levels.values().map(|v| v.0 + v.1).max().unwrap_or(0);
        let price_keys: Vec<_> = levels.keys().copied().collect();
        let mut dto_levels = Vec::new();
        for (idx, price) in price_keys.iter().enumerate() {
            let (bid, ask) = levels[price];
            let ask_imbalance = if ask >= 100 {
                idx.checked_sub(1)
                    .and_then(|i| levels.get(&price_keys[i]))
                    .map(|(prev_bid, _)| ask as f64 >= ratio * (*prev_bid as f64))
                    .unwrap_or(false)
            } else {
                false
            };
            let bid_imbalance = if bid >= 100 {
                idx.checked_add(1)
                    .and_then(|i| price_keys.get(i))
                    .and_then(|next| levels.get(next))
                    .map(|(_, next_ask)| bid as f64 >= ratio * (*next_ask as f64))
                    .unwrap_or(false)
            } else {
                false
            };
            dto_levels.push(FootprintLevelDto {
                price: price.to_f64(),
                bid_vol: bid,
                ask_vol: ask,
                total_vol: bid + ask,
                delta: ask - bid,
                bid_imbalance,
                ask_imbalance,
                is_poc: *price == poc,
            });
        }
        let mut raw_levels = serde_json::Map::new();
        for (price, (bid, ask)) in &levels {
            raw_levels.insert(
                price.0.to_string(),
                serde_json::json!({"bidVol": bid, "askVol": ask}),
            );
        }
        out.push(FootprintBarDto {
            id: id as i64,
            open_time: group[0].open_time,
            close_time: group[0].open_time + interval as i64 * 60_000,
            open: PriceTicks(open).to_f64(),
            high: PriceTicks(high).to_f64(),
            low: PriceTicks(low).to_f64(),
            close: PriceTicks(close).to_f64(),
            volume: buy + sell,
            buy_volume: buy,
            sell_volume: sell,
            delta,
            cvd,
            vwap: if cum_vol > 0.0 { cum_pv / cum_vol } else { PriceTicks(close).to_f64() },
            poc_price: poc.to_f64(),
            max_level_vol: max_level,
            raw_levels,
            levels: dto_levels,
            sweeps: Vec::new(),
        });
    }
    out
}

#[cfg(test)]
mod aggregate_tests {
    use super::*;
    use crate::engine::footprint::{MinuteBar, RawLevel};
    use std::collections::BTreeMap;

    #[test]
    fn vwap_is_volume_weighted_and_step_buckets() {
        let mut levels = BTreeMap::new();
        levels.insert(PriceTicks(2_500_000), RawLevel { bid_vol: 30, ask_vol: 0 }); // 25000.00
        levels.insert(PriceTicks(2_501_000), RawLevel { bid_vol: 0, ask_vol: 10 }); // 25010.00
        let bar = MinuteBar {
            open_time: 0,
            open: PriceTicks(2_500_000),
            high: PriceTicks(2_501_000),
            low: PriceTicks(2_500_000),
            close: PriceTicks(2_501_000),
            cvd: 0,
            levels,
        };
        let out = aggregate_bars(&[bar], "5m", 10, 3.0);
        assert_eq!(out.len(), 1);
        assert!((out[0].vwap - 25002.5).abs() < 1e-9, "vwap {}", out[0].vwap);
        assert_eq!(out[0].levels.len(), 2); // 10pt rows keep 25000 and 25010 apart
        assert_eq!(out[0].delta, -20);
    }
}
