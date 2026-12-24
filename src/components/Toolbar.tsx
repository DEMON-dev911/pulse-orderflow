import React, { useEffect, useRef } from 'react';
import { Maximize2, Pause, Play, RefreshCw, Settings, Wifi } from 'lucide-react';
import type {
  ChartTab,
  FeedMode,
  ImbalanceRatio,
  MarketSnapshotEvent,
  PriceStep,
  Timeframe,
} from '../types/market';
import { formatPrice } from '../utils/orderflowMath';

interface ToolbarProps {
  marketRef: React.MutableRefObject<MarketSnapshotEvent | null>;
  symbol: string;
  timeframe: Timeframe;
  onTimeframeChange: (tf: Timeframe) => void;
  chartMode: ChartTab;
  onChartModeChange: (mode: ChartTab) => void;
  priceStep: PriceStep;
  onPriceStepChange: (step: PriceStep) => void;
  imbalanceRatio: ImbalanceRatio;
  onImbalanceRatioChange: (ratio: ImbalanceRatio) => void;
  paused: boolean;
  onTogglePause: () => void;
  backendOnline: boolean;
  feedMode: FeedMode;
  reconnecting: boolean;
  onReconnect: () => void;
  onOpenFeed: () => void;
  onOpenSettings: () => void;
}

export const TIMEFRAMES: Timeframe[] = ['1m', '3m', '5m', '15m', '30m', '1h'];
export const STEPS: PriceStep[] = [1, 2, 5, 10, 25];
export const RATIOS: ImbalanceRatio[] = [200, 300, 400];
const MODES: Array<{ id: ChartTab; label: string }> = [
  { id: 'clusters', label: 'Clusters' },
  { id: 'footprint', label: 'Footprint' },
  { id: 'orderflow', label: 'Candles' },
  { id: 'liquidity', label: 'Liquidity' },
];

const btn =
  'h-7 px-2 rounded text-[12px] text-[#D1D4DC] hover:bg-[#1A1A1A] transition-colors cursor-pointer whitespace-nowrap';
const sep = <div className="w-px h-5 bg-[#1F1F1F] mx-1 shrink-0" />;
const select =
  'h-7 rounded bg-transparent px-1.5 text-[12px] text-[#D1D4DC] hover:bg-[#1A1A1A] focus:outline-none cursor-pointer';

const MODE_TONE: Record<FeedMode, string> = {
  LIVE: 'text-[#22AB94] border-[#22AB94]/40',
  HISTORY: 'text-[#F59E0B] border-[#F59E0B]/40',
  REPLAY: 'text-[#2962FF] border-[#2962FF]/40',
  REPLAY_PAUSED: 'text-[#2962FF] border-[#2962FF]/40',
  AUTH_REQUIRED: 'text-[#F23645] border-[#F23645]/40',
  STANDBY: 'text-[#787B86] border-[#1F1F1F]',
  OFFLINE: 'text-[#F23645] border-[#F23645]/40',
  CONNECTING: 'text-[#787B86] border-[#1F1F1F]',
};

