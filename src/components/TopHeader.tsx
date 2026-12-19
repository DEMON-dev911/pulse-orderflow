import React, { useEffect, useRef } from 'react';
import { ChevronDown, Pause, Play, Wifi } from 'lucide-react';
import type {
  ContractId,
  ImbalanceRatio,
  MarketSnapshotEvent,
  PriceStep,
  Timeframe,
} from '../types/market';
import { formatIstTime, formatPrice } from '../utils/orderflowMath';
import { PulseLogoSvg } from './IconRail';

interface TopHeaderProps {
  marketRef: React.MutableRefObject<MarketSnapshotEvent | null>;
  contractId: ContractId;
  onContractChange: (id: ContractId) => void;
  timeframe: Timeframe;
  onTimeframeChange: (tf: Timeframe) => void;
  priceStep: PriceStep;
  onPriceStepChange: (step: PriceStep) => void;
  imbalanceRatio: ImbalanceRatio;
  onImbalanceRatioChange: (ratio: ImbalanceRatio) => void;
  paused: boolean;
  onTogglePause: () => void;
  backendOnline: boolean;
  oauthConfigured: boolean;
  feedMode:
    | 'LIVE'
    | 'REPLAY'
    | 'REPLAY_PAUSED'
    | 'STANDBY'
    | 'OFFLINE'
    | 'CONNECTING';
  latencyMs: number;
  onConnectFyers: () => void;
  onDisconnectFyers: () => void;
  onOpenFeedModal: () => void;
}

const TIMEFRAMES: Timeframe[] = ['1m', '3m', '5m', '15m'];
const PRICE_STEPS: PriceStep[] = [1, 2, 5];
const IMBALANCE_RATIOS: ImbalanceRatio[] = [200, 300, 400];

