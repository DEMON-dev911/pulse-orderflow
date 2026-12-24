import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  BarChart3,
  BookOpen,
  Crosshair,
  Gauge,
  GitCommitHorizontal,
  Minus,
  PanelRightClose,
  Plug,
  Ruler,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import { ChartSettingsModal } from './components/ChartSettingsModal';
import { DeltaCvdCanvas, VtdStats } from './components/DeltaCvdCanvas';
import { FeedSettingsModal } from './components/FeedSettingsModal';
import { FilteredTape } from './components/FilteredTape';
import { KpiStrip } from './components/KpiStrip';
import { MainChartCanvas } from './components/MainChartCanvas';
import { OrderBookDom } from './components/OrderBookDom';
import { Toolbar } from './components/Toolbar';
import { VolumeProfileCanvas } from './components/VolumeProfileCanvas';
import { formatIstTime } from './utils/orderflowMath';
import {
  subscribeMarketStream,
  type MarketStreamHandle,
} from './services/liveFeed';
import type {
  ChartSettings,
  ChartTab,
  DrawingTool,
  ChartViewportState,
  ContractId,
  FeedMode,
  ImbalanceRatio,
  MarketSnapshotEvent,
  PriceStep,
  TapeFilter,
  Timeframe,
} from './types/market';

interface HealthResponse {
  mode?: FeedMode;
  provider?: string;
  resolvedSymbol?: string | null;
  lotSize?: number | null;
  sessionDate?: string | null;
  isEstimatedDelta?: boolean;
  marketOpen?: boolean;
  connected?: boolean;
  lastError?: string | null;
  latencyMs?: number;
  angelConfigured?: boolean;
  oauthConfigured?: boolean;
}

const HEALTH_URL = 'http://127.0.0.1:8080/api/health';
const FYERS_LOGIN_URL = 'http://127.0.0.1:8080/api/auth/fyers/login';
const ANGEL_RECONNECT_URL = 'http://127.0.0.1:8080/api/auth/angel/reconnect';

const DEFAULT_SETTINGS: ChartSettings = {
  showVwap: true,
  showBarStats: true,
  showLiquidityZones: false,
  showImbalances: true,
  showCrosshairTooltip: false,
  bullColor: '#22AB94',
  bearColor: '#F23645',
};

interface Prefs {
  timeframe: Timeframe;
  priceStep: PriceStep;
  imbalanceRatio: ImbalanceRatio;
  activeTab: ChartTab;
  settings: ChartSettings;
  sidePanel: SidePanel | null;
}
type SidePanel = 'dom' | 'profile' | 'stats';

const PREFS_KEY = 'pulse.prefs.v1';
function loadPrefs(): Partial<Prefs> {
  try {
    return JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}') as Partial<Prefs>;
  } catch {
    return {};
  }
}
const saved = loadPrefs();

const DRAW_TOOLS: Array<{ id: DrawingTool; label: string; icon: ReactNode }> = [
  { id: 'crosshair', label: 'Crosshair & pan (Esc)', icon: <Crosshair className="w-[18px] h-[18px]" /> },
  { id: 'trendline', label: 'Trend line (Alt+T)', icon: <GitCommitHorizontal className="w-[18px] h-[18px] -rotate-45" /> },
  { id: 'horizontal', label: 'Horizontal line (Alt+H)', icon: <Minus className="w-[18px] h-[18px]" /> },
  { id: 'fib', label: 'Fib retracement (Alt+F)', icon: <SlidersHorizontal className="w-[18px] h-[18px]" /> },
  { id: 'measure', label: 'Measure (Alt+M)', icon: <Ruler className="w-[18px] h-[18px]" /> },
];
// Alt+key like TradingView / Angel One charts; e.code because Alt changes e.key on macOS
const TOOL_KEYS: Record<string, DrawingTool> = {
  KeyT: 'trendline',
  KeyH: 'horizontal',
  KeyF: 'fib',
  KeyM: 'measure',
};
const PANELS: Array<{ id: SidePanel; label: string; icon: ReactNode }> = [
  { id: 'dom', label: 'Order book & tape', icon: <BookOpen className="w-[18px] h-[18px]" /> },
  { id: 'profile', label: 'Session volume profile', icon: <BarChart3 className="w-[18px] h-[18px]" /> },
  { id: 'stats', label: 'Session stats', icon: <Gauge className="w-[18px] h-[18px]" /> },
];
const TF_MINUTES: Record<Timeframe, number> = { '1m': 1, '3m': 3, '5m': 5, '15m': 15, '30m': 30, '1h': 60 };
const RANGES: Array<{ label: string; minutes: number }> = [
  { label: '30m', minutes: 30 },
  { label: '1H', minutes: 60 },
  { label: '2H', minutes: 120 },
  { label: '4H', minutes: 240 },
  { label: '1D', minutes: 375 },
];
const railBtn = (active: boolean) =>
  `w-9 h-9 rounded flex items-center justify-center transition-colors cursor-pointer ${
    active ? 'bg-[#1A1A1A] text-[#2962FF]' : 'text-[#B2B5BE] hover:bg-[#1A1A1A] hover:text-white'
  }`;

