import { useEffect, useRef, useState } from 'react';
import { DeltaCvdCanvas } from './components/DeltaCvdCanvas';
import { FeedSettingsModal } from './components/FeedSettingsModal';
import { FilteredTape } from './components/FilteredTape';
import { IconRail } from './components/IconRail';
import { KpiStrip } from './components/KpiStrip';
import { MainChartCanvas } from './components/MainChartCanvas';
import { OrderBookDom } from './components/OrderBookDom';
import { TopHeader } from './components/TopHeader';
import { VolumeProfileCanvas } from './components/VolumeProfileCanvas';
import {
  subscribeMarketStream,
  type MarketStreamHandle,
} from './services/liveFeed';
import type {
  ChartTab,
  ChartViewportState,
  ContractId,
  ImbalanceRatio,
  MarketSnapshotEvent,
  PriceStep,
  TapeFilter,
  Timeframe,
} from './types/market';

type FeedMode =
  | 'LIVE'
  | 'REPLAY'
  | 'REPLAY_PAUSED'
  | 'STANDBY'
  | 'OFFLINE'
  | 'CONNECTING';

interface HealthResponse {
  mode?: FeedMode;
  connected?: boolean;
  lastError?: string | null;
  latencyMs?: number;
  oauthConfigured?: boolean;
}

const HEALTH_URL = 'http://127.0.0.1:8080/api/health';
const FYERS_LOGIN_URL = 'http://127.0.0.1:8080/api/auth/fyers/login';

export default function App() {
  // UI control states only (NEVER live tick data!)
  const [contractId, setContractId] = useState<ContractId>('NIFTY_DEC_FUT');
  const [timeframe, setTimeframe] = useState<Timeframe>('5m');
  const [priceStep, setPriceStep] = useState<PriceStep>(2);
  const [imbalanceRatio, setImbalanceRatio] = useState<ImbalanceRatio>(300);
  const [activeTab, setActiveTab] = useState<ChartTab>('footprint');
  const [tapeFilter, setTapeFilter] = useState<TapeFilter>(0);
  const [domDepth, setDomDepth] = useState<number>(20);
  const [paused, setPaused] = useState<boolean>(false);
  const [feedMode, setFeedMode] = useState<FeedMode>('STANDBY');
  const [backendOnline, setBackendOnline] = useState(false);
  const [oauthConfigured, setOauthConfigured] = useState(false);
  const [feedError, setFeedError] = useState('Connect FYERS or start a SQLite replay.');
  const [lastError, setLastError] = useState<string | null>(null);
  const [feedLatencyMs, setFeedLatencyMs] = useState(0);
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
        setBackendOnline(true);
        setOauthConfigured(health.oauthConfigured ?? false);
        setFeedMode(health.mode ?? 'OFFLINE');
        setFeedLatencyMs(health.latencyMs ?? 0);
        setLastError(health.lastError ?? null);
        setFeedError(health.lastError ??
          (health.mode === 'CONNECTING'
            ? 'Connecting to FYERS…'
            : health.mode === 'REPLAY' || health.mode === 'REPLAY_PAUSED'
              ? 'Playing recorded SQLite market data.'
            : health.connected
              ? 'Connected. Waiting for market bars…'
              : 'Connect FYERS or start a SQLite replay.'));
        if (
          !health.connected &&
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
        setFeedError('Waiting for Rust Backend on :8080...');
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

  const handleToggleDomDepth = () => {
    setDomDepth((prev) => (prev === 20 ? 50 : 20));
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
      className="flex h-screen w-screen overflow-hidden bg-[#05070B] text-[#CBD5E1] select-none"
      data-stream-state={paused ? 'paused' : 'running'}
    >
      {/* Slim 48px Left Icon Rail */}
      <IconRail
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        onOpenFeedModal={() => setFeedModalOpen(true)}
        domDepth={domDepth}
        onToggleDomDepth={handleToggleDomDepth}
      />

      {/* Right Main Terminal Workspace */}
      <div className="flex flex-col flex-1 min-w-0 h-full overflow-hidden">
        {/* Zone 1: Compact 44px Top Header Bar */}
        <TopHeader
          marketRef={marketRef}
          contractId={contractId}
          onContractChange={setContractId}
          timeframe={timeframe}
          onTimeframeChange={setTimeframe}
          priceStep={priceStep}
          onPriceStepChange={setPriceStep}
          imbalanceRatio={imbalanceRatio}
          onImbalanceRatioChange={setImbalanceRatio}
          paused={paused}
          onTogglePause={() => setPaused((p) => !p)}
          backendOnline={backendOnline}
          oauthConfigured={oauthConfigured}
          feedMode={feedMode}
          latencyMs={feedLatencyMs}
          onConnectFyers={handleConnectFyers}
          onDisconnectFyers={handleDisconnectFyers}
          onOpenFeedModal={() => setFeedModalOpen(true)}
        />

        {/* Locked Viewport Terminal Body */}
        <main className="flex flex-col flex-1 min-h-0 p-2 gap-2 overflow-hidden">
          {/* Zone 2: Slim 62px Top KPI Strip */}
          <KpiStrip marketRef={marketRef} />

          {/* Lower Split: Center Chart + Bottom Analytics (Left) | DOM + Tape (Right) */}
          <div className="flex flex-1 min-h-0 gap-2 overflow-hidden">
            {/* Center Column: Zone 3 (Main Chart) + Zone 5 (Bottom Analytics Strip) */}
            <div className="flex flex-col flex-1 min-w-0 min-h-0 gap-2 overflow-hidden">
              <MainChartCanvas
                marketRef={marketRef}
                viewportRef={viewportRef}
                activeTab={activeTab}
                onTabChange={setActiveTab}
                priceStep={priceStep}
                imbalanceRatio={imbalanceRatio}
                emptyMessage={feedError}
              />

              {/* Zone 5: Bottom Analytics Strip (2 Synced Canvas Panels) */}
              <div className="flex h-[194px] shrink-0 gap-2 min-w-0">
                <DeltaCvdCanvas marketRef={marketRef} viewportRef={viewportRef} emptyMessage={feedError} />
                <VolumeProfileCanvas marketRef={marketRef} priceStep={priceStep} emptyMessage={feedError} />
              </div>
            </div>

            {/* Zone 4: Right Panel — Pro Order Book (DOM) Top & Filtered Tape Bottom */}
            <div className="flex flex-col w-[316px] xl:w-[332px] shrink-0 min-h-0 gap-2 overflow-hidden">
              <OrderBookDom
                marketRef={marketRef}
                domDepth={domDepth}
                onDomDepthChange={setDomDepth}
              />
              <FilteredTape
                marketRef={marketRef}
                tapeFilter={tapeFilter}
                onTapeFilterChange={setTapeFilter}
              />
            </div>
          </div>
        </main>
      </div>

      {/* Swappable Stream Adapter Modal */}
      <FeedSettingsModal
        open={feedModalOpen}
        onClose={() => setFeedModalOpen(false)}
        backendOnline={backendOnline}
        feedMode={feedMode}
        lastError={lastError}
        onConnectFyers={handleConnectFyers}
        onDisconnectFyers={handleDisconnectFyers}
      />
    </div>
  );
}
