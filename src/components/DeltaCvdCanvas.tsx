import React, { useEffect, useRef, useState } from 'react';
import type { ChartViewportState, MarketSnapshotEvent } from '../types/market';
import { formatBarTimeIst, formatCompactNumber } from '../utils/orderflowMath';
import { drawCanvasEmptyState } from '../utils/canvasEmptyState';

interface DeltaCvdCanvasProps {
  marketRef: React.MutableRefObject<MarketSnapshotEvent | null>;
  viewportRef: React.MutableRefObject<ChartViewportState>;
  emptyMessage?: string;
}

const LEFT_PAD = 44;
const RIGHT_PAD = 58;
const TOP_PAD = 10;
const BOTTOM_PAD = 20;

export const DeltaCvdCanvas: React.FC<DeltaCvdCanvasProps> = ({
  marketRef,
  viewportRef,
  emptyMessage = 'Connecting to Angel One SmartAPI…',
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const readoutRef = useRef<HTMLDivElement | null>(null);
  const emptyMessageRef = useRef(emptyMessage);
  emptyMessageRef.current = emptyMessage;

  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let width = container.clientWidth;
    let height = container.clientHeight;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);

    const resize = () => {
      if (!container || !canvas) return;
      const rect = container.getBoundingClientRect();
      width = Math.max(80, Math.floor(rect.width));
      height = Math.max(60, Math.floor(rect.height));
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      const pixelWidth = Math.round(width * dpr);
      const pixelHeight = Math.round(height * dpr);
      if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
      if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
    };

    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(container);

    let rafId = 0;
    let lastTextTs = 0;
    let lastDrawSig = '';

    const renderFrame = (now: number) => {
      rafId = requestAnimationFrame(renderFrame);
      const market = marketRef.current;
      if (!market || market.bars.length === 0) {
        const emptySig = `empty|${width}x${height}|${dpr}|${emptyMessageRef.current}`;
        if (emptySig !== lastDrawSig) {
          lastDrawSig = emptySig;
          drawCanvasEmptyState(ctx, width, height, dpr, emptyMessageRef.current);
          if (readoutRef.current) readoutRef.current.textContent = '';
        }
        return;
      }

      const vp = viewportRef.current;
      const sig = `${market.timestamp}|${width}x${height}|${dpr}|${vp.visibleBars.toFixed(2)}|${vp.rightOffsetBars.toFixed(2)}|${vp.hoverBarIndex ?? ''}`;
      if (sig === lastDrawSig) return;
      lastDrawSig = sig;

      const bars = market.bars;
      const plotW = Math.max(40, width - LEFT_PAD - RIGHT_PAD);
      const plotH = Math.max(40, height - TOP_PAD - BOTTOM_PAD);

      // Strictly synchronized 1:1 with the Footprint chart's visible bar range and NSE timestamps
      const visibleCount = Math.max(2, vp.visibleBars);
      const endFloat = bars.length - vp.rightOffsetBars;
      const startFloat = endFloat - visibleCount;
      const startIdx = Math.max(0, Math.floor(startFloat));
      const endIdx = Math.min(bars.length - 1, Math.ceil(endFloat));

      let maxAbsDelta = 100;
      let minCvd = Infinity;
      let maxCvd = -Infinity;
      for (let i = startIdx; i <= endIdx; i++) {
        const b = bars[i];
        const ad = Math.abs(b.delta);
        if (ad > maxAbsDelta) maxAbsDelta = ad;
        if (b.cvd < minCvd) minCvd = b.cvd;
        if (b.cvd > maxCvd) maxCvd = b.cvd;
      }
      if (minCvd === maxCvd) {
        minCvd -= 1000;
        maxCvd += 1000;
      }

      const cvdPad = (maxCvd - minCvd) * 0.14;
      const cvdMin = minCvd - cvdPad;
      const cvdMax = maxCvd + cvdPad;
      const cvdSpan = Math.max(1, cvdMax - cvdMin);

      const barToX = (idx: number) => LEFT_PAD + ((idx - startFloat) / visibleCount) * plotW;
      const colW = plotW / visibleCount;
      const zeroY = TOP_PAD + plotH * 0.5;
      const cvdToY = (v: number) => TOP_PAD + (1 - (v - cvdMin) / cvdSpan) * plotH;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, width, height);

      // Zero baseline & subtle horizontal guides
      ctx.strokeStyle = 'rgba(38, 38, 38, 0.9)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(LEFT_PAD, Math.round(zeroY) + 0.5);
      ctx.lineTo(LEFT_PAD + plotW, Math.round(zeroY) + 0.5);
      ctx.stroke();

      // Left axis Delta ticks
      ctx.font = '500 9.5px "JetBrains Mono", monospace';
      ctx.fillStyle = '#787B86';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(formatCompactNumber(maxAbsDelta, true), LEFT_PAD - 6, TOP_PAD + 6);
      ctx.fillText('0', LEFT_PAD - 6, zeroY);
      ctx.fillText(formatCompactNumber(-maxAbsDelta, true), LEFT_PAD - 6, TOP_PAD + plotH - 6);

      // Right axis CVD ticks (avoid colliding with live CVD badge)
      const liveCvd = bars[bars.length - 1].cvd;
      const liveBadgeY = Math.max(TOP_PAD + 8, Math.min(TOP_PAD + plotH - 8, cvdToY(liveCvd)));
      ctx.textAlign = 'left';
      ctx.fillStyle = 'rgba(41, 98, 255, 0.72)';
      if (Math.abs(liveBadgeY - (TOP_PAD + 6)) > 18) {
        ctx.fillText(formatCompactNumber(cvdMax, true), LEFT_PAD + plotW + 6, TOP_PAD + 6);
      }
      if (Math.abs(liveBadgeY - (TOP_PAD + plotH - 6)) > 18) {
        ctx.fillText(formatCompactNumber(cvdMin, true), LEFT_PAD + plotW + 6, TOP_PAD + plotH - 6);
      }

      // Clip plot area
      ctx.save();
      ctx.beginPath();
      ctx.rect(LEFT_PAD, TOP_PAD, plotW, plotH);
      ctx.clip();

      // Bar-by-bar Delta Histogram (Emerald above 0, Rose Crimson below 0)
      const barW = Math.max(3, Math.min(20, colW * 0.42));
      for (let i = startIdx; i <= endIdx; i++) {
        const b = bars[i];
        const cx = barToX(i) + colW * 0.5;
        const barH = (Math.abs(b.delta) / maxAbsDelta) * (plotH * 0.44);
        const isHover = vp.hoverBarIndex === i;

        if (b.delta >= 0) {
          ctx.fillStyle = isHover ? '#34D399' : 'rgba(34, 171, 148, 0.80)';
          ctx.fillRect(cx - barW / 2, zeroY - barH, barW, Math.max(1.5, barH));
        } else {
          ctx.fillStyle = isHover ? '#FB7185' : 'rgba(242, 54, 69, 0.80)';
          ctx.fillRect(cx - barW / 2, zeroY, barW, Math.max(1.5, barH));
        }
      }

      // Smooth Anti-Aliased Electric Cyan (#2962FF) CVD Line + Soft Gradient Fill
      ctx.save();
      ctx.beginPath();
      let started = false;
      for (let i = startIdx; i <= endIdx; i++) {
        const cx = barToX(i) + colW * 0.5;
        const cy = cvdToY(bars[i].cvd);
        if (!started) {
          ctx.moveTo(cx, cy);
          started = true;
        } else {
          ctx.lineTo(cx, cy);
        }
      }
      ctx.strokeStyle = 'rgba(41, 98, 255, 0.22)';
      ctx.lineWidth = 4;
      ctx.stroke();
      ctx.strokeStyle = '#2962FF';
      ctx.lineWidth = 1.75;
      ctx.stroke();

      if (endIdx >= startIdx) {
        const lastX = barToX(endIdx) + colW * 0.5;
        const firstX = barToX(startIdx) + colW * 0.5;
        ctx.lineTo(lastX, TOP_PAD + plotH);
        ctx.lineTo(firstX, TOP_PAD + plotH);
        ctx.closePath();
        const grad = ctx.createLinearGradient(0, TOP_PAD, 0, TOP_PAD + plotH);
        grad.addColorStop(0, 'rgba(41, 98, 255, 0.14)');
        grad.addColorStop(1, 'rgba(41, 98, 255, 0.0)');
        ctx.fillStyle = grad;
        ctx.fill();
      }
      ctx.restore();

      // Hover vertical sync line
      if (vp.hoverBarIndex !== null && vp.hoverBarIndex >= startIdx && vp.hoverBarIndex <= endIdx) {
        const hx = Math.round(barToX(vp.hoverBarIndex) + colW * 0.5) + 0.5;
        ctx.strokeStyle = 'rgba(41, 98, 255, 0.45)';
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(hx, TOP_PAD);
        ctx.lineTo(hx, TOP_PAD + plotH);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      ctx.restore(); // end clip

      // Right axis separator line
      ctx.strokeStyle = '#1F1F1F';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(LEFT_PAD + plotW + 0.5, 0);
      ctx.lineTo(LEFT_PAD + plotW + 0.5, height - BOTTOM_PAD);
      ctx.moveTo(0, height - BOTTOM_PAD + 0.5);
      ctx.lineTo(width, height - BOTTOM_PAD + 0.5);
      ctx.stroke();

      // Synchronized NSE IST X-axis timestamps
      const labelStep = Math.max(1, Math.round(74 / Math.max(10, colW)));
      ctx.fillStyle = '#787B86';
      ctx.font = '500 9.5px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (let i = startIdx; i <= endIdx; i += labelStep) {
        const cx = barToX(i) + colW * 0.5;
        if (cx < LEFT_PAD + 14 || cx > LEFT_PAD + plotW - 14) continue;
        ctx.fillText(formatBarTimeIst(bars[i].openTime), cx, height - BOTTOM_PAD / 2);
      }

      // Live CVD pill on right axis
      ctx.fillStyle = '#2962FF';
      ctx.beginPath();
      ctx.roundRect(LEFT_PAD + plotW + 3, Math.round(liveBadgeY - 8), RIGHT_PAD - 6, 16, 3);
      ctx.fill();
      ctx.fillStyle = '#000000';
      ctx.font = '700 9.5px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.fillText(
        formatCompactNumber(liveCvd, true),
        LEFT_PAD + plotW + RIGHT_PAD / 2,
        liveBadgeY + 0.5,
      );

      // Header readout update via DOM ref
      if (now - lastTextTs > 120 && readoutRef.current) {
        lastTextTs = now;
        const activeBar =
          vp.hoverBarIndex !== null && bars[vp.hoverBarIndex]
            ? bars[vp.hoverBarIndex]
            : bars[bars.length - 1];
        const deltaColor = activeBar.delta >= 0 ? '#22AB94' : '#F23645';
        readoutRef.current.innerHTML =
          `<span class="text-[#787B86]">Bar Δ</span> <span style="color:${deltaColor}">${formatCompactNumber(activeBar.delta, true)}</span>` +
          `<span class="text-[#3A3A3A] mx-1.5">·</span>` +
          `<span class="text-[#787B86]">CVD</span> <span class="text-[#2962FF]">${formatCompactNumber(activeBar.cvd, true)}</span>`;
      }
    };

    rafId = requestAnimationFrame(renderFrame);
    return () => {
      cancelAnimationFrame(rafId);
      observer.disconnect();
    };
  }, [marketRef, viewportRef]);

  const isEstimated =
    marketRef.current?.isEstimatedDelta ||
    marketRef.current?.dataSource === 'historical';

  return (
    <section
      aria-label="Delta and CVD Analysis"
      className="flex flex-col flex-1 min-w-0 min-h-0 bg-[#000000] overflow-hidden"
    >
      <div className="flex items-center justify-between px-3 h-8 border-b border-[#1F1F1F] bg-[#0A0A0A] shrink-0">
        <div className="flex items-center gap-2.5">
          <h2 className="text-xs font-semibold text-[#F8FAFC] tracking-tight whitespace-nowrap">
            VTD+ <span className="font-normal text-[#787B86]">Delta · CVD</span>
          </h2>
          {isEstimated && (
            <span
              title="Delta/CVD estimated from Quote Rule (live conflated SnapQuote) or 1m OHLC candle body position (historical)."
              className="rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-[9.5px] font-medium text-amber-300 whitespace-nowrap"
            >
              {marketRef.current?.dataSource === 'historical' ? 'Historical • Est. Δ' : 'Quote Rule Δ'}
            </span>
          )}
          <div className="flex items-center gap-2 text-[10px] text-[#787B86] whitespace-nowrap">
            <span className="inline-flex items-center gap-1">
              <span className="w-2 h-2 rounded-[2px] bg-[#22AB94]" />
              Delta
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-2.5 h-[2px] bg-[#2962FF]" />
              CVD
            </span>
          </div>
        </div>
        <div ref={readoutRef} className="font-num text-[11px] whitespace-nowrap" />
      </div>
      <div ref={containerRef} className="relative flex-1 min-h-0">
        <canvas
          ref={canvasRef}
          data-testid="delta-cvd-canvas"
          aria-label={emptyMessage}
          className="block w-full h-full"
        />
      </div>
    </section>
  );
};

