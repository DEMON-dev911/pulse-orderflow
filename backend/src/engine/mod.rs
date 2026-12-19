pub mod aggressor;
pub mod footprint;
pub mod profile;

use crate::engine::{
    aggressor::{AggressorTracker, Side},
    footprint::{session_aligned_bar_start, MinuteBar},
    profile::VolumeProfile,
};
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
                self.ltp = ltp;
                self.current_oi = oi;
                self.dom.timestamp = ts_ms;
                self.dom.ltp = ltp;
                self.dom.best_bid = best_bid;
                self.dom.best_ask = best_ask;
            }
            RawMarketEvent::Oi { oi, .. } => self.current_oi = oi,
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
        let oi_change = self.current_oi - self.day_open_oi;
        let oi_pct = if self.day_open_oi != 0 {
            oi_change as f64 * 100.0 / self.day_open_oi as f64
        } else {
            0.0
        };
        let point_change = self.ltp.to_f64() - self.prev_close;
        let pct_change = if self.prev_close != 0.0 {
            point_change * 100.0 / self.prev_close
        } else {
            0.0
        };
        let buildup = if point_change > 0.0 && oi_change > 0 {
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
        let sell_pct = 100.0 - buy_pct;
        let spread = (self.dom.best_ask.0 - self.dom.best_bid.0) as f64 / 100.0;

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
                            state = OrderFlowState::new("NIFTY FUT");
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
    let spread = (dom.best_ask.0 - dom.best_bid.0).max(0) as f64 / 100.0;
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

    let step_paise = match step {
        2 => 200,
        5 => 500,
        _ => 100,
    };
    let mut out = Vec::new();
    let mut cvd = 0i64;
    for (id, group) in groups.into_iter().enumerate() {
        let mut levels: BTreeMap<PriceTicks, (i64, i64)> = BTreeMap::new();
        for bar in group {
            for (price, raw) in &bar.levels {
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
            vwap: PriceTicks(close).to_f64(),
            poc_price: poc.to_f64(),
            max_level_vol: max_level,
            raw_levels,
            levels: dto_levels,
            sweeps: Vec::new(),
        });
    }
    out
}
