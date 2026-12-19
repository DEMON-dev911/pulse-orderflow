import React, { useEffect, useRef } from 'react';
import type { MarketSnapshotEvent, PriceStep } from '../types/market';
import { computeSessionVolumeProfile, formatPrice } from '../utils/orderflowMath';
import { drawCanvasEmptyState } from '../utils/canvasEmptyState';

interface VolumeProfileCanvasProps {
  marketRef: React.MutableRefObject<MarketSnapshotEvent | null>;
  priceStep: PriceStep;
  emptyMessage?: string;
}

const LEFT_PAD = 10;
const RIGHT_AXIS_W = 102; // Clean space for VAH / POC / VAL right-axis badges without overlapping histogram
const TOP_PAD = 12;
const BOTTOM_PAD = 12;

export const VolumeProfileCanvas: React.FC<VolumeProfileCanvasProps> = ({
  marketRef,
  priceStep,
  emptyMessage = 'Waiting for Rust Backend on :8080...',
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const summaryRef = useRef<HTMLDivElement | null>(null);
  const stepRef = useRef<PriceStep>(priceStep);
  const emptyMessageRef = useRef(emptyMessage);
  emptyMessageRef.current = emptyMessage;

  useEffect(() => {
    stepRef.current = priceStep;
  }, [priceStep]);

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
    let lastComputeTs = 0;
    let lastDrawSig = '';
    let cachedProfile = computeSessionVolumeProfile(new Map(), stepRef.current);

    const renderFrame = (now: number) => {
      rafId = requestAnimationFrame(renderFrame);
      const market = marketRef.current;
      if (!market || market.bars.length === 0) {
        const emptySig = `empty|${width}x${height}|${dpr}|${emptyMessageRef.current}`;
        if (emptySig !== lastDrawSig) {
          lastDrawSig = emptySig;
          drawCanvasEmptyState(ctx, width, height, dpr, emptyMessageRef.current);
          if (summaryRef.current) summaryRef.current.textContent = '';
        }
        return;
      }

      const sig = `${market.timestamp}|${width}x${height}|${dpr}|${stepRef.current}`;
      if (sig === lastDrawSig) return;
      lastDrawSig = sig;

      if (now - lastComputeTs > 200 || cachedProfile.buckets.length === 0) {
        lastComputeTs = now;
        cachedProfile = computeSessionVolumeProfile(
          market.sessionRawProfile,
          stepRef.current,
          0.7,
        );
        if (summaryRef.current && cachedProfile.poc > 0) {
          summaryRef.current.innerHTML =
            `<span class="text-[#64748B]">VAH</span> <span class="text-[#00E5FF]">${cachedProfile.vah.toFixed(0)}</span>` +
            `<span class="text-[#334155] mx-1">·</span>` +
            `<span class="text-[#64748B]">POC</span> <span class="text-[#F59E0B] font-semibold">${formatPrice(cachedProfile.poc)}</span>` +
            `<span class="text-[#334155] mx-1">·</span>` +
            `<span class="text-[#64748B]">VAL</span> <span class="text-[#00E5FF]">${cachedProfile.val.toFixed(0)}</span>`;
        }
      }

      const buckets = cachedProfile.buckets;
      if (buckets.length === 0) {
        drawCanvasEmptyState(
          ctx,
          width,
          height,
          dpr,
          emptyMessageRef.current || 'Waiting for volume profile data…',
        );
        if (summaryRef.current) summaryRef.current.textContent = '';
        return;
      }

      const plotW = Math.max(40, width - LEFT_PAD - RIGHT_AXIS_W);
      const plotH = Math.max(40, height - TOP_PAD - BOTTOM_PAD);

      const minPrice = buckets[0].price - stepRef.current;
      const maxPrice = buckets[buckets.length - 1].price + stepRef.current * 2;
      const priceSpan = Math.max(1, maxPrice - minPrice);
      const priceToY = (p: number) => TOP_PAD + (1 - (p - minPrice) / priceSpan) * plotH;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      ctx.fillStyle = '#070A10';
      ctx.fillRect(0, 0, width, height);

      // Value Area subtle shaded region between VAL and VAH
      const vahY = priceToY(cachedProfile.vah + stepRef.current);
      const valY = priceToY(cachedProfile.val);
      ctx.fillStyle = 'rgba(0, 229, 255, 0.04)';
      ctx.fillRect(LEFT_PAD, vahY, plotW, Math.max(4, valY - vahY));

      // Vertical depth gridlines
      ctx.strokeStyle = 'rgba(22, 31, 48, 0.65)';
      ctx.lineWidth = 1;
      for (let g = 1; g <= 3; g++) {
        const gx = Math.round(LEFT_PAD + (plotW * g) / 4) + 0.5;
        ctx.beginPath();
        ctx.moveTo(gx, TOP_PAD);
        ctx.lineTo(gx, TOP_PAD + plotH);
        ctx.stroke();
      }

      // Clean Institutional Volume Profile Bars (No rainbow colors):
      // Outside VA: muted slate rgba(100, 116, 139, 0.35)
      // Inside VA:  translucent cyan rgba(0, 229, 255, 0.28)
      // Session POC: bright Amber #F59E0B
      const rowH = Math.max(2, (stepRef.current / priceSpan) * plotH - 1.5);
      const maxBarW = plotW * 0.94;

      for (const b of buckets) {
        const y = priceToY(b.price + stepRef.current);
        const totalW = Math.max(2, (b.totalVol / cachedProfile.maxVol) * maxBarW);

        if (b.isPoc) {
          ctx.fillStyle = '#F59E0B';
        } else if (b.inValueArea) {
          ctx.fillStyle = 'rgba(0, 229, 255, 0.28)';
        } else {
          ctx.fillStyle = 'rgba(100, 116, 139, 0.35)';
        }
        ctx.fillRect(LEFT_PAD, y, totalW, Math.max(2, rowH));
      }

      // Crisp Dotted Horizontal Reference Lines for VAH, POC, VAL (no labels over histogram!)
      const pocY = priceToY(cachedProfile.poc + stepRef.current * 0.5);

      ctx.save();
      ctx.setLineDash([3, 3]);
      ctx.lineWidth = 1;

      ctx.strokeStyle = 'rgba(0, 229, 255, 0.65)';
      ctx.beginPath();
      ctx.moveTo(LEFT_PAD, Math.round(vahY) + 0.5);
      ctx.lineTo(LEFT_PAD + plotW, Math.round(vahY) + 0.5);
      ctx.moveTo(LEFT_PAD, Math.round(valY) + 0.5);
      ctx.lineTo(LEFT_PAD + plotW, Math.round(valY) + 0.5);
      ctx.stroke();

      ctx.strokeStyle = '#F59E0B';
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.moveTo(LEFT_PAD, Math.round(pocY) + 0.5);
      ctx.lineTo(LEFT_PAD + plotW, Math.round(pocY) + 0.5);
      ctx.stroke();
      ctx.restore();

      // Right Price Axis Divider
      ctx.strokeStyle = '#161F30';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(LEFT_PAD + plotW + 0.5, 0);
      ctx.lineTo(LEFT_PAD + plotW + 0.5, height);
      ctx.stroke();

      // Compute non-overlapping Y slots for VAH, POC, VAL badges on the RIGHT price axis
      const badgeH = 16;
      const minGap = 18;
      let clampedPocY = Math.max(TOP_PAD + 9, Math.min(TOP_PAD + plotH - 9, pocY));
      let clampedVahY = Math.max(TOP_PAD + 9, Math.min(TOP_PAD + plotH - 9, vahY));
      let clampedValY = Math.max(TOP_PAD + 9, Math.min(TOP_PAD + plotH - 9, valY));

      if (clampedPocY - clampedVahY < minGap) {
        clampedVahY = Math.max(TOP_PAD + 9, clampedPocY - minGap);
      }
      if (clampedValY - clampedPocY < minGap) {
        clampedValY = Math.min(TOP_PAD + plotH - 9, clampedPocY + minGap);
      }
      // If POC was squeezed against edges, recenter slightly
      if (clampedValY - clampedPocY < minGap) {
        clampedPocY = Math.max(TOP_PAD + 9 + minGap, clampedValY - minGap);
        clampedVahY = Math.max(TOP_PAD + 9, clampedPocY - minGap);
      }

      // Subtle background scale ticks where badges don't occupy
      ctx.font = '500 9.5px "JetBrains Mono", monospace';
      ctx.fillStyle = '#64748B';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      const ticks = [maxPrice - stepRef.current, minPrice + stepRef.current];
      for (const tp of ticks) {
        const py = priceToY(tp);
        if (
          Math.abs(py - clampedVahY) < 16 ||
          Math.abs(py - clampedPocY) < 16 ||
          Math.abs(py - clampedValY) < 16
        ) {
          continue;
        }
        ctx.fillText(formatPrice(tp), LEFT_PAD + plotW + 8, py);
      }

      // Right-Axis Badges for VAH, POC, VAL (never overlapping histogram bars)
      const badgeX = LEFT_PAD + plotW + 4;
      const badgeW = RIGHT_AXIS_W - 8;

      drawProfileBadge(ctx, badgeX, clampedVahY, badgeW, badgeH, `VAH ${cachedProfile.vah.toFixed(0)}`, 'rgba(0, 229, 255, 0.14)', 'rgba(0, 229, 255, 0.45)', '#00E5FF');
      drawProfileBadge(ctx, badgeX, clampedPocY, badgeW, badgeH, `POC ${cachedProfile.poc.toFixed(0)}`, '#F59E0B', '#F59E0B', '#05070B', true);
      drawProfileBadge(ctx, badgeX, clampedValY, badgeW, badgeH, `VAL ${cachedProfile.val.toFixed(0)}`, 'rgba(0, 229, 255, 0.14)', 'rgba(0, 229, 255, 0.45)', '#00E5FF');
    };

    rafId = requestAnimationFrame(renderFrame);
    return () => {
      cancelAnimationFrame(rafId);
      observer.disconnect();
    };
  }, [marketRef]);

  return (
    <section
      aria-label="Session Volume Profile"
      className="flex flex-col w-[44%] min-w-[300px] min-h-0 bg-[#0A0E16] border border-[#161F30] rounded-lg overflow-hidden"
    >
      <div className="flex items-center justify-between px-3 h-8 border-b border-[#161F30] bg-[#080C14] shrink-0">
        <h2 className="text-xs font-semibold text-[#F8FAFC] tracking-tight whitespace-nowrap">
          Session Volume Profile
        </h2>
        <div ref={summaryRef} className="font-num text-[10.5px] whitespace-nowrap truncate" />
      </div>
      <div ref={containerRef} className="relative flex-1 min-h-0">
        <canvas
          ref={canvasRef}
          data-testid="volume-profile-canvas"
          aria-label={emptyMessage}
          className="block w-full h-full"
        />
      </div>
    </section>
  );
};

function drawProfileBadge(
  ctx: CanvasRenderingContext2D,
  x: number,
  centerY: number,
  w: number,
  h: number,
  text: string,
  bg: string,
  border: string,
  fg: string,
  bold = false,
) {
  const y = Math.round(centerY - h / 2);
  ctx.fillStyle = bg;
  ctx.strokeStyle = border;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, 3);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = fg;
  ctx.font = `${bold ? '700' : '600'} 9.5px "JetBrains Mono", monospace`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x + w / 2, centerY + 0.5);
}
