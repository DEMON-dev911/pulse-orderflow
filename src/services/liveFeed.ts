import type {
  MarketSnapshotEvent,
  MarketSnapshotEvent as Snapshot,
  PriceStep,
  Timeframe,
  ImbalanceRatio,
  DomSnapshot,
  TapePrint,
  FootprintBar,
  LiquidityZone,
  SessionStats,
  VolumeProfileBucket,
  SessionVolumeProfile,
} from '../types/market';

// Same-origin by default: the dev server proxies /api and /ws to the Rust backend,
// so any device that can open the page can reach the backend (and its .env credentials stay on the server).
// Set VITE_API_BASE (e.g. https://api.example.com) when the backend lives on another host.
export const API_BASE: string = import.meta.env.VITE_API_BASE ?? '';
export const WS_URL = `${(API_BASE || window.location.origin).replace(/^http/, 'ws')}/ws/stream`;

export interface StreamOptions {
  timeframe: Timeframe;
  priceStep: PriceStep;
  imbalanceRatio: ImbalanceRatio;
  domDepth: number;
  baseUrl?: string;
  wsUrl?: string;
}

export interface MarketStreamHandle {
  unsubscribe: () => void;
  setPaused: (paused: boolean) => void;
  setPriceStep: (step: PriceStep) => void;
  setImbalanceRatio: (ratio: ImbalanceRatio) => void;
  setDomDepth: (depth: number) => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asNumberMap<T>(input: unknown): Map<number, T> {
  if (!isRecord(input)) return new Map();
  const entries = Object.entries(input)
    .map(([key, value]) => [Number(key), value] as const)
    .filter(([key]) => Number.isFinite(key));
  return new Map(entries as Array<[number, T]>);
}

function normalizeSnapshot(
  value: unknown,
  fallbackType: 'init' | 'tick' = 'init',
): MarketSnapshotEvent | null {
  if (!isRecord(value) || value.type === 'status') return null;
  return {
    type: value.type === 'tick' ? 'tick' : fallbackType,
    timestamp: typeof value.timestamp === 'number' ? value.timestamp : Date.now(),
    dataSource:
      value.dataSource === 'live' ||
      value.dataSource === 'historical' ||
      value.dataSource === 'replay' ||
      value.dataSource === 'none'
        ? value.dataSource
        : undefined,
    isEstimatedDelta:
      typeof value.isEstimatedDelta === 'boolean' ? value.isEstimatedDelta : undefined,
    sessionDate: typeof value.sessionDate === 'string' ? value.sessionDate : null,
    bars: Array.isArray(value.bars) ? value.bars as FootprintBar[] : [],
    dom: value.dom as DomSnapshot,
    latestPrints: Array.isArray(value.latestPrints) ? value.latestPrints as TapePrint[] : [],
    tapeBuffer: Array.isArray(value.tapeBuffer) ? value.tapeBuffer as TapePrint[] : [],
    stats: value.stats as SessionStats,
    liquidityZones: Array.isArray(value.liquidityZones) ? value.liquidityZones as LiquidityZone[] : [],
    restingLiquidity: asNumberMap(value.restingLiquidity),
    sessionRawProfile: asNumberMap(value.sessionRawProfile),
  };
}

export function subscribeMarketStream(
  callback: (event: Snapshot) => void,
  options: StreamOptions,
): MarketStreamHandle {
  const baseUrl = options.baseUrl ?? API_BASE;
  const wsUrl = options.wsUrl ?? WS_URL;
  let destroyed = false;
  let socket: WebSocket | null = null;
  let reconnectAttempt = 0;
  let reconnectTimer: number | undefined;
  let paused = false;
  let timeframe = options.timeframe;
  let priceStep = options.priceStep;
  let imbalanceRatio = options.imbalanceRatio;
  let domDepth = options.domDepth;

  const configure = () => {
    if (socket?.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({
        type: 'configure',
        timeframe,
        step: priceStep,
        imbalanceRatio: imbalanceRatio / 100,
        domDepth,
      }));
    }
  };

  const bootstrap = async () => {
    try {
      const response = await fetch(
        `${baseUrl}/api/bootstrap?timeframe=${timeframe}&step=${priceStep}&imbalance=${imbalanceRatio}`,
      );
      if (!response.ok) return;
      const snapshot = normalizeSnapshot(await response.json(), 'init');
      if (snapshot && !paused) callback(snapshot);
    } catch {
      // No fallback data is generated; the terminal remains at its last real state.
    }
  };

  const connect = () => {
    if (destroyed) return;
    socket = new WebSocket(wsUrl);
    socket.onopen = () => {
      reconnectAttempt = 0;
      configure();
    };
    socket.onmessage = (message) => {
      try {
        const snapshot = normalizeSnapshot(JSON.parse(message.data) as unknown, 'tick');
        if (snapshot && !paused) callback(snapshot);
      } catch {
        // Ignore malformed relay frames.
      }
    };
    socket.onclose = () => {
      if (destroyed) return;
      const delay = Math.min(30_000, 1000 * (2 ** reconnectAttempt));
      reconnectAttempt += 1;
      reconnectTimer = window.setTimeout(connect, delay);
    };
  };

  bootstrap();
  connect();

  return {
    unsubscribe: () => {
      destroyed = true;
      if (reconnectTimer !== undefined) window.clearTimeout(reconnectTimer);
      socket?.close();
    },
    setPaused: (value) => { paused = value; },
    setPriceStep: (step) => { priceStep = step; bootstrap(); configure(); },
    setImbalanceRatio: (ratio) => { imbalanceRatio = ratio; bootstrap(); configure(); },
    setDomDepth: (depth) => { domDepth = depth; configure(); },
  };
}