/** VTD+ summary table: session-level delta statistics beside the Delta/CVD pane. */
export const VtdStats: React.FC<{
  marketRef: React.MutableRefObject<MarketSnapshotEvent | null>;
}> = ({ marketRef }) => {
  const [rows, setRows] = useState<Array<[string, string, string]>>([]);

  useEffect(() => {
    const update = () => {
      const m = marketRef.current;
      if (!m || m.bars.length === 0) return setRows([]);
      const bars = m.bars;
      const last = bars[bars.length - 1];
      const buy = bars.reduce((a, b) => a + b.buyVolume, 0);
      const vol = bars.reduce((a, b) => a + b.volume, 0);
      const positive = bars.filter((b) => b.delta > 0).length;
      let flips = 0;
      for (let i = 1; i < bars.length; i++) {
        if (Math.sign(bars[i].cvd) !== Math.sign(bars[i - 1].cvd) && bars[i].cvd !== 0) flips++;
      }
      const tone = (v: number) => (v >= 0 ? '#22AB94' : '#F23645');
      setRows([
        ['Delta now', formatCompactNumber(last.delta, true), tone(last.delta)],
        ['Cum Δ (CVD)', formatCompactNumber(last.cvd, true), tone(last.cvd)],
        ['Buy share of volume', vol ? `${Math.round((buy / vol) * 100)}%` : '--', tone(buy * 2 - vol)],
        ['Bars with positive delta', `${Math.round((positive / bars.length) * 100)}%`, '#D1D4DC'],
        ['Zero line flips', String(flips), '#D1D4DC'],
      ]);
    };
    update();
    const id = window.setInterval(update, 1000);
    return () => window.clearInterval(id);
  }, [marketRef]);

  return (
    <section aria-label="VTD+ statistics" className="w-[230px] shrink-0 border-l border-[#1F1F1F] bg-[#0A0A0A] text-[11.5px]">
      <div className="flex items-center justify-between h-8 px-3 border-b border-[#1F1F1F] bg-[#1E2A78]/60">
        <span className="font-semibold text-[#D1D4DC]">VTD+ ({rows.length ? marketRef.current?.bars.length : 0})</span>
        <span className="text-[#787B86]">Session</span>
      </div>
      {rows.length === 0 ? (
        <p className="px-3 py-3 text-[#787B86]">Waiting for bars…</p>
      ) : (
        <dl>
          {rows.map(([label, value, color]) => (
            <div key={label} className="flex items-center justify-between h-7 px-3 border-b border-[#1F1F1F]/60">
              <dt className="text-[#B2B5BE]">{label}</dt>
              <dd className="font-num font-semibold" style={{ color }}>{value}</dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
};
