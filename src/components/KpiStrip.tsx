import React, { useEffect, useRef } from 'react';
import type { MarketSnapshotEvent } from '../types/market';
import { formatCompactNumber, formatPrice } from '../utils/orderflowMath';

interface KpiStripProps {
  /** Stack cards in one column (side panel) instead of a 4-column strip */
  stacked?: boolean;
  marketRef: React.MutableRefObject<MarketSnapshotEvent | null>;
}

export const KpiStrip: React.FC<KpiStripProps> = ({ marketRef, stacked = false }) => {
  // Card 1: Net Session Delta + HiDPI Sparkline Canvas
  const deltaValRef = useRef<HTMLSpanElement | null>(null);
  const deltaPctRef = useRef<HTMLSpanElement | null>(null);
  const sparkCanvasRef = useRef<HTMLCanvasElement | null>(null);

  // Card 2: Total Volume & Buy/Sell Split
  const volValRef = useRef<HTMLSpanElement | null>(null);
  const buyPctRef = useRef<HTMLSpanElement | null>(null);
  const sellPctRef = useRef<HTMLSpanElement | null>(null);
  const buyBarRef = useRef<HTMLDivElement | null>(null);
  const sellBarRef = useRef<HTMLDivElement | null>(null);

  // Card 3: Open Interest (OI) & OI Change + Buildup Tag
  const oiValRef = useRef<HTMLSpanElement | null>(null);
  const oiChgRef = useRef<HTMLSpanElement | null>(null);
  const oiTagRef = useRef<HTMLSpanElement | null>(null);

  // Card 4: VWAP & Session POC
  const vwapValRef = useRef<HTMLSpanElement | null>(null);
  const vwapDistRef = useRef<HTMLSpanElement | null>(null);
  const pocValRef = useRef<HTMLSpanElement | null>(null);

  useEffect(() => {
    let lastTs = -1;

    const updateKpis = () => {
      const market = marketRef.current;
      if (!market) {
        lastTs = -1;
        if (deltaValRef.current) deltaValRef.current.textContent = '--';
        if (deltaPctRef.current) deltaPctRef.current.textContent = '--';
        if (volValRef.current) volValRef.current.textContent = '--';
        if (buyPctRef.current) buyPctRef.current.textContent = 'Buy --';
        if (sellPctRef.current) sellPctRef.current.textContent = 'Sell --';
        if (buyBarRef.current) buyBarRef.current.style.width = '0%';
        if (sellBarRef.current) sellBarRef.current.style.width = '0%';
        if (oiValRef.current) oiValRef.current.textContent = '--';
        if (oiChgRef.current) oiChgRef.current.textContent = '--';
        if (oiTagRef.current) oiTagRef.current.textContent = '--';
        if (vwapValRef.current) vwapValRef.current.textContent = '--';
        if (vwapDistRef.current) vwapDistRef.current.textContent = '-- pts vs LTP';
        if (pocValRef.current) pocValRef.current.textContent = 'POC --';
        if (sparkCanvasRef.current) {
          const context = sparkCanvasRef.current.getContext('2d');
          context?.clearRect(0, 0, sparkCanvasRef.current.width, sparkCanvasRef.current.height);
        }
        return;
      }
      if (market.timestamp === lastTs) return;
      lastTs = market.timestamp;
      const s = market.stats;

      // 1. Net Session Delta
      const deltaPos = s.sessionDelta >= 0;
      if (deltaValRef.current) {
        deltaValRef.current.textContent = formatCompactNumber(s.sessionDelta, true);
        deltaValRef.current.style.color = deltaPos ? '#22AB94' : '#F23645';
      }
      if (deltaPctRef.current) {
        deltaPctRef.current.textContent = `${deltaPos ? '+' : ''}${s.sessionDeltaPct.toFixed(1)}%`;
        deltaPctRef.current.style.color = deltaPos ? '#34D399' : '#FB7185';
      }
      drawSparkline(sparkCanvasRef.current, s.deltaSparkline, deltaPos ? '#22AB94' : '#F23645');

      // 2. Total Volume & Buy/Sell Split
      if (volValRef.current) {
        volValRef.current.textContent = formatCompactNumber(s.totalVolume);
      }
      if (buyPctRef.current) {
        buyPctRef.current.textContent = `Buy ${s.buyPct.toFixed(1)}%`;
      }
      if (sellPctRef.current) {
        sellPctRef.current.textContent = `Sell ${s.sellPct.toFixed(1)}%`;
      }
      if (buyBarRef.current) {
        buyBarRef.current.style.width = `${s.buyPct.toFixed(1)}%`;
      }
      if (sellBarRef.current) {
        sellBarRef.current.style.width = `${s.sellPct.toFixed(1)}%`;
      }

      // 3. Open Interest (OI) & OI Change + Buildup Tag
      if (oiValRef.current) {
        oiValRef.current.textContent = formatCompactNumber(s.openInterest);
      }
      if (oiChgRef.current) {
        const sign = s.oiChange >= 0 ? '+' : '';
        oiChgRef.current.textContent = `${formatCompactNumber(s.oiChange, true)} (${sign}${s.oiChangePct.toFixed(2)}%)`;
        oiChgRef.current.style.color = s.oiChange >= 0 ? '#2962FF' : '#9598A1';
      }
      if (oiTagRef.current) {
        oiTagRef.current.textContent = s.oiBuildup;
        const isBullishRegime =
          s.oiBuildup === 'Long Buildup' || s.oiBuildup === 'Short Covering';
        oiTagRef.current.style.color = isBullishRegime ? '#22AB94' : '#F23645';
        oiTagRef.current.style.borderColor = isBullishRegime
          ? 'rgba(34, 171, 148, 0.35)'
          : 'rgba(242, 54, 69, 0.35)';
        oiTagRef.current.style.backgroundColor = isBullishRegime
          ? 'rgba(34, 171, 148, 0.10)'
          : 'rgba(242, 54, 69, 0.10)';
      }

      // 4. VWAP & Session POC
      if (vwapValRef.current) {
        vwapValRef.current.textContent = formatPrice(s.vwap);
      }
      if (vwapDistRef.current) {
        const distUp = s.vwapDistance >= 0;
        vwapDistRef.current.textContent = `${distUp ? '+' : ''}${s.vwapDistance.toFixed(2)} pts vs LTP`;
        vwapDistRef.current.style.color = distUp ? '#22AB94' : '#F23645';
      }
      if (pocValRef.current) {
        pocValRef.current.textContent = `POC ${formatPrice(s.sessionPoc)}`;
      }
    };

    updateKpis();
    const id = window.setInterval(updateKpis, 200);
    return () => window.clearInterval(id);
  }, [marketRef]);

  return (
    <section
      aria-label="Session Order Flow KPIs"
      className={stacked ? 'grid grid-cols-1 gap-2 auto-rows-[62px]' : 'grid grid-cols-4 gap-2 shrink-0 h-[62px]'}
    >
      {/* Card 1: Net Session Delta */}
      <div className="bg-[#0A0A0A] border border-[#1F1F1F] rounded-lg px-3 py-2 flex items-center justify-between gap-2 min-w-0">
        <div className="min-w-0 flex flex-col justify-between h-full">
          <div className="text-[11px] font-medium text-[#787B86] truncate leading-none">
            Net Session Delta
          </div>
          <div className="flex items-baseline gap-2">
            <span
              ref={deltaValRef}
              data-testid="kpi-net-delta"
              className="font-num text-[19px] font-bold text-[#22AB94] leading-none tracking-tight"
            >
              --
            </span>
            <span ref={deltaPctRef} className="font-num text-[11px] font-medium text-[#34D399] leading-none">
              --
            </span>
          </div>
        </div>
        <canvas
          ref={sparkCanvasRef}
          aria-hidden="true"
          className="w-[88px] h-[32px] shrink-0"
        />
      </div>

      {/* Card 2: Total Volume & Buy/Sell Split */}
      <div className="bg-[#0A0A0A] border border-[#1F1F1F] rounded-lg px-3 py-2 flex flex-col justify-between min-w-0">
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-[11px] font-medium text-[#787B86] truncate leading-none">
            Total Volume
          </span>
          <span
            ref={volValRef}
            data-testid="kpi-total-volume"
            className="font-num text-[18px] font-bold text-[#F8FAFC] leading-none tracking-tight"
          >
            --
          </span>
        </div>
        <div>
          <div className="h-[5px] w-full rounded-full bg-[#1F1F1F] overflow-hidden flex">
            <div ref={buyBarRef} className="h-full bg-[#22AB94]" style={{ width: '0%' }} />
            <div ref={sellBarRef} className="h-full bg-[#F23645]" style={{ width: '0%' }} />
          </div>
          <div className="flex items-center justify-between mt-1 font-num text-[10px] leading-none">
            <span ref={buyPctRef} className="text-[#22AB94] font-medium">
              Buy --
            </span>
            <span ref={sellPctRef} className="text-[#F23645] font-medium">
              Sell --
            </span>
          </div>
        </div>
      </div>

      {/* Card 3: Open Interest (OI) & OI Change */}
      <div className="bg-[#0A0A0A] border border-[#1F1F1F] rounded-lg px-3 py-2 flex flex-col justify-between min-w-0">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-medium text-[#787B86] truncate leading-none">
            Open Interest (OI)
          </span>
          <span
            ref={oiTagRef}
            data-testid="kpi-oi-buildup"
            className="text-[10px] font-medium px-1.5 py-0.5 rounded border whitespace-nowrap shrink-0 leading-none"
          >
            --
          </span>
        </div>
        <div className="flex items-baseline justify-between gap-2">
          <span
            ref={oiValRef}
            className="font-num text-[19px] font-bold text-[#F8FAFC] leading-none tracking-tight"
          >
            --
          </span>
          <span ref={oiChgRef} className="font-num text-[10.5px] text-[#2962FF] truncate leading-none">
            --
          </span>
        </div>
      </div>

      {/* Card 4: VWAP & Session POC */}
      <div className="bg-[#0A0A0A] border border-[#1F1F1F] rounded-lg px-3 py-2 flex flex-col justify-between min-w-0">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-medium text-[#787B86] truncate leading-none">
            VWAP &amp; Session POC
          </span>
          <span
            ref={pocValRef}
            className="font-num text-[10.5px] font-semibold text-[#F59E0B] whitespace-nowrap shrink-0 leading-none"
          >
            POC --
          </span>
        </div>
        <div className="flex items-baseline justify-between gap-2">
          <span
            ref={vwapValRef}
            className="font-num text-[19px] font-bold text-[#F59E0B] leading-none tracking-tight"
          >
            --
          </span>
          <span ref={vwapDistRef} className="font-num text-[10.5px] text-[#22AB94] truncate leading-none">
            -- pts vs LTP
          </span>
        </div>
      </div>
    </section>
  );
};

function drawSparkline(canvas: HTMLCanvasElement | null, values: number[], color: string) {
  if (!canvas || values.length < 2) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const cssW = 88;
  const cssH = 32;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
  }

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssW, cssH);

  let min = Infinity;
  let max = -Infinity;
  for (const v of values) {
    if (v < min) min = v;
    if (v > max) max = v;
  }
  const span = Math.max(1, max - min);
  const padY = 4;

  ctx.beginPath();
  values.forEach((v, idx) => {
    const x = (idx / (values.length - 1)) * cssW;
    const y = padY + (1 - (v - min) / span) * (cssH - padY * 2);
    if (idx === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });

  ctx.strokeStyle = color;
  ctx.lineWidth = 1.5;
  ctx.stroke();

  ctx.lineTo(cssW, cssH);
  ctx.lineTo(0, cssH);
  ctx.closePath();
  const grad = ctx.createLinearGradient(0, 0, 0, cssH);
  grad.addColorStop(
    0,
    color === '#22AB94' ? 'rgba(34, 171, 148, 0.20)' : 'rgba(242, 54, 69, 0.20)',
  );
  grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = grad;
  ctx.fill();
}