export const Toolbar: React.FC<ToolbarProps> = (p) => {
  const ltpRef = useRef<HTMLSpanElement | null>(null);
  const chgRef = useRef<HTMLSpanElement | null>(null);

  useEffect(() => {
    const id = window.setInterval(() => {
      const s = p.marketRef.current?.stats;
      if (!ltpRef.current || !chgRef.current) return;
      if (!s || s.ltp <= 0) {
        ltpRef.current.textContent = '--';
        chgRef.current.textContent = '';
        return;
      }
      const up = s.pointChange >= 0;
      const color = up ? '#22AB94' : '#F23645';
      ltpRef.current.textContent = formatPrice(s.ltp);
      ltpRef.current.style.color = color;
      chgRef.current.textContent =
        s.prevClose > 0
          ? `${up ? '+' : ''}${s.pointChange.toFixed(2)} (${up ? '+' : ''}${s.percentChange.toFixed(2)}%)`
          : '';
      chgRef.current.style.color = color;
    }, 250);
    return () => window.clearInterval(id);
  }, [p.marketRef]);

  const status = p.backendOnline ? p.feedMode : 'OFFLINE';

  return (
    <header className="flex items-center h-11 px-2 gap-1 border-b border-[#1F1F1F] bg-[#0A0A0A] shrink-0">
      <div className="flex items-center gap-1.5 pr-2 text-[#D1D4DC] shrink-0">
        <PulseLogoSvg className="w-5 h-5 text-[#2962FF]" />
        <span className="text-[13px] font-semibold hidden xl:inline">Pulse</span>
      </div>
      {sep}
      <div className="flex items-center gap-1 flex-1 min-w-0 overflow-x-auto [scrollbar-width:none]">
      <button type="button" onClick={p.onOpenFeed} className={`${btn} font-semibold`} title="Data feed & symbol">
        {p.symbol}
      </button>
      <span className="flex items-baseline gap-1.5 px-1 font-num shrink-0">
        <span ref={ltpRef} className="text-[13px] font-semibold">--</span>
        <span ref={chgRef} className="text-[11px] hidden xl:inline" />
      </span>
      {sep}
      <div className="flex items-center shrink-0" role="group" aria-label="Timeframe">
        {TIMEFRAMES.map((tf) => (
          <button
            key={tf}
            type="button"
            onClick={() => p.onTimeframeChange(tf)}
            aria-pressed={p.timeframe === tf}
            className={`${btn} ${p.timeframe === tf ? 'text-[#2962FF] font-semibold' : ''}`}
          >
            {tf}
          </button>
        ))}
      </div>
      {sep}
      <div className="flex items-center shrink-0" role="group" aria-label="Chart type">
        {MODES.map((m) => (
          <button
            key={m.id}
            type="button"
            onClick={() => p.onChartModeChange(m.id)}
            aria-pressed={p.chartMode === m.id}
            className={`${btn} ${p.chartMode === m.id ? 'bg-[#1A1A1A] text-white' : 'text-[#B2B5BE]'}`}
          >
            {m.label}
          </button>
        ))}
      </div>
      {sep}
      <label className="flex items-center text-[11px] text-[#787B86] shrink-0" title="Price rows per cell">
        <span className="hidden 2xl:inline">Row</span>
        <select
          value={p.priceStep}
          onChange={(e) => p.onPriceStepChange(Number(e.target.value) as PriceStep)}
          className={select}
          aria-label="Price row size"
        >
          {STEPS.map((s) => (
            <option key={s} value={s} className="bg-[#1A1A1A]">{s} pt</option>
          ))}
        </select>
      </label>
      <label className="flex items-center text-[11px] text-[#787B86] shrink-0" title="Diagonal imbalance threshold">
        <span className="hidden 2xl:inline">Imb</span>
        <select
          value={p.imbalanceRatio}
          onChange={(e) => p.onImbalanceRatioChange(Number(e.target.value) as ImbalanceRatio)}
          className={select}
          aria-label="Imbalance ratio"
        >
          {RATIOS.map((r) => (
            <option key={r} value={r} className="bg-[#1A1A1A]">{r}%</option>
          ))}
        </select>
      </label>
      <button
        type="button"
        onClick={p.onTogglePause}
        className={btn}
        title={p.paused ? 'Resume updates' : 'Freeze chart updates'}
        aria-label={p.paused ? 'Resume updates' : 'Pause updates'}
      >
        {p.paused ? <Play className="w-4 h-4 text-[#F59E0B]" /> : <Pause className="w-4 h-4" />}
      </button>

      </div>

      <button
        type="button"
        onClick={p.onOpenFeed}
        className={`flex items-center gap-1.5 h-7 px-2 rounded border text-[11px] font-semibold shrink-0 cursor-pointer ${MODE_TONE[status]}`}
        title="Feed status — open data feed settings"
      >
        <Wifi className="w-3.5 h-3.5" />
        {status.replace('_', ' ')}
      </button>
      <button
        type="button"
        onClick={p.onReconnect}
        disabled={p.reconnecting}
        className={`${btn} flex items-center gap-1 disabled:opacity-50`}
        title="Re-login to Angel One SmartAPI"
      >
        <RefreshCw className={`w-4 h-4 ${p.reconnecting ? 'animate-spin' : ''}`} />
        <span className="hidden 2xl:inline">Reconnect</span>
      </button>
      <button type="button" onClick={p.onOpenSettings} className={btn} title="Chart settings" aria-label="Chart settings">
        <Settings className="w-4 h-4" />
      </button>
      <button
        type="button"
        onClick={() => void (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen())}
        className={btn}
        title="Fullscreen"
        aria-label="Toggle fullscreen"
      >
        <Maximize2 className="w-4 h-4" />
      </button>
    </header>
  );
};

export const PulseLogoSvg: React.FC<{ className?: string }> = ({ className }) => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.2"
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
    aria-hidden="true"
  >
    <path d="M2 12h3.5l2.5-7 4 14 3-9 2 2H22" />
  </svg>
);
