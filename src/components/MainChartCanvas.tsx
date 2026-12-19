import React, { useEffect, useRef, useState } from 'react';
import {
  Crosshair,
  GitCommitHorizontal,
  Minus,
  RotateCcw,
  Ruler,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import type {
  ChartDrawing,
  ChartTab,
  ChartViewportState,
  DrawingTool,
  FootprintBar,
  MarketSnapshotEvent,
  PriceStep,
} from '../types/market';
import {
  formatBarTimeIst,
  formatCompactNumber,
  formatPrice,
} from '../utils/orderflowMath';
import { drawCanvasEmptyState } from '../utils/canvasEmptyState';

interface MainChartCanvasProps {
  marketRef: React.MutableRefObject<MarketSnapshotEvent | null>;
  viewportRef: React.MutableRefObject<ChartViewportState>;
  activeTab: ChartTab;
  onTabChange: (tab: ChartTab) => void;
  priceStep: PriceStep;
  imbalanceRatio: number;
  emptyMessage?: string;
}

const RIGHT_AXIS_W = 74;
const BOTTOM_AXIS_H = 22;
const FOOTER_ROW_H = 18;
const FOOTER_TOTAL_H = FOOTER_ROW_H * 2; // Row 1: Bar Δ, Row 2: Vol
const TOP_PAD = 12;
const LEFT_PAD = 10;

export const MainChartCanvas: React.FC<MainChartCanvasProps> = ({
  marketRef,
  viewportRef,
  activeTab,
  onTabChange,
  priceStep,
  imbalanceRatio,
  emptyMessage = 'Waiting for Rust Backend on :8080...',
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const ohlcReadoutRef = useRef<HTMLDivElement | null>(null);
  const emptyMessageRef = useRef(emptyMessage);
  emptyMessageRef.current = emptyMessage;

  const [activeTool, setActiveTool] = useState<DrawingTool>('crosshair');
  const [drawingCount, setDrawingCount] = useState(0);

  const activeTabRef = useRef<ChartTab>(activeTab);
  const activeToolRef = useRef<DrawingTool>(activeTool);
  const priceStepRef = useRef<PriceStep>(priceStep);
  const drawingsRef = useRef<ChartDrawing[]>([]);
  const draftDrawingRef = useRef<ChartDrawing | null>(null);

  useEffect(() => {
    activeTabRef.current = activeTab;
    if (activeTab === 'footprint') {
      viewportRef.current.visibleBars = Math.min(viewportRef.current.visibleBars, 9);
    } else if (viewportRef.current.visibleBars < 22) {
      viewportRef.current.visibleBars = 28;
    }
  }, [activeTab, viewportRef]);

  useEffect(() => {
    activeToolRef.current = activeTool;
  }, [activeTool]);

  useEffect(() => {
    priceStepRef.current = priceStep;
  }, [priceStep]);

  const handleClearDrawings = () => {
    drawingsRef.current = [];
    draftDrawingRef.current = null;
    setDrawingCount(0);
  };

  const handleResetView = () => {
    viewportRef.current.rightOffsetBars = 0;
    viewportRef.current.priceZoom = 1;
    viewportRef.current.pricePanOffset = 0;
    viewportRef.current.visibleBars = activeTabRef.current === 'footprint' ? 8 : 28;
  };

  const interactionRef = useRef<{
    isDragging: boolean;
    startX: number;
    startY: number;
    startRightOffset: number;
    startPricePan: number;
    lastMinPrice: number;
    lastMaxPrice: number;
    lastStartIndex: number;
    lastVisibleCount: number;
    lastPlotWidth: number;
    lastPlotHeight: number;
  }>({
    isDragging: false,
    startX: 0,
    startY: 0,
    startRightOffset: 0,
    startPricePan: 0,
    lastMinPrice: 24480,
    lastMaxPrice: 24530,
    lastStartIndex: 0,
    lastVisibleCount: 8,
    lastPlotWidth: 800,
    lastPlotHeight: 400,
  });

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
      width = Math.max(100, Math.floor(rect.width));
      height = Math.max(100, Math.floor(rect.height));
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

    const xToBarIndex = (x: number): number => {
      const st = interactionRef.current;
      const rel = (x - LEFT_PAD) / Math.max(1, st.lastPlotWidth);
      return st.lastStartIndex + rel * st.lastVisibleCount;
    };

    const yToPrice = (y: number): number => {
      const st = interactionRef.current;
      const frac = 1 - (y - TOP_PAD) / Math.max(1, st.lastPlotHeight);
      return st.lastMinPrice + frac * (st.lastMaxPrice - st.lastMinPrice);
    };

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const vp = viewportRef.current;
      const delta = e.deltaY > 0 ? 1.12 : 0.89;
      const minB = activeTabRef.current === 'footprint' ? 5 : 10;
      const maxB = activeTabRef.current === 'footprint' ? 20 : 48;
      vp.visibleBars = Math.max(minB, Math.min(maxB, vp.visibleBars * delta));
    };

    const onMouseDown = (e: MouseEvent) => {
      const rect = canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const tool = activeToolRef.current;

      if (tool === 'crosshair') {
        interactionRef.current.isDragging = true;
        interactionRef.current.startX = x;
        interactionRef.current.startY = y;
        interactionRef.current.startRightOffset = viewportRef.current.rightOffsetBars;
        interactionRef.current.startPricePan = viewportRef.current.pricePanOffset;
        return;
      }

      const barIdx = xToBarIndex(x);
      const price = yToPrice(y);

      if (tool === 'horizontal') {
        drawingsRef.current.push({
          id: `drw-${Date.now()}-h`,
          type: 'horizontal',
          barIndex1: barIdx,
          price1: price,
          barIndex2: barIdx,
          price2: price,
        });
        setDrawingCount(drawingsRef.current.length);
        setActiveTool('crosshair');
        return;
      }

      interactionRef.current.isDragging = true;
      draftDrawingRef.current = {
        id: `drw-${Date.now()}-d`,
        type: tool,
        barIndex1: barIdx,
        price1: price,
        barIndex2: barIdx,
        price2: price,
      };
    };

    const onMouseMove = (e: MouseEvent) => {
      const rect = canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const vp = viewportRef.current;
      const st = interactionRef.current;

      vp.hoverX = x;
      vp.hoverY = y;

      const market = marketRef.current;
      if (market && market.bars.length > 0 && x >= LEFT_PAD && x <= LEFT_PAD + st.lastPlotWidth) {
        const rawIdx = Math.floor(xToBarIndex(x));
        vp.hoverBarIndex = Math.max(0, Math.min(market.bars.length - 1, rawIdx));
        vp.hoverPrice = yToPrice(y);
      } else {
        vp.hoverBarIndex = null;
        vp.hoverPrice = null;
      }

      if (!st.isDragging) return;

      if (activeToolRef.current === 'crosshair') {
        const dx = x - st.startX;
        const dy = y - st.startY;
        const barsPerPx = st.lastVisibleCount / Math.max(1, st.lastPlotWidth);
        const maxOffset = Math.max(0, (market?.bars.length ?? 36) - 4);
        vp.rightOffsetBars = Math.max(
          0,
          Math.min(maxOffset, st.startRightOffset + dx * barsPerPx),
        );

        const priceRange = st.lastMaxPrice - st.lastMinPrice;
        const pricePerPx = priceRange / Math.max(1, st.lastPlotHeight);
        vp.pricePanOffset = st.startPricePan + dy * pricePerPx;
      } else if (draftDrawingRef.current) {
        draftDrawingRef.current.barIndex2 = xToBarIndex(x);
        draftDrawingRef.current.price2 = yToPrice(y);
      }
    };

    const onMouseUp = () => {
      if (interactionRef.current.isDragging && draftDrawingRef.current) {
        const d = draftDrawingRef.current;
        if (Math.abs(d.barIndex2 - d.barIndex1) > 0.1 || Math.abs(d.price2 - d.price1) > 0.5) {
          drawingsRef.current.push(d);
          setDrawingCount(drawingsRef.current.length);
        }
        draftDrawingRef.current = null;
        setActiveTool('crosshair');
      }
      interactionRef.current.isDragging = false;
    };

    const onMouseLeave = () => {
      interactionRef.current.isDragging = false;
      viewportRef.current.hoverX = null;
      viewportRef.current.hoverY = null;
      viewportRef.current.hoverBarIndex = null;
      viewportRef.current.hoverPrice = null;
    };

    const onDblClick = () => {
      handleResetView();
    };

    canvas.addEventListener('wheel', onWheel, { passive: false });
    canvas.addEventListener('mousedown', onMouseDown);
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
    canvas.addEventListener('mouseleave', onMouseLeave);
    canvas.addEventListener('dblclick', onDblClick);

    let rafId = 0;
    let lastOhlcUpdate = 0;
    let lastDrawSig = '';

    const renderFrame = (now: number) => {
      rafId = requestAnimationFrame(renderFrame);
      const market = marketRef.current;
      if (!market || market.bars.length === 0) {
        const emptySig = `empty|${width}x${height}|${dpr}|${emptyMessageRef.current}`;
        if (emptySig !== lastDrawSig) {
          lastDrawSig = emptySig;
          drawCanvasEmptyState(ctx, width, height, dpr, emptyMessageRef.current);
          if (ohlcReadoutRef.current) ohlcReadoutRef.current.textContent = '';
        }
        return;
      }

      const vp = viewportRef.current;
      const mode = activeTabRef.current;
      const step = priceStepRef.current;
      const draft = draftDrawingRef.current;
      const sig = `${market.timestamp}|${width}x${height}|${dpr}|${mode}|${step}|${vp.visibleBars.toFixed(2)}|${vp.rightOffsetBars.toFixed(2)}|${vp.pricePanOffset.toFixed(2)}|${vp.hoverX ?? ''}|${vp.hoverY ?? ''}|${drawingsRef.current.length}|${draft ? `${draft.barIndex2.toFixed(2)}:${draft.price2.toFixed(1)}` : ''}`;
      if (sig === lastDrawSig) return;
      lastDrawSig = sig;

      const bars = market.bars;
      const showFooter = mode === 'footprint';
      const plotW = Math.max(80, width - LEFT_PAD - RIGHT_AXIS_W);
      const plotH = Math.max(
        80,
        height - TOP_PAD - BOTTOM_AXIS_H - (showFooter ? FOOTER_TOTAL_H : 0),
      );

      const visibleCount = Math.max(5, Math.min(bars.length, vp.visibleBars));
      const endFloat = bars.length - vp.rightOffsetBars;
      const startFloat = endFloat - visibleCount;
      const startIdx = Math.max(0, Math.floor(startFloat));
      const endIdx = Math.min(bars.length - 1, Math.ceil(endFloat));

      let rawMin = Infinity;
      let rawMax = -Infinity;
      for (let i = startIdx; i <= endIdx; i++) {
        const b = bars[i];
        if (b.low < rawMin) rawMin = b.low;
        if (b.high > rawMax) rawMax = b.high;
        if (b.vwap < rawMin) rawMin = b.vwap;
        if (b.vwap > rawMax) rawMax = b.vwap;
      }
      if (!Number.isFinite(rawMin) || !Number.isFinite(rawMax)) {
        rawMin = market.stats.ltp - 18;
        rawMax = market.stats.ltp + 18;
      }
      const baseSpan = Math.max(step * 7, rawMax - rawMin);
      const pad = baseSpan * 0.13;
      const minPrice = rawMin - pad + vp.pricePanOffset;
      const maxPrice = rawMax + pad + vp.pricePanOffset;
      const priceSpan = Math.max(1, maxPrice - minPrice);

      interactionRef.current.lastMinPrice = minPrice;
      interactionRef.current.lastMaxPrice = maxPrice;
      interactionRef.current.lastStartIndex = startFloat;
      interactionRef.current.lastVisibleCount = visibleCount;
      interactionRef.current.lastPlotWidth = plotW;
      interactionRef.current.lastPlotHeight = plotH;

      const barToX = (idx: number) => LEFT_PAD + ((idx - startFloat) / visibleCount) * plotW;
      const priceToY = (p: number) => TOP_PAD + (1 - (p - minPrice) / priceSpan) * plotH;
      const colW = plotW / visibleCount;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      // Deep obsidian canvas background
      ctx.fillStyle = '#070A10';
      ctx.fillRect(0, 0, width, height);

      // Horizontal price gridlines
      const niceGridStep = choosePriceGridStep(priceSpan, plotH);
      const firstGridPrice = Math.ceil(minPrice / niceGridStep) * niceGridStep;

      ctx.strokeStyle = 'rgba(22, 31, 48, 0.72)';
      ctx.lineWidth = 1;
      ctx.font = '500 10px "JetBrains Mono", monospace';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';

      for (let gp = firstGridPrice; gp <= maxPrice; gp += niceGridStep) {
        const y = Math.round(priceToY(gp)) + 0.5;
        if (y < TOP_PAD || y > TOP_PAD + plotH) continue;
        ctx.beginPath();
        ctx.moveTo(LEFT_PAD, y);
        ctx.lineTo(LEFT_PAD + plotW, y);
        ctx.stroke();

        ctx.fillStyle = '#64748B';
        ctx.fillText(formatPrice(gp), LEFT_PAD + plotW + 8, y);
      }

      // Vertical time gridlines + NSE IST labels
      const timeLabelEvery = Math.max(1, Math.round(86 / Math.max(12, colW)));
      for (let i = startIdx; i <= endIdx; i++) {
        if (i % timeLabelEvery !== 0) continue;
        const cx = Math.round(barToX(i) + colW * 0.5) + 0.5;
        if (cx < LEFT_PAD || cx > LEFT_PAD + plotW) continue;
        ctx.strokeStyle = 'rgba(22, 31, 48, 0.5)';
        ctx.beginPath();
        ctx.moveTo(cx, TOP_PAD);
        ctx.lineTo(cx, TOP_PAD + plotH);
        ctx.stroke();

        ctx.fillStyle = '#64748B';
        ctx.textAlign = 'center';
        ctx.fillText(formatBarTimeIst(bars[i].openTime), cx, height - BOTTOM_AXIS_H / 2);
      }

      // Clip inside main plot area
      ctx.save();
      ctx.beginPath();
      ctx.rect(LEFT_PAD, TOP_PAD, plotW, plotH);
      ctx.clip();

      // 1. Liquidity Mode Heatmap Background
      if (mode === 'liquidity') {
        let maxRest = 1;
        market.restingLiquidity.forEach((v) => {
          if (v.bidQty > maxRest) maxRest = v.bidQty;
          if (v.askQty > maxRest) maxRest = v.askQty;
        });

        const bandStep = Math.max(1, step);
        const lowP = Math.floor(minPrice);
        const highP = Math.ceil(maxPrice);
        const bandH = Math.max(2, (bandStep / priceSpan) * plotH);

        for (let p = lowP; p <= highP; p += bandStep) {
          const rl = market.restingLiquidity.get(p);
          if (!rl) continue;
          const yTop = priceToY(p + bandStep);
          const askIntensity = rl.askQty / maxRest;
          const bidIntensity = rl.bidQty / maxRest;

          if (askIntensity > 0.14) {
            ctx.fillStyle = `rgba(244, 63, 94, ${(askIntensity * 0.28).toFixed(3)})`;
            ctx.fillRect(LEFT_PAD, yTop, plotW, Math.max(1.5, bandH));
          }
          if (bidIntensity > 0.14) {
            ctx.fillStyle = `rgba(16, 185, 129, ${(bidIntensity * 0.28).toFixed(3)})`;
            ctx.fillRect(LEFT_PAD, yTop, plotW, Math.max(1.5, bandH));
          }
        }

        const histMaxW = Math.min(118, plotW * 0.17);
        for (let p = lowP; p <= highP; p += bandStep) {
          const rl = market.restingLiquidity.get(p);
          if (!rl) continue;
          const yTop = priceToY(p + bandStep);
          if (rl.askQty > rl.bidQty) {
            const bw = (rl.askQty / maxRest) * histMaxW;
            ctx.fillStyle = 'rgba(244, 63, 94, 0.45)';
            ctx.fillRect(LEFT_PAD + plotW - bw, yTop, bw, Math.max(2, bandH - 1));
          } else if (rl.bidQty > 0) {
            const bw = (rl.bidQty / maxRest) * histMaxW;
            ctx.fillStyle = 'rgba(16, 185, 129, 0.45)';
            ctx.fillRect(LEFT_PAD + plotW - bw, yTop, bw, Math.max(2, bandH - 1));
          }
        }
      }

      // 2. Ultra-subtle Institutional Absorption Zones with Right-Anchored Pill Tags
      for (const zone of market.liquidityZones) {
        const x1 = Math.max(LEFT_PAD, barToX(zone.startBarIndex));
        const x2 = LEFT_PAD + plotW;
        if (x2 <= x1) continue;
        const y1 = priceToY(zone.priceHigh);
        const y2 = priceToY(zone.priceLow);
        const zh = Math.max(6, y2 - y1);
        if (y2 < TOP_PAD || y1 > TOP_PAD + plotH) continue;

        const isAskZone = zone.side === 'ASK';
        ctx.fillStyle = isAskZone ? 'rgba(244, 63, 94, 0.07)' : 'rgba(16, 185, 129, 0.07)';
        ctx.fillRect(x1, y1, x2 - x1, zh);

        // Crisp top/bottom zone boundary hairlines
        ctx.strokeStyle = isAskZone ? 'rgba(244, 63, 94, 0.24)' : 'rgba(16, 185, 129, 0.24)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x1, Math.round(y1) + 0.5);
        ctx.lineTo(x2, Math.round(y1) + 0.5);
        ctx.moveTo(x1, Math.round(y2) + 0.5);
        ctx.lineTo(x2, Math.round(y2) + 0.5);
        ctx.stroke();

        // Right-anchored pill tag so it never clutters candles
        ctx.font = '600 9px "Inter", sans-serif';
        const tagText = zone.label;
        const tw = ctx.measureText(tagText).width + 12;
        const th = 16;
        const tagX = LEFT_PAD + plotW - tw - 6;
        const tagY = Math.max(TOP_PAD + 4, Math.min(TOP_PAD + plotH - th - 4, y1 + 4));

        ctx.fillStyle = isAskZone ? 'rgba(10, 14, 22, 0.88)' : 'rgba(10, 14, 22, 0.88)';
        ctx.strokeStyle = isAskZone ? 'rgba(244, 63, 94, 0.42)' : 'rgba(16, 185, 129, 0.42)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.roundRect(tagX, tagY, tw, th, 4);
        ctx.fill();
        ctx.stroke();

        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = isAskZone ? '#FB7185' : '#34D399';
        ctx.fillText(tagText, tagX + tw / 2, tagY + th / 2 + 0.5);
      }

      // 3. Volume Histogram Backdrop for Order Flow / Liquidity Modes
      if (mode !== 'footprint') {
        let maxBarVol = 1;
        for (let i = startIdx; i <= endIdx; i++) {
          if (bars[i].volume > maxBarVol) maxBarVol = bars[i].volume;
        }
        const volMaxH = plotH * 0.16;
        for (let i = startIdx; i <= endIdx; i++) {
          const b = bars[i];
          const x = barToX(i);
          const vh = (b.volume / maxBarVol) * volMaxH;
          const bw = Math.max(2, colW * 0.58);
          ctx.fillStyle =
            b.close >= b.open ? 'rgba(16, 185, 129, 0.20)' : 'rgba(244, 63, 94, 0.20)';
          ctx.fillRect(x + (colW - bw) / 2, TOP_PAD + plotH - vh, bw, vh);
        }
      }

      // 4. Render Bars (Institutional Footprint Heatmap Cells OR Candlesticks + Sweeps)
      const cellPxH = (step / priceSpan) * plotH;
      const showCellText = mode === 'footprint' && colW >= 52 && cellPxH >= 10;

      for (let i = startIdx; i <= endIdx; i++) {
        const b = bars[i];
        const x = barToX(i);
        const isBull = b.close >= b.open;
        const candleColor = isBull ? '#10B981' : '#F43F5E';

        if (mode === 'footprint') {
          // Sleek 4px candlestick body + 1px wick on far-left edge of column
          const stripW = 4;
          const stripX = Math.round(x + 4);
          const wickX = stripX + 2 + 0.5;
          const yHigh = priceToY(b.high);
          const yLow = priceToY(b.low);
          const yOpen = priceToY(b.open);
          const yClose = priceToY(b.close);

          ctx.strokeStyle = candleColor;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(wickX, yHigh);
          ctx.lineTo(wickX, yLow);
          ctx.stroke();

          ctx.fillStyle = candleColor;
          const bodyTop = Math.min(yOpen, yClose);
          const bodyH = Math.max(2, Math.abs(yClose - yOpen));
          ctx.fillRect(stripX, bodyTop, stripW, bodyH);

          // Clean Institutional Heatmap Cells to the right of candle
          const cellX = stripX + stripW + 4;
          const cellW = Math.max(12, colW - stripW - 14);
          const midX = cellX + cellW * 0.5;
          const maxLvl = Math.max(1, b.maxLevelVol);

          for (const lvl of b.levels) {
            const yTop = priceToY(lvl.price + step);
            const yBot = priceToY(lvl.price);
            const ch = Math.max(2, yBot - yTop);
            if (yBot < TOP_PAD || yTop > TOP_PAD + plotH) continue;

            const intensity = Math.min(1, lvl.totalVol / maxLvl);
            // Smooth institutional opacity ramp: 0.06 -> 0.28 (never heavy opaque blocks)
            const cellAlpha = (0.06 + intensity * 0.22).toFixed(3);
            const cellH = Math.max(1.5, ch - 1.5);
            const ry = Math.round(yTop) + 0.75;

            if (lvl.isPoc) {
              // Subtle warm amber tint on POC
              ctx.fillStyle = 'rgba(245, 158, 11, 0.11)';
            } else if (lvl.delta >= 0) {
              ctx.fillStyle = `rgba(16, 185, 129, ${cellAlpha})`;
            } else {
              ctx.fillStyle = `rgba(244, 63, 94, ${cellAlpha})`;
            }
            ctx.fillRect(cellX, ry, cellW, cellH);

            // Subtle hairline cell border for institutional structure
            ctx.strokeStyle = 'rgba(22, 31, 48, 0.55)';
            ctx.lineWidth = 1;
            ctx.strokeRect(cellX + 0.5, Math.round(yTop) + 0.5, cellW - 1, Math.max(2, ch - 1));

            // Diagonal Imbalances: crisp 2px side accent bar (NOT painting entire box loud red/green)
            if (lvl.bidImbalance) {
              ctx.fillStyle = '#FB7185';
              ctx.fillRect(cellX, ry, 2, cellH);
            }
            if (lvl.askImbalance) {
              ctx.fillStyle = '#34D399';
              ctx.fillRect(cellX + cellW - 2, ry, 2, cellH);
            }

            // Crisp 1px solid rgba(245, 158, 11, 0.85) POC outline
            if (lvl.isPoc) {
              ctx.strokeStyle = 'rgba(245, 158, 11, 0.85)';
              ctx.lineWidth = 1;
              ctx.strokeRect(cellX + 0.5, Math.round(yTop) + 0.5, cellW - 1, Math.max(2, ch - 1));
            }

            // Clean centered "Bid │ Ask" typography
            if (showCellText) {
              const cy = yTop + ch * 0.5 + 0.5;
              const fontSize = cellPxH >= 16 && colW >= 78 ? 10 : 9;
              ctx.textBaseline = 'middle';

              // Bid volume (left of center divider)
              ctx.font = `${lvl.bidImbalance ? '700' : '500'} ${fontSize}px "JetBrains Mono", monospace`;
              ctx.textAlign = 'right';
              ctx.fillStyle = lvl.bidImbalance
                ? '#FB7185'
                : lvl.bidVol >= lvl.askVol
                  ? '#CBD5E1'
                  : '#64748B';
              ctx.fillText(formatCellVol(lvl.bidVol), midX - 5, cy);

              // Subtle vertical divider "│"
              ctx.font = `400 ${fontSize}px "JetBrains Mono", monospace`;
              ctx.textAlign = 'center';
              ctx.fillStyle = '#334155';
              ctx.fillText('│', midX, cy - 0.5);

              // Ask volume (right of center divider)
              ctx.font = `${lvl.askImbalance ? '700' : '500'} ${fontSize}px "JetBrains Mono", monospace`;
              ctx.textAlign = 'left';
              ctx.fillStyle = lvl.askImbalance
                ? '#34D399'
                : lvl.askVol >= lvl.bidVol
                  ? '#CBD5E1'
                  : '#64748B';
              ctx.fillText(formatCellVol(lvl.askVol), midX + 5, cy);
            }
          }
        } else {
          // Order Flow & Liquidity Candlestick Rendering
          const cx = x + colW * 0.5;
          const bw = Math.max(3, Math.min(16, colW * 0.58));
          const yHigh = priceToY(b.high);
          const yLow = priceToY(b.low);
          const yOpen = priceToY(b.open);
          const yClose = priceToY(b.close);

          ctx.strokeStyle = candleColor;
          ctx.lineWidth = 1.25;
          ctx.beginPath();
          ctx.moveTo(Math.round(cx) + 0.5, yHigh);
          ctx.lineTo(Math.round(cx) + 0.5, yLow);
          ctx.stroke();

          ctx.fillStyle = candleColor;
          const bodyTop = Math.min(yOpen, yClose);
          const bodyH = Math.max(2, Math.abs(yClose - yOpen));
          ctx.fillRect(cx - bw / 2, bodyTop, bw, bodyH);

          // Institutional sweep bubbles in Order Flow mode
          if (mode === 'orderflow' && b.sweeps.length > 0) {
            for (const sw of b.sweeps) {
              const sy = priceToY(sw.price);
              const radius = Math.max(4, Math.min(9.5, Math.sqrt(sw.qty) * 0.21));
              ctx.beginPath();
              ctx.arc(cx, sy, radius, 0, Math.PI * 2);
              ctx.fillStyle =
                sw.side === 'BUY' ? 'rgba(16, 185, 129, 0.26)' : 'rgba(244, 63, 94, 0.26)';
              ctx.fill();
              ctx.strokeStyle = sw.side === 'BUY' ? '#34D399' : '#FB7185';
              ctx.lineWidth = 1.15;
              ctx.stroke();
            }
          }
        }
      }

      // 5. Smooth 1.5px Amber VWAP Line
      ctx.save();
      ctx.beginPath();
      let startedVwap = false;
      for (let i = startIdx; i <= endIdx; i++) {
        const x = barToX(i) + colW * 0.5;
        const y = priceToY(bars[i].vwap);
        if (!startedVwap) {
          ctx.moveTo(x, y);
          startedVwap = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.strokeStyle = 'rgba(245, 158, 11, 0.22)';
      ctx.lineWidth = 3.5;
      ctx.stroke();
      ctx.strokeStyle = '#F59E0B';
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.restore();

      // 6. User Drawings
      const allDrawings = draftDrawingRef.current
        ? [...drawingsRef.current, draftDrawingRef.current]
        : drawingsRef.current;
      for (const d of allDrawings) {
        drawAnnotation(ctx, d, barToX, priceToY, LEFT_PAD, plotW);
      }

      // 7. Live LTP Horizontal Dotted Line
      const ltp = market.stats.ltp;
      const ltpY = Math.round(priceToY(ltp)) + 0.5;
      if (ltpY >= TOP_PAD && ltpY <= TOP_PAD + plotH) {
        ctx.save();
        ctx.setLineDash([3, 3]);
        ctx.strokeStyle =
          market.stats.pointChange >= 0 ? 'rgba(16, 185, 129, 0.65)' : 'rgba(244, 63, 94, 0.65)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(LEFT_PAD, ltpY);
        ctx.lineTo(LEFT_PAD + plotW, ltpY);
        ctx.stroke();
        ctx.restore();
      }

      // 8. Interactive Crosshair
      if (
        vp.hoverX !== null &&
        vp.hoverY !== null &&
        vp.hoverX >= LEFT_PAD &&
        vp.hoverX <= LEFT_PAD + plotW &&
        vp.hoverY >= TOP_PAD &&
        vp.hoverY <= TOP_PAD + plotH
      ) {
        ctx.save();
        ctx.setLineDash([4, 4]);
        ctx.strokeStyle = 'rgba(0, 229, 255, 0.45)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(Math.round(vp.hoverX) + 0.5, TOP_PAD);
        ctx.lineTo(Math.round(vp.hoverX) + 0.5, TOP_PAD + plotH);
        ctx.moveTo(LEFT_PAD, Math.round(vp.hoverY) + 0.5);
        ctx.lineTo(LEFT_PAD + plotW, Math.round(vp.hoverY) + 0.5);
        ctx.stroke();
        ctx.restore();
      }

      ctx.restore(); // end plot clip

      // 9. Structured 2-Row Tabular Footprint Footer Table (Row 1: Bar Δ, Row 2: Vol)
      if (showFooter) {
        const footerY = TOP_PAD + plotH;
        const row1Y = footerY;
        const row2Y = footerY + FOOTER_ROW_H;

        ctx.fillStyle = '#080C14';
        ctx.fillRect(0, footerY, width, FOOTER_TOTAL_H);

        // Horizontal table dividers
        ctx.strokeStyle = '#161F30';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(0, Math.round(row1Y) + 0.5);
        ctx.lineTo(width, Math.round(row1Y) + 0.5);
        ctx.moveTo(0, Math.round(row2Y) + 0.5);
        ctx.lineTo(width, Math.round(row2Y) + 0.5);
        ctx.stroke();

        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';

        for (let i = startIdx; i <= endIdx; i++) {
          const b = bars[i];
          const x = barToX(i);
          if (x + colW < LEFT_PAD || x > LEFT_PAD + plotW) continue;
          const cx = x + colW * 0.5;
          const isPos = b.delta >= 0;

          // Subtle Delta tint on Row 1
          ctx.fillStyle = isPos ? 'rgba(16, 185, 129, 0.11)' : 'rgba(244, 63, 94, 0.11)';
          ctx.fillRect(x + 2, row1Y + 2, Math.max(4, colW - 4), FOOTER_ROW_H - 3);

          // Subtle Vol neutral cell on Row 2
          ctx.fillStyle = 'rgba(22, 31, 48, 0.42)';
          ctx.fillRect(x + 2, row2Y + 2, Math.max(4, colW - 4), FOOTER_ROW_H - 3);

          if (colW >= 36) {
            ctx.font = '600 9.5px "JetBrains Mono", monospace';
            ctx.fillStyle = isPos ? '#10B981' : '#F43F5E';
            ctx.fillText(formatCompactNumber(b.delta, true), cx, row1Y + FOOTER_ROW_H / 2 + 0.5);

            ctx.font = '500 9.5px "JetBrains Mono", monospace';
            ctx.fillStyle = '#CBD5E1';
            ctx.fillText(formatCompactNumber(b.volume), cx, row2Y + FOOTER_ROW_H / 2 + 0.5);
          }
        }

        // Right-axis table row labels
        ctx.textAlign = 'left';
        ctx.font = '600 9.5px "Inter", sans-serif';
        ctx.fillStyle = '#64748B';
        ctx.fillText('Bar Δ', LEFT_PAD + plotW + 8, row1Y + FOOTER_ROW_H / 2 + 0.5);
        ctx.fillText('Vol', LEFT_PAD + plotW + 8, row2Y + FOOTER_ROW_H / 2 + 0.5);
      }

      // 10. Axis Borders
      ctx.strokeStyle = '#161F30';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(LEFT_PAD + plotW + 0.5, 0);
      ctx.lineTo(LEFT_PAD + plotW + 0.5, height - BOTTOM_AXIS_H);
      ctx.moveTo(0, height - BOTTOM_AXIS_H + 0.5);
      ctx.lineTo(width, height - BOTTOM_AXIS_H + 0.5);
      ctx.stroke();

      // 11. Right-Axis Non-Overlapping VWAP & Live LTP Tags
      const clampedLtpY = Math.max(TOP_PAD + 9, Math.min(TOP_PAD + plotH - 9, ltpY));
      const rawVwapY = priceToY(market.stats.vwap);
      let clampedVwapY = Math.max(TOP_PAD + 9, Math.min(TOP_PAD + plotH - 9, rawVwapY));
      if (Math.abs(clampedVwapY - clampedLtpY) < 18) {
        clampedVwapY =
          clampedVwapY >= clampedLtpY
            ? Math.min(TOP_PAD + plotH - 9, clampedLtpY + 18)
            : Math.max(TOP_PAD + 9, clampedLtpY - 18);
      }

      if (rawVwapY >= TOP_PAD - 10 && rawVwapY <= TOP_PAD + plotH + 10) {
        drawAxisTag(
          ctx,
          LEFT_PAD + plotW + 3,
          clampedVwapY,
          RIGHT_AXIS_W - 6,
          formatPrice(market.stats.vwap),
          '#F59E0B',
          '#05070B',
        );
      }

      if (ltpY >= TOP_PAD - 10 && ltpY <= TOP_PAD + plotH + 10) {
        const ltpBg = market.stats.pointChange >= 0 ? '#10B981' : '#F43F5E';
        drawAxisTag(
          ctx,
          LEFT_PAD + plotW + 3,
          clampedLtpY,
          RIGHT_AXIS_W - 6,
          formatPrice(ltp),
          ltpBg,
          '#05070B',
        );
      }

      // 12. Right-Axis & Bottom-Axis Crosshair Badges + Hover Tooltip
      if (
        vp.hoverPrice !== null &&
        vp.hoverY !== null &&
        vp.hoverX !== null &&
        vp.hoverBarIndex !== null &&
        vp.hoverY >= TOP_PAD &&
        vp.hoverY <= TOP_PAD + plotH
      ) {
        drawAxisTag(
          ctx,
          LEFT_PAD + plotW + 3,
          vp.hoverY,
          RIGHT_AXIS_W - 6,
          formatPrice(vp.hoverPrice),
          '#00E5FF',
          '#05070B',
        );

        const hoveredBar = bars[vp.hoverBarIndex];
        if (hoveredBar) {
          const hoveredBarCenterX = barToX(vp.hoverBarIndex);
          const pillW = 54;
          const pillX = Math.max(LEFT_PAD, Math.min(LEFT_PAD + plotW - pillW, hoveredBarCenterX - pillW / 2));
          drawAxisTag(
            ctx,
            pillX,
            height - BOTTOM_AXIS_H / 2,
            pillW,
            formatBarTimeIst(hoveredBar.openTime),
            '#161F30',
            '#00E5FF',
          );
          drawHoverTooltip(ctx, hoveredBar, vp.hoverX, vp.hoverY, LEFT_PAD + plotW, TOP_PAD + plotH);
        }
      }

      // Update live top-bar OHLCV readout directly via DOM ref
      if (now - lastOhlcUpdate > 100 && ohlcReadoutRef.current) {
        lastOhlcUpdate = now;
        const targetBar: FootprintBar =
          vp.hoverBarIndex !== null && bars[vp.hoverBarIndex]
            ? bars[vp.hoverBarIndex]
            : bars[bars.length - 1];
        const deltaColor = targetBar.delta >= 0 ? '#10B981' : '#F43F5E';
        const closeColor = targetBar.close >= targetBar.open ? '#10B981' : '#F43F5E';
        ohlcReadoutRef.current.innerHTML =
          `<span class="text-[#64748B]">O</span> <span class="text-[#CBD5E1]">${formatPrice(targetBar.open)}</span> ` +
          `<span class="text-[#64748B] ml-1">H</span> <span class="text-[#CBD5E1]">${formatPrice(targetBar.high)}</span> ` +
          `<span class="text-[#64748B] ml-1">L</span> <span class="text-[#CBD5E1]">${formatPrice(targetBar.low)}</span> ` +
          `<span class="text-[#64748B] ml-1">C</span> <span style="color:${closeColor}">${formatPrice(targetBar.close)}</span> ` +
          `<span class="text-[#64748B] ml-1.5">Δ</span> <span style="color:${deltaColor}">${formatCompactNumber(targetBar.delta, true)}</span> ` +
          `<span class="text-[#64748B] ml-1">POC</span> <span class="text-[#F59E0B]">${formatPrice(targetBar.pocPrice)}</span>`;
      }
    };

    rafId = requestAnimationFrame(renderFrame);

    return () => {
      cancelAnimationFrame(rafId);
      observer.disconnect();
      canvas.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
      canvas.removeEventListener('mouseleave', onMouseLeave);
      canvas.removeEventListener('dblclick', onDblClick);
    };
  }, [marketRef, viewportRef]);

  const tabs: Array<{ id: ChartTab; label: string }> = [
    { id: 'footprint', label: 'Footprint' },
    { id: 'orderflow', label: 'Order Flow' },
    { id: 'liquidity', label: 'Liquidity' },
  ];

  const tools: Array<{ id: DrawingTool; label: string; icon: React.ReactNode }> = [
    { id: 'crosshair', label: 'Crosshair & Pan', icon: <Crosshair className="w-3.5 h-3.5" /> },
    { id: 'trendline', label: 'Trendline', icon: <GitCommitHorizontal className="w-3.5 h-3.5 -rotate-45" /> },
    { id: 'horizontal', label: 'Horizontal Level', icon: <Minus className="w-3.5 h-3.5" /> },
    { id: 'fib', label: 'Fibonacci Retracement', icon: <SlidersHorizontal className="w-3.5 h-3.5" /> },
    { id: 'measure', label: 'Measure Range', icon: <Ruler className="w-3.5 h-3.5" /> },
  ];

  return (
    <section
      aria-label="Main Order Flow Chart"
      className="flex flex-col flex-1 min-h-0 bg-[#0A0E16] border border-[#161F30] rounded-lg overflow-hidden"
    >
      {/* Unified Institutional Chart Header: Tabs + Compact Floating-Pill Drawing Toolbar + Live OHLC */}
      <div className="flex items-center justify-between gap-2 px-3 h-9 border-b border-[#161F30] shrink-0 bg-[#080C14]">
        <div className="flex items-center gap-3 min-w-0">
          {/* Chart Mode Tabs */}
          <div className="flex items-center gap-1" role="tablist" aria-label="Chart View Mode">
            {tabs.map((tab) => {
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  onClick={() => onTabChange(tab.id)}
                  className={`relative px-2.5 h-9 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    isActive
                      ? 'text-[#00E5FF]'
                      : 'text-[#64748B] hover:text-[#CBD5E1]'
                  }`}
                >
                  {tab.label}
                  {isActive && (
                    <span className="absolute bottom-0 left-1 right-1 h-[2px] bg-[#00E5FF]" />
                  )}
                </button>
              );
            })}
          </div>

          <div className="w-px h-4 bg-[#161F30] shrink-0" />

          {/* Compact Segmented Pill Drawing Toolbar (decluttered from sidebar) */}
          <div
            className="flex items-center gap-0.5 bg-[#05070B] border border-[#161F30] rounded-md p-0.5 shrink-0"
            role="toolbar"
            aria-label="Chart drawing tools"
          >
            {tools.map((tool) => {
              const active = activeTool === tool.id;
              return (
                <button
                  key={tool.id}
                  type="button"
                  onClick={() => setActiveTool(tool.id)}
                  title={tool.label}
                  aria-label={tool.label}
                  aria-pressed={active}
                  className={`w-6 h-6 rounded-[4px] flex items-center justify-center transition-colors cursor-pointer ${
                    active
                      ? 'bg-cyan-500/15 text-[#00E5FF]'
                      : 'text-[#64748B] hover:text-[#F8FAFC] hover:bg-[#111827]'
                  }`}
                >
                  {tool.icon}
                </button>
              );
            })}

            <div className="w-px h-3.5 bg-[#161F30] mx-0.5" />

            <button
              type="button"
              onClick={handleClearDrawings}
              title={`Clear Drawings${drawingCount > 0 ? ` (${drawingCount})` : ''}`}
              aria-label="Clear drawings"
              className={`w-6 h-6 rounded-[4px] flex items-center justify-center transition-colors cursor-pointer ${
                drawingCount > 0
                  ? 'text-[#FB7185] hover:bg-rose-500/15'
                  : 'text-[#64748B] hover:text-[#CBD5E1] hover:bg-[#111827]'
              }`}
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Live OHLC + VWAP Legend + Reset View */}
        <div className="flex items-center gap-2 min-w-0">
          <div
            ref={ohlcReadoutRef}
            className="font-num text-[10.5px] whitespace-nowrap hidden xl:block"
            aria-label="Active bar OHLC and delta"
          />
          <span
            title={`Footprint Step ${priceStep}pt · Imbalance ${imbalanceRatio}%`}
            className="inline-flex items-center gap-1 text-[10px] text-[#F59E0B] font-num whitespace-nowrap shrink-0 pl-1 border-l border-[#161F30]"
          >
            <span className="w-2 h-[2px] bg-[#F59E0B] rounded-full" />
            VWAP
          </span>
          <button
            type="button"
            onClick={handleResetView}
            title="Reset zoom and pan"
            aria-label="Reset chart view"
            className="p-1 rounded text-[#64748B] hover:text-[#00E5FF] hover:bg-[#161F30]/70 transition-colors cursor-pointer shrink-0"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Full-Width HiDPI HTML5 2D Canvas Surface */}
      <div
        ref={containerRef}
        className={`relative flex-1 min-w-0 min-h-0 select-none ${
          activeTool === 'crosshair' ? 'cursor-crosshair' : 'cursor-cell'
        }`}
      >
        <canvas
          ref={canvasRef}
          data-testid="main-chart-canvas"
          data-mode={activeTab}
          data-drawings={drawingCount}
          aria-label={emptyMessage}
          className="block w-full h-full"
        />
      </div>
    </section>
  );
};