export default function App() {
  // UI control states only (NEVER live tick data!)
  const [contractId] = useState<ContractId>('NIFTY_DEC_FUT');
  const [timeframe, setTimeframe] = useState<Timeframe>(saved.timeframe ?? '5m');
  const [priceStep, setPriceStep] = useState<PriceStep>(saved.priceStep ?? 5);
  const [imbalanceRatio, setImbalanceRatio] = useState<ImbalanceRatio>(saved.imbalanceRatio ?? 300);
  const [activeTab, setActiveTab] = useState<ChartTab>(saved.activeTab ?? 'clusters');
  const [settings, setSettings] = useState<ChartSettings>({ ...DEFAULT_SETTINGS, ...saved.settings });
  const [sidePanel, setSidePanel] = useState<SidePanel | null>(
    saved.sidePanel === undefined ? 'dom' : saved.sidePanel,
  );
  const [activeTool, setActiveTool] = useState<DrawingTool>('crosshair');
  const [clearSignal, setClearSignal] = useState(0);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const clockRef = useRef<HTMLSpanElement | null>(null);
  const [tapeFilter, setTapeFilter] = useState<TapeFilter>(0);
  const [domDepth, setDomDepth] = useState<number>(5);
  const [paused, setPaused] = useState<boolean>(false);
  const [provider, setProvider] = useState<string>('angel_one');
  const [resolvedSymbol, setResolvedSymbol] = useState<string | null>(null);
  const [lotSize, setLotSize] = useState<number | null>(null);
  const [sessionDate, setSessionDate] = useState<string | null>(null);
  const [feedMode, setFeedMode] = useState<FeedMode>('CONNECTING');
  const [backendOnline, setBackendOnline] = useState(false);
  const [angelConfigured, setAngelConfigured] = useState(false);
  const [oauthConfigured, setOauthConfigured] = useState(false);
  const [feedError, setFeedError] = useState('Connecting to Angel One SmartAPI…');
  const [lastError, setLastError] = useState<string | null>(null);
  const [feedLatencyMs, setFeedLatencyMs] = useState(0);
  const [reconnecting, setReconnecting] = useState(false);
  const [feedModalOpen, setFeedModalOpen] = useState<boolean>(false);

  // Zero-lag mutable ref buffers for 60 FPS canvas & direct-DOM updates
  const marketRef = useRef<MarketSnapshotEvent | null>(null);
  const streamHandleRef = useRef<MarketStreamHandle | null>(null);
  const viewportRef = useRef<ChartViewportState>({
    visibleBars: 8,
    rightOffsetBars: 0,
    priceZoom: 1,
    pricePanOffset: 0,
    hoverBarIndex: null,
    hoverPrice: null,
    hoverX: null,
    hoverY: null,
  });

  useEffect(() => {
    let active = true;
    const refreshHealth = async () => {
      try {
        const response = await fetch(HEALTH_URL);
        if (!response.ok) throw new Error(`Backend returned HTTP ${response.status}`);
        const health = (await response.json()) as HealthResponse;
        if (!active) return;
        const nextProvider = health.provider ?? 'angel_one';
        setBackendOnline(true);
        setProvider(nextProvider);
        setResolvedSymbol(health.resolvedSymbol ?? null);
        setLotSize(health.lotSize ?? null);
        setSessionDate(health.sessionDate ?? null);
        setAngelConfigured(health.angelConfigured ?? false);
        setOauthConfigured(health.oauthConfigured ?? false);
        setFeedMode(health.mode ?? 'OFFLINE');
        setFeedLatencyMs(health.latencyMs ?? 0);
        setLastError(health.lastError ?? null);
        if (nextProvider !== 'fyers') {
          setDomDepth(5);
        }
        setFeedError(
          health.lastError ??
            (health.mode === 'CONNECTING'
              ? nextProvider === 'fyers'
                ? 'Connecting to FYERS…'
                : 'Authenticating Angel One SmartAPI & resolving NIFTY Futures…'
              : health.mode === 'HISTORY'
                ? `Loading historical candles (${health.sessionDate ?? 'last trading day'})…`
                : health.mode === 'REPLAY' || health.mode === 'REPLAY_PAUSED'
                  ? 'Playing recorded SQLite market data.'
                  : health.mode === 'AUTH_REQUIRED'
                    ? 'Configure Angel One credentials in backend/.env.'
                    : health.connected
                      ? 'Connected. Waiting for market bars…'
                      : 'Angel One SmartAPI offline. Use Reconnect to retry.'),
        );
        if (
          !health.connected &&
          health.mode !== 'HISTORY' &&
          health.mode !== 'REPLAY' &&
          health.mode !== 'REPLAY_PAUSED'
        ) {
          marketRef.current = null;
        }
      } catch {
        if (!active) return;
        setBackendOnline(false);
        setOauthConfigured(false);
        setFeedMode('OFFLINE');
        setFeedError('Backend unavailable on :8080. Start with npm run run.');
        setFeedLatencyMs(0);
        setLastError(null);
        marketRef.current = null;
      }
    };

    void refreshHealth();
    const timer = window.setInterval(() => void refreshHealth(), 2000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  // Subscribe to swappable market stream whenever contract or timeframe changes
  useEffect(() => {
    const handle = subscribeMarketStream(
      (snapshot) => {
        if (snapshot.bars.length === 0 && snapshot.stats.ltp === 0) return;
        marketRef.current = snapshot;
      },
      {
        timeframe,
        priceStep,
        imbalanceRatio,
        domDepth,
      },
    );
    streamHandleRef.current = handle;
    handle.setPaused(paused);

    // Reset pan offset on contract/timeframe switch
    viewportRef.current.rightOffsetBars = 0;
    viewportRef.current.pricePanOffset = 0;

    return () => {
      handle.unsubscribe();
      streamHandleRef.current = null;
    };
    // Intentionally recreate stream only when contract, timeframe, or feed endpoint changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contractId, timeframe]);

  // Propagate hot-swappable stream parameters without resetting session history
  useEffect(() => {
    streamHandleRef.current?.setPaused(paused);
  }, [paused]);

  useEffect(() => {
    streamHandleRef.current?.setPriceStep(priceStep);
  }, [priceStep]);

  useEffect(() => {
    streamHandleRef.current?.setImbalanceRatio(imbalanceRatio);
  }, [imbalanceRatio]);

  useEffect(() => {
    streamHandleRef.current?.setDomDepth(domDepth);
  }, [domDepth]);

  useEffect(() => {
    const prefs: Prefs = { timeframe, priceStep, imbalanceRatio, activeTab, settings, sidePanel };
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  }, [timeframe, priceStep, imbalanceRatio, activeTab, settings, sidePanel]);

  // Drawing-tool keyboard shortcuts (ignored while typing in inputs)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey) return;
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
      if (settingsOpen || feedModalOpen) return;
      const tool = e.key === 'Escape' ? 'crosshair' : e.altKey ? TOOL_KEYS[e.code] : undefined;
      if (tool) {
        e.preventDefault();
        setActiveTool(tool);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [settingsOpen, feedModalOpen]);

  useEffect(() => {
    const id = window.setInterval(() => {
      if (clockRef.current) clockRef.current.textContent = `${formatIstTime(Date.now())} (UTC+05:30)`;
    }, 1000);
    return () => window.clearInterval(id);
  }, []);

  const setRange = (minutes: number) => {
    viewportRef.current.visibleBars = Math.max(3, Math.round(minutes / TF_MINUTES[timeframe]));
    viewportRef.current.rightOffsetBars = 0;
    viewportRef.current.pricePanOffset = 0;
  };

  const symbolLabel = resolvedSymbol ? resolvedSymbol.replace(/^(NFO|NSE):/, '') : 'NIFTY FUT';

  const handleReconnectAngel = async () => {
    setReconnecting(true);
    try {
      const response = await fetch(ANGEL_RECONNECT_URL, { method: 'POST' });
      const result = (await response.json()) as { error?: string };
      if (!response.ok) {
        throw new Error(result.error ?? `Backend returned HTTP ${response.status}`);
      }
      setLastError(null);
      setFeedError('Re-authenticating Angel One SmartAPI via TOTP…');
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Could not reconnect Angel One.';
      setLastError(message);
      setFeedError(message);
    } finally {
      setReconnecting(false);
    }
  };

  const handleConnectFyers = () => {
    window.location.assign(FYERS_LOGIN_URL);
  };

  const handleDisconnectFyers = async () => {
    try {
      const response = await fetch('http://127.0.0.1:8080/api/auth/logout', {
        method: 'POST',
      });
      if (!response.ok) {
        const result = (await response.json()) as { error?: string };
        throw new Error(result.error ?? `Backend returned HTTP ${response.status}`);
      }
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Could not disconnect the FYERS session.';
      setLastError(message);
      setFeedError(message);
    }
  };

  return (
    <div
      className="flex flex-col h-screen w-screen overflow-hidden bg-[#0A0A0A] text-[#D1D4DC] select-none"
      data-stream-state={paused ? 'paused' : 'running'}
    >
      <Toolbar
        marketRef={marketRef}
        symbol={symbolLabel}
        timeframe={timeframe}
        onTimeframeChange={setTimeframe}
        chartMode={activeTab}
        onChartModeChange={setActiveTab}
        priceStep={priceStep}
        onPriceStepChange={setPriceStep}
        imbalanceRatio={imbalanceRatio}
        onImbalanceRatioChange={setImbalanceRatio}
        paused={paused}
        onTogglePause={() => setPaused((p) => !p)}
        backendOnline={backendOnline}
        feedMode={feedMode}
        reconnecting={reconnecting}
        onReconnect={() => void handleReconnectAngel()}
        onOpenFeed={() => setFeedModalOpen(true)}
        onOpenSettings={() => setSettingsOpen(true)}
      />

      <div className="flex flex-1 min-h-0">
        {/* Left drawing-tools rail */}
        <nav aria-label="Drawing tools" className="flex flex-col items-center gap-1 w-12 py-2 border-r border-[#1F1F1F] bg-[#0A0A0A] shrink-0">
          {DRAW_TOOLS.map((t) => (
            <button
              key={t.id}
              type="button"
              title={t.label}
              aria-label={t.label}
              aria-pressed={activeTool === t.id}
              onClick={() => setActiveTool(t.id)}
              className={railBtn(activeTool === t.id)}
            >
              {t.icon}
            </button>
          ))}
          <div className="w-6 h-px bg-[#1F1F1F] my-1" />
          <button
            type="button"
            title="Remove all drawings"
            aria-label="Remove all drawings"
            onClick={() => setClearSignal((n) => n + 1)}
            className={railBtn(false)}
          >
            <Trash2 className="w-[18px] h-[18px]" />
          </button>
        </nav>

        {/* Chart column */}
        <main className="flex flex-col flex-1 min-w-0 min-h-0">
          <MainChartCanvas
            marketRef={marketRef}
            viewportRef={viewportRef}
            activeTab={activeTab}
            activeTool={activeTool}
            onToolChange={setActiveTool}
            clearDrawingsSignal={clearSignal}
            settings={settings}
            legend={`${symbolLabel} · ${timeframe} · NSE`}
            priceStep={priceStep}
            emptyMessage={feedError}
          />
          <div className="flex h-[180px] shrink-0 border-t border-[#1F1F1F]">
            <DeltaCvdCanvas marketRef={marketRef} viewportRef={viewportRef} emptyMessage={feedError} />
            <VtdStats marketRef={marketRef} />
          </div>
          <footer className="flex items-center h-8 px-2 gap-1 border-t border-[#1F1F1F] bg-[#0A0A0A] text-[12px] shrink-0">
            {RANGES.map((r) => (
              <button
                key={r.label}
                type="button"
                onClick={() => setRange(r.minutes)}
                className="h-6 px-2 rounded text-[#B2B5BE] hover:bg-[#1A1A1A] hover:text-white cursor-pointer"
              >
                {r.label}
              </button>
            ))}
            <div className="flex-1" />
            {sessionDate && feedMode !== 'LIVE' && (
              <span className="text-[#787B86] mr-3">Session {sessionDate}</span>
            )}
            <span ref={clockRef} className="font-num text-[#B2B5BE]" />
          </footer>
        </main>

        {/* Right side panel */}
        {sidePanel && (
          <aside className="flex flex-col w-[320px] shrink-0 min-h-0 gap-2 p-2 border-l border-[#1F1F1F] bg-[#0A0A0A] overflow-y-auto terminal-scroll">
            <div className="flex items-center justify-between h-6 px-1 shrink-0">
              <span className="text-[12px] font-semibold text-[#D1D4DC]">
                {PANELS.find((x) => x.id === sidePanel)?.label}
              </span>
              <button
                type="button"
                onClick={() => setSidePanel(null)}
                aria-label="Close panel"
                title="Close panel"
                className="p-1 rounded text-[#787B86] hover:bg-[#1A1A1A] hover:text-white cursor-pointer"
              >
                <PanelRightClose className="w-4 h-4" />
              </button>
            </div>
            {sidePanel === 'dom' && (
              <>
                <OrderBookDom
                  marketRef={marketRef}
                  domDepth={domDepth}
                  provider={provider}
                  onDomDepthChange={setDomDepth}
                />
                <div className="flex flex-col min-h-[260px] flex-1">
                  <FilteredTape marketRef={marketRef} tapeFilter={tapeFilter} onTapeFilterChange={setTapeFilter} />
                </div>
              </>
            )}
            {sidePanel === 'profile' && (
              <div className="flex flex-1 min-h-[420px]">
                <VolumeProfileCanvas marketRef={marketRef} priceStep={priceStep} emptyMessage={feedError} />
              </div>
            )}
            {sidePanel === 'stats' && <KpiStrip marketRef={marketRef} stacked />}
          </aside>
        )}

        {/* Right icon rail */}
        <nav aria-label="Panels" className="flex flex-col items-center gap-1 w-12 py-2 border-l border-[#1F1F1F] bg-[#0A0A0A] shrink-0">
          {PANELS.map((x) => (
            <button
              key={x.id}
              type="button"
              title={x.label}
              aria-label={x.label}
              aria-pressed={sidePanel === x.id}
              onClick={() => setSidePanel((cur) => (cur === x.id ? null : x.id))}
              className={railBtn(sidePanel === x.id)}
            >
              {x.icon}
            </button>
          ))}
          <div className="w-6 h-px bg-[#1F1F1F] my-1" />
          <button
            type="button"
            title="Data feed (Angel One)"
            aria-label="Data feed settings"
            onClick={() => setFeedModalOpen(true)}
            className={railBtn(false)}
          >
            <Plug className="w-[18px] h-[18px]" />
          </button>
        </nav>
      </div>

      <ChartSettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        settings={settings}
        onChange={setSettings}
        onReset={() => setSettings(DEFAULT_SETTINGS)}
        onOpenFeed={() => {
          setSettingsOpen(false);
          setFeedModalOpen(true);
        }}
      />

      <FeedSettingsModal
        open={feedModalOpen}
        onClose={() => setFeedModalOpen(false)}
        backendOnline={backendOnline}
        provider={provider}
        feedMode={feedMode}
        resolvedSymbol={resolvedSymbol}
        lotSize={lotSize}
        sessionDate={sessionDate}
        lastError={lastError}
        onReconnectAngel={handleReconnectAngel}
        onConnectFyers={handleConnectFyers}
        onDisconnectFyers={handleDisconnectFyers}
      />
    </div>
  );
}