export const TopHeader: React.FC<TopHeaderProps> = ({
  marketRef,
  contractId,
  onContractChange,
  timeframe,
  onTimeframeChange,
  priceStep,
  onPriceStepChange,
  imbalanceRatio,
  onImbalanceRatioChange,
  paused,
  onTogglePause,
  backendOnline,
  oauthConfigured,
  feedMode,
  latencyMs,
  onConnectFyers,
  onDisconnectFyers,
  onOpenFeedModal,
}) => {
  const ltpRef = useRef<HTMLSpanElement | null>(null);
  const changeRef = useRef<HTMLSpanElement | null>(null);
  const spreadRef = useRef<HTMLSpanElement | null>(null);
  const clockRef = useRef<HTMLSpanElement | null>(null);

  useEffect(() => {
    const tickHeader = () => {
      const market = marketRef.current;
      const clockTs = market ? market.timestamp : Date.now();
      if (clockRef.current) {
        clockRef.current.textContent = `${formatIstTime(clockTs, false)} IST`;
      }

      if (!market) {
        if (ltpRef.current) ltpRef.current.textContent = '--';
        if (changeRef.current) changeRef.current.textContent = '--';
        if (spreadRef.current) spreadRef.current.textContent = 'Spd --';
        return;
      }
      const s = market.stats;
      const isUp = s.pointChange >= 0;

      if (ltpRef.current) {
        ltpRef.current.textContent = formatPrice(s.ltp);
        ltpRef.current.style.color = isUp ? '#10B981' : '#F43F5E';
      }
      if (changeRef.current) {
        const sign = isUp ? '+' : '';
        changeRef.current.textContent = `${sign}${s.pointChange.toFixed(2)} (${sign}${s.percentChange.toFixed(2)}%)`;
        changeRef.current.style.color = isUp ? '#10B981' : '#F43F5E';
      }
      if (spreadRef.current) {
        spreadRef.current.textContent = `Spd ${s.spread.toFixed(2)}`;
      }
    };

    tickHeader();
    const id = window.setInterval(tickHeader, 200);
    return () => window.clearInterval(id);
  }, [marketRef]);

  return (
    <header className="h-11 px-3 bg-[#070A10] border-b border-[#161F30] flex items-center justify-between gap-3 shrink-0">
      {/* Left: Pulse Trade Wordmark + Contract Selector + Live LTP / Change / Spread Pill */}
      <div className="flex items-center gap-3 min-w-0">
        <div className="flex items-center gap-2 shrink-0 pr-3 border-r border-[#161F30]">
          <PulseLogoSvg className="w-4 h-4 text-[#00E5FF] shrink-0" />
          <span className="text-[13px] font-semibold tracking-tight text-[#F8FAFC] whitespace-nowrap">
            Pulse <span className="text-[#00E5FF]">Trade</span>
          </span>
        </div>

        {/* Contract Dropdown */}
        <div className="relative flex items-center shrink-0">
          <label htmlFor="contract-select" className="sr-only">
            Select Futures Contract
          </label>
          <select
            id="contract-select"
            value={contractId}
            onChange={(e) => onContractChange(e.target.value as ContractId)}
            className="appearance-none bg-[#0A0E16] border border-[#161F30] hover:border-[#24324B] focus:border-[#00E5FF] focus:outline-none rounded-md pl-2.5 pr-6 py-1 text-[11.5px] font-semibold text-[#F8FAFC] font-num cursor-pointer transition-colors"
          >
            <option value="NIFTY_DEC_FUT" className="bg-[#0A0E16] text-[#F8FAFC]">NIFTY FUT</option>
          </select>
          <ChevronDown className="w-3.5 h-3.5 text-[#64748B] pointer-events-none absolute right-1.5" />
        </div>

        {/* Live LTP + Change + Compact Spread Pill */}
        <div className="flex items-center gap-2.5 whitespace-nowrap shrink-0">
          <span
            ref={ltpRef}
            data-testid="header-ltp"
            className="font-num text-[15px] font-bold text-[#10B981] tracking-tight"
          >
            --
          </span>
          <span
            ref={changeRef}
            className="font-num text-[11px] font-medium text-[#10B981]"
          >
            --
          </span>
          <span
            ref={spreadRef}
            className="font-num text-[10.5px] font-medium text-[#CBD5E1] bg-[#0A0E16] border border-[#161F30] rounded px-1.5 py-0.5"
          >
            Spd --
          </span>
        </div>
      </div>

      {/* Center: Segmented Pill Controls (Timeframe · Price Step · Imbalance Ratio) */}
      <div className="flex items-center gap-2 shrink-0">
        <div
          className="flex items-center bg-[#0A0E16] border border-[#161F30] rounded-md p-0.5"
          role="group"
          aria-label="Chart Timeframe"
        >
          {TIMEFRAMES.map((tf) => (
            <button
              key={tf}
              type="button"
              onClick={() => onTimeframeChange(tf)}
              aria-pressed={timeframe === tf}
              className={`px-2 py-0.5 text-[11px] font-num font-medium rounded-[5px] transition-colors cursor-pointer whitespace-nowrap ${
                timeframe === tf
                  ? 'bg-cyan-500/15 text-[#00E5FF] border border-cyan-500/35'
                  : 'text-[#64748B] hover:text-[#CBD5E1] border border-transparent'
              }`}
            >
              {tf}
            </button>
          ))}
        </div>

        <div
          className="flex items-center bg-[#0A0E16] border border-[#161F30] rounded-md p-0.5"
          role="group"
          aria-label="Footprint Price Step"
        >
          {PRICE_STEPS.map((st) => (
            <button
              key={st}
              type="button"
              onClick={() => onPriceStepChange(st)}
              aria-pressed={priceStep === st}
              className={`px-2 py-0.5 text-[11px] font-num font-medium rounded-[5px] transition-colors cursor-pointer whitespace-nowrap ${
                priceStep === st
                  ? 'bg-cyan-500/15 text-[#00E5FF] border border-cyan-500/35'
                  : 'text-[#64748B] hover:text-[#CBD5E1] border border-transparent'
              }`}
            >
              {st}pt
            </button>
          ))}
        </div>

        <div className="relative flex items-center shrink-0">
          <label htmlFor="imbalance-select" className="sr-only">
            Imbalance Ratio
          </label>
          <select
            id="imbalance-select"
            value={imbalanceRatio}
            onChange={(e) => onImbalanceRatioChange(Number(e.target.value) as ImbalanceRatio)}
            className="appearance-none bg-[#0A0E16] border border-[#161F30] hover:border-[#24324B] focus:border-[#00E5FF] focus:outline-none rounded-md pl-2.5 pr-6 py-1 text-[11px] font-num font-medium text-[#F59E0B] cursor-pointer"
          >
            {IMBALANCE_RATIOS.map((r) => (
              <option key={r} value={r} className="bg-[#0A0E16] text-[#F8FAFC]">
                Imb {r}%
              </option>
            ))}
          </select>
          <ChevronDown className="w-3 h-3 text-[#64748B] pointer-events-none absolute right-1.5" />
        </div>
      </div>

      {/* Right: Feed Status, Broker Action, and NSE IST Clock */}
      <div className="flex items-center gap-2 shrink-0">
        <button
          type="button"
          onClick={onOpenFeedModal}
          aria-label={`Feed status ${feedMode}, open feed configuration`}
          className="flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#0A0E16] border border-[#161F30] hover:border-cyan-500/40 transition-colors cursor-pointer whitespace-nowrap"
        >
          <Wifi
            className={`w-3 h-3 ${
              feedMode === 'LIVE'
                ? 'text-emerald-400'
                : feedMode === 'REPLAY' || feedMode === 'REPLAY_PAUSED'
                  ? 'text-[#00E5FF]'
                  : 'text-[#94A3B8]'
            }`}
          />
          <span
            className={`text-[10.5px] font-num font-semibold ${
              feedMode === 'LIVE'
                ? 'text-emerald-400'
                : feedMode === 'REPLAY' || feedMode === 'REPLAY_PAUSED'
                  ? 'text-[#00E5FF]'
                  : 'text-[#CBD5E1]'
            }`}
          >
            {feedMode === 'REPLAY_PAUSED' ? 'REPLAY · PAUSED' : feedMode}
          </span>
          {feedMode === 'LIVE' && (
            <span className="font-num text-[10.5px] text-[#CBD5E1]">{latencyMs}ms</span>
          )}
        </button>

        {feedMode === 'LIVE' ? (
          <>
            <button
              type="button"
              onClick={onDisconnectFyers}
              className="h-7 rounded border border-[#263247] px-2 text-[11px] text-[#94A3B8] hover:text-[#F8FAFC] hover:border-[#52617A]"
            >
              Disconnect
            </button>
            <button
              type="button"
              onClick={onTogglePause}
              aria-pressed={paused}
              aria-label={paused ? 'Resume live market feed' : 'Pause live market feed'}
              className="flex h-7 items-center gap-1.5 rounded border border-[#263247] px-2 text-[11px] text-[#CBD5E1] hover:border-cyan-500/40 hover:text-[#00E5FF]"
            >
              {paused ? <Play className="w-3 h-3 fill-current" /> : <Pause className="w-3 h-3" />}
              <span>{paused ? 'Resume' : 'Pause'}</span>
            </button>
          </>
        ) : (
          <button
            type="button"
            onClick={onConnectFyers}
            disabled={!backendOnline || !oauthConfigured || feedMode === 'CONNECTING'}
            className="h-7 rounded bg-[#00E5FF] px-3 text-[11px] font-semibold text-[#05070B] disabled:cursor-not-allowed disabled:opacity-50"
          >
            Connect FYERS
          </button>
        )}

        <span
          ref={clockRef}
          className="font-num text-[11px] text-[#94A3B8] pl-2 border-l border-[#161F30] whitespace-nowrap"
        >
          13:45:18 IST
        </span>
      </div>
    </header>
  );
};
