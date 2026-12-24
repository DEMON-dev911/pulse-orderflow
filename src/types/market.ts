export type ContractId = 'NIFTY_DEC_FUT' | 'NIFTY_JAN_FUT' | 'BANKNIFTY_DEC_FUT';

export type Timeframe = '1m' | '3m' | '5m' | '15m' | '30m' | '1h';

export type PriceStep = 1 | 2 | 5 | 10 | 25;

export type ImbalanceRatio = 200 | 300 | 400;

export type ChartTab = 'clusters' | 'footprint' | 'orderflow' | 'liquidity';

export type TapeFilter = 0 | 250 | 500 | 1000;

export type DrawingTool =
  | 'crosshair'
  | 'trendline'
  | 'horizontal'
  | 'fib'
  | 'measure';

export type OiBuildupTag =
  | 'Long Buildup'
  | 'Short Covering'
  | 'Short Buildup'
  | 'Long Unwinding';

export interface ContractSpec {
  id: ContractId;
  symbol: string;
  exchange: string;
  tickSize: number;
  lotSize: number;
  basePrice: number;
  prevClose: number;
  baseOi: number;
}

export interface FootprintLevel {
  price: number;
  bidVol: number;
  askVol: number;
  totalVol: number;
  delta: number;
  bidImbalance: boolean;
  askImbalance: boolean;
  isPoc: boolean;
}

export interface FootprintBar {
  id: number;
  openTime: number;
  closeTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  buyVolume: number;
  sellVolume: number;
  delta: number;
  cvd: number;
  vwap: number;
  pocPrice: number;
  maxLevelVol: number;
  /** Raw tick volume keyed by quantized 0.5pt or 1pt price string for fast re-bucketing */
  rawLevels: Record<string, { bidVol: number; askVol: number }>;
  /** Computed levels at current price step */
  levels: FootprintLevel[];
  /** Notable institutional sweep markers inside this bar */
  sweeps: Array<{
    price: number;
    qty: number;
    side: 'BUY' | 'SELL';
    timestamp: number;
  }>;
}

export interface DomLevel {
  price: number;
  qty: number;
  orders: number;
  total: number;
}

export interface DomSnapshot {
  timestamp: number;
  ltp: number;
  bestBid: number;
  bestAsk: number;
  spread: number;
  asks: DomLevel[];
  bids: DomLevel[];
  totalBidQty: number;
  totalAskQty: number;
}

export interface TapePrint {
  id: number;
  price: number;
  qty: number;
  side: 'BUY' | 'SELL';
  timestamp: number;
  isSweep: boolean;
}

export interface SessionStats {
  symbol: string;
  ltp: number;
  prevClose: number;
  pointChange: number;
  percentChange: number;
  bestBid: number;
  bestAsk: number;
  spread: number;
  sessionDelta: number;
  sessionDeltaPct: number;
  deltaSparkline: number[];
  totalVolume: number;
  buyVolume: number;
  sellVolume: number;
  buyPct: number;
  sellPct: number;
  openInterest: number;
  oiChange: number;
  oiChangePct: number;
  oiBuildup: OiBuildupTag;
  vwap: number;
  vwapDistance: number;
  sessionPoc: number;
  vah: number;
  val: number;
  latencyMs: number;
  tickRate: number;
}

export interface LiquidityZone {
  id: string;
  side: 'BID' | 'ASK';
  priceLow: number;
  priceHigh: number;
  strength: number; // 0..1
  startBarIndex: number;
  endBarIndex: number;
  label: string;
}

export interface VolumeProfileBucket {
  price: number;
  buyVol: number;
  sellVol: number;
  totalVol: number;
  isPoc: boolean;
  inValueArea: boolean;
}

export interface SessionVolumeProfile {
  buckets: VolumeProfileBucket[];
  poc: number;
  vah: number;
  val: number;
  maxVol: number;
  totalVol: number;
}

export interface ChartDrawing {
  id: string;
  type: Exclude<DrawingTool, 'crosshair'>;
  barIndex1: number;
  price1: number;
  barIndex2: number;
  price2: number;
}

export type FeedMode =
  | 'LIVE'
  | 'HISTORY'
  | 'REPLAY'
  | 'REPLAY_PAUSED'
  | 'AUTH_REQUIRED'
  | 'STANDBY'
  | 'OFFLINE'
  | 'CONNECTING';

export type DataSource = 'live' | 'historical' | 'replay' | 'none';

export interface MarketSnapshotEvent {
  type: 'init' | 'tick';
  timestamp: number;
  dataSource?: DataSource;
  isEstimatedDelta?: boolean;
  sessionDate?: string | null;
  bars: FootprintBar[];
  dom: DomSnapshot;
  latestPrints: TapePrint[];
  tapeBuffer: TapePrint[];
  stats: SessionStats;
  liquidityZones: LiquidityZone[];
  /** Resting liquidity map per price bucket for Liquidity tab */
  restingLiquidity: Map<number, { bidQty: number; askQty: number }>;
  /** Session-wide raw volume by 1pt price level */
  sessionRawProfile: Map<number, { buyVol: number; sellVol: number }>;
}

export interface ChartViewportState {
  /** Number of bars visible across the main canvas width */
  visibleBars: number;
  /** Offset from the right edge (0 = pinned to live bar, >0 = panned left into history) */
  rightOffsetBars: number;
  /** Vertical zoom multiplier (1 = auto-fit with padding) */
  priceZoom: number;
  /** Manual vertical price pan offset in points */
  pricePanOffset: number;
  /** Active crosshair state shared across main chart & synced Delta/CVD panel */
  hoverBarIndex: number | null;
  hoverPrice: number | null;
  hoverX: number | null;
  hoverY: number | null;
}

/** User chart preferences, persisted in localStorage */
export interface ChartSettings {
  showVwap: boolean;
  showBarStats: boolean;
  showLiquidityZones: boolean;
  showImbalances: boolean;
  showCrosshairTooltip: boolean;
  bullColor: string;
  bearColor: string;
}