function formatCellVol(v: number): string {
  if (v >= 1000) return `${(v / 1000).toFixed(1)}k`;
  return String(v);
}

function choosePriceGridStep(span: number, plotH: number): number {
  const targetLines = Math.max(4, Math.floor(plotH / 46));
  const raw = span / targetLines;
  const candidates = [1, 2, 5, 10, 20, 25, 50, 100, 200];
  for (const c of candidates) {
    if (c >= raw) return c;
  }
  return 250;
}

function drawAxisTag(
  ctx: CanvasRenderingContext2D,
  x: number,
  centerY: number,
  w: number,
  text: string,
  bg: string,
  fg: string,
) {
  const h = 16;
  const y = Math.round(centerY - h / 2);
  ctx.fillStyle = bg;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, 3);
  ctx.fill();

  ctx.fillStyle = fg;
  ctx.font = '600 9.5px "JetBrains Mono", monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x + w / 2, centerY + 0.5);
}

function drawHoverTooltip(
  ctx: CanvasRenderingContext2D,
  bar: FootprintBar,
  hx: number,
  hy: number,
  maxRight: number,
  maxBottom: number,
) {
  const w = 158;
  const h = 86;
  const tx = hx + 14 + w > maxRight ? hx - w - 14 : hx + 14;
  const ty = hy + 14 + h > maxBottom ? hy - h - 14 : hy + 14;

  ctx.save();
  ctx.fillStyle = 'rgba(10, 14, 22, 0.96)';
  ctx.strokeStyle = '#1E293B';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(tx, ty, w, h, 6);
  ctx.fill();
  ctx.stroke();

  const rows: Array<[string, string, string]> = [
    ['Time', formatBarTimeIst(bar.openTime) + ' IST', '#94A3B8'],
    ['O / C', `${bar.open.toFixed(1)} / ${bar.close.toFixed(1)}`, bar.close >= bar.open ? '#10B981' : '#F43F5E'],
    ['H / L', `${bar.high.toFixed(1)} / ${bar.low.toFixed(1)}`, '#F8FAFC'],
    ['Bar Δ', formatCompactNumber(bar.delta, true), bar.delta >= 0 ? '#10B981' : '#F43F5E'],
    ['Vol / POC', `${formatCompactNumber(bar.volume)} · ${bar.pocPrice.toFixed(0)}`, '#F59E0B'],
  ];

  ctx.font = '500 10px "JetBrains Mono", monospace';
  ctx.textBaseline = 'middle';
  rows.forEach(([label, val, color], idx) => {
    const ry = ty + 13 + idx * 15;
    ctx.textAlign = 'left';
    ctx.fillStyle = '#64748B';
    ctx.fillText(label, tx + 8, ry);
    ctx.textAlign = 'right';
    ctx.fillStyle = color;
    ctx.fillText(val, tx + w - 8, ry);
  });
  ctx.restore();
}

function drawAnnotation(
  ctx: CanvasRenderingContext2D,
  d: ChartDrawing,
  barToX: (i: number) => number,
  priceToY: (p: number) => number,
  leftPad: number,
  plotW: number,
) {
  const x1 = barToX(d.barIndex1);
  const y1 = priceToY(d.price1);
  const x2 = barToX(d.barIndex2);
  const y2 = priceToY(d.price2);

  ctx.save();
  if (d.type === 'horizontal') {
    ctx.strokeStyle = '#00E5FF';
    ctx.lineWidth = 1.25;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.moveTo(leftPad, Math.round(y1) + 0.5);
    ctx.lineTo(leftPad + plotW, Math.round(y1) + 0.5);
    ctx.stroke();

    ctx.setLineDash([]);
    ctx.fillStyle = '#00E5FF';
    ctx.font = '600 9px "JetBrains Mono", monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'bottom';
    ctx.fillText(`LVL ${formatPrice(d.price1)}`, leftPad + 6, y1 - 3);
  } else if (d.type === 'trendline') {
    ctx.strokeStyle = '#00E5FF';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
    ctx.fillStyle = '#00E5FF';
    ctx.beginPath();
    ctx.arc(x1, y1, 3, 0, Math.PI * 2);
    ctx.arc(x2, y2, 3, 0, Math.PI * 2);
    ctx.fill();
  } else if (d.type === 'fib') {
    const fibs = [0, 0.236, 0.382, 0.5, 0.618, 1];
    const rx1 = Math.min(x1, x2);
    const rx2 = Math.max(x1, x2);
    const rw = Math.max(60, rx2 - rx1);
    for (const r of fibs) {
      const fp = d.price1 + (d.price2 - d.price1) * r;
      const fy = priceToY(fp);
      ctx.strokeStyle =
        r === 0.618 || r === 0.5 ? 'rgba(245, 158, 11, 0.8)' : 'rgba(0, 229, 255, 0.45)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(rx1, Math.round(fy) + 0.5);
      ctx.lineTo(rx1 + rw, Math.round(fy) + 0.5);
      ctx.stroke();
      ctx.fillStyle = '#94A3B8';
      ctx.font = '500 9px "JetBrains Mono", monospace';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'bottom';
      ctx.fillText(`${(r * 100).toFixed(1)}% (${fp.toFixed(1)})`, rx1 + 4, fy - 2);
    }
  } else if (d.type === 'measure') {
    const rx = Math.min(x1, x2);
    const ry = Math.min(y1, y2);
    const rw = Math.abs(x2 - x1);
    const rh = Math.abs(y2 - y1);
    const pts = d.price2 - d.price1;
    const pct = (pts / Math.max(1, d.price1)) * 100;
    const barDiff = Math.round(Math.abs(d.barIndex2 - d.barIndex1));
    const isUp = pts >= 0;

    ctx.fillStyle = isUp ? 'rgba(16, 185, 129, 0.14)' : 'rgba(244, 63, 94, 0.14)';
    ctx.strokeStyle = isUp ? '#10B981' : '#F43F5E';
    ctx.lineWidth = 1;
    ctx.fillRect(rx, ry, rw, rh);
    ctx.strokeRect(rx, ry, rw, rh);

    ctx.fillStyle = '#0A0E16';
    ctx.fillRect(rx + 4, ry + 4, 134, 18);
    ctx.fillStyle = isUp ? '#34D399' : '#FB7185';
    ctx.font = '600 9.5px "JetBrains Mono", monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(
      `${pts >= 0 ? '+' : ''}${pts.toFixed(1)} pts (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%) · ${barDiff}b`,
      rx + 8,
      ry + 13,
    );
  }
  ctx.restore();
}
