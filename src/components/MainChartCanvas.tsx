import React, { useEffect, useRef, useState } from 'react';
import { ChevronsRight, RotateCcw } from 'lucide-react';
import type {
  ChartDrawing,
  ChartSettings,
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
  activeTool: DrawingTool;
  onToolChange: (tool: DrawingTool) => void;
  /** Increment to clear all drawings */
  clearDrawingsSignal: number;
  settings: ChartSettings;
  legend: string;
  priceStep: PriceStep;
  emptyMessage?: string;
}

const RIGHT_AXIS_W = 74;
const BOTTOM_AXIS_H = 22;
const FOOTER_ROW_H = 18;
const FOOTER_TOTAL_H = FOOTER_ROW_H * 2; // Row 1: Bar Δ, Row 2: Vol
const TOP_PAD = 30; // room for the legend overlay
const LEFT_PAD = 10;

export const MainChartCanvas: React.FC<MainChartCanvasProps> = ({
  marketRef,
  viewportRef,
  activeTab,
  activeTool,
  onToolChange,
  clearDrawingsSignal,
  settings,
  legend,
  priceStep,
  emptyMessage = 'Connecting to Angel One SmartAPI…',
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const ohlcReadoutRef = useRef<HTMLDivElement | null>(null);
  const emptyMessageRef = useRef(emptyMessage);
  emptyMessageRef.current = emptyMessage;

  const [drawingCount, setDrawingCount] = useState(0);
  const setActiveTool = onToolChange;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  const activeTabRef = useRef<ChartTab>(activeTab);
  const activeToolRef = useRef<DrawingTool>(activeTool);
  const priceStepRef = useRef<PriceStep>(priceStep);
  const drawingsRef = useRef<ChartDrawing[]>([]);
  const draftDrawingRef = useRef<ChartDrawing | null>(null);

  useEffect(() => {
    activeTabRef.current = activeTab;
    if (activeTab === 'clusters' || activeTab === 'footprint') {
      viewportRef.current.visibleBars = Math.min(viewportRef.current.visibleBars, 7);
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

  useEffect(() => {
    drawingsRef.current = [];
    draftDrawingRef.current = null;
    setDrawingCount(0);
  }, [clearDrawingsSignal]);

  const handleResetView = () => {
    interactionRef.current.manualRange = null;
    viewportRef.current.rightOffsetBars = 0;
    viewportRef.current.priceZoom = 1;
    viewportRef.current.pricePanOffset = 0;
    viewportRef.current.visibleBars = isWideMode(activeTabRef.current) ? 7 : 28;
  };

  const realtimeBtnRef = useRef<HTMLButtonElement | null>(null);
  const autoBtnRef = useRef<HTMLButtonElement | null>(null);

  const interactionRef = useRef<{
    /** pan = drag chart, price/time = drag an axis to scale, draw = drawing a shape */
    dragMode: 'pan' | 'price' | 'time' | 'draw';
    startMin: number;
    startMax: number;
    startVisible: number;
    /** Fixed price range once the user pans/scales vertically (TradingView auto-scale off) */
    manualRange: { min: number; max: number } | null;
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
    dragMode: 'pan',
    startMin: 0,
    startMax: 0,
    startVisible: 8,
    manualRange: null,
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

    const barLimits = () =>
      isWideMode(activeTabRef.current) ? ([2, 40] as const) : ([8, 300] as const);
    const clampBars = (n: number) => {
      const [minB, maxB] = barLimits();
      return Math.max(minB, Math.min(maxB, n));
    };
    // Allow panning past the last bar into blank space (up to ~85% of the view), like TradingView
    const clampOffset = (n: number) => {
      const st = interactionRef.current;
      const total = marketRef.current?.bars.length ?? 0;
      return Math.max(-st.lastVisibleCount * 0.85, Math.min(Math.max(0, total - 2), n));
    };
    const scalePrice = (
      factor: number,
      lo = interactionRef.current.lastMinPrice,
      hi = interactionRef.current.lastMaxPrice,
    ) => {
      const mid = (lo + hi) / 2;
      const half = Math.max(0.5, ((hi - lo) / 2) * factor);
      interactionRef.current.manualRange = { min: mid - half, max: mid + half };
    };
    const onPriceAxis = (x: number) => x > LEFT_PAD + interactionRef.current.lastPlotWidth;
    const onTimeAxis = (y: number) => y > TOP_PAD + interactionRef.current.lastPlotHeight;

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const vp = viewportRef.current;
      const st = interactionRef.current;
      const rect = canvas.getBoundingClientRect();
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        // horizontal trackpad swipe pans through time
        vp.rightOffsetBars = clampOffset(
          vp.rightOffsetBars - (e.deltaX * st.lastVisibleCount) / Math.max(1, st.lastPlotWidth),
        );
        return;
      }
      const factor = e.deltaY > 0 ? 1.1 : 0.91;
      if (onPriceAxis(e.clientX - rect.left)) {
        scalePrice(factor);
        return;
      }
      vp.visibleBars = clampBars(vp.visibleBars * factor);
    };

    const onMouseDown = (e: MouseEvent) => {
      const rect = canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const tool = activeToolRef.current;
      const st = interactionRef.current;
      st.startX = x;
      st.startY = y;
      st.startRightOffset = viewportRef.current.rightOffsetBars;
      st.startMin = st.lastMinPrice;
      st.startMax = st.lastMaxPrice;
      st.startVisible = viewportRef.current.visibleBars;

      if (tool === 'crosshair' || onPriceAxis(x) || onTimeAxis(y)) {
        st.isDragging = true;
        st.dragMode = onPriceAxis(x) ? 'price' : onTimeAxis(y) ? 'time' : 'pan';
        return;
      }
      st.dragMode = 'draw';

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

      if (!st.isDragging) {
        canvas.style.cursor = onPriceAxis(x) ? 'ns-resize' : onTimeAxis(y) ? 'ew-resize' : '';
        return;
      }

      const dx = x - st.startX;
      const dy = y - st.startY;
      if (st.dragMode === 'price') {
        scalePrice(Math.exp(dy * 0.006), st.startMin, st.startMax);
      } else if (st.dragMode === 'time') {
        vp.visibleBars = clampBars(st.startVisible * Math.exp(-dx * 0.006));
      } else if (st.dragMode === 'pan') {
        const barsPerPx = st.lastVisibleCount / Math.max(1, st.lastPlotWidth);
        vp.rightOffsetBars = clampOffset(st.startRightOffset + dx * barsPerPx);
        // vertical drag switches auto-scale off and moves the price range
        if (st.manualRange || Math.abs(dy) > 4) {
          const pricePerPx = (st.startMax - st.startMin) / Math.max(1, st.lastPlotHeight);
          st.manualRange = { min: st.startMin + dy * pricePerPx, max: st.startMax + dy * pricePerPx };
        }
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

    const onDblClick = (e: MouseEvent) => {
      const rect = canvas.getBoundingClientRect();
      // double-click price axis = auto-scale only; elsewhere = full reset
      if (onPriceAxis(e.clientX - rect.left)) interactionRef.current.manualRange = null;
      else handleResetView();
    };

    // TradingView / Angel One style keyboard controls
    const onKeyDown = (e: KeyboardEvent) => {
      const t = e.target;
      if (t instanceof HTMLInputElement || t instanceof HTMLSelectElement || t instanceof HTMLTextAreaElement) return;
      if (document.querySelector('[aria-modal="true"]')) return;
      const vp = viewportRef.current;
      const st = interactionRef.current;
      const mod = e.metaKey || e.ctrlKey;
      const step = e.shiftKey ? Math.max(1, st.lastVisibleCount / 4) : 1;
      let handled = true;
      if (mod && e.code === 'KeyZ') {
        drawingsRef.current.pop();
        setDrawingCount(drawingsRef.current.length);
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        drawingsRef.current.pop();
        setDrawingCount(drawingsRef.current.length);
      } else if (e.altKey && e.code === 'KeyR') {
        handleResetView();
      } else if (e.altKey && e.code === 'KeyA') {
        st.manualRange = null;
      } else if (e.key === 'ArrowLeft') {
        vp.rightOffsetBars = clampOffset(vp.rightOffsetBars + step);
      } else if (e.key === 'ArrowRight') {
        vp.rightOffsetBars = clampOffset(vp.rightOffsetBars - step);
      } else if (e.key === 'ArrowUp' || e.key === '+' || e.key === '=') {
        vp.visibleBars = clampBars(vp.visibleBars * 0.85);
      } else if (e.key === 'ArrowDown' || e.key === '-') {
        vp.visibleBars = clampBars(vp.visibleBars / 0.85);
      } else if (e.key === 'End') {
        vp.rightOffsetBars = 0;
      } else if (e.key === 'Home') {
        vp.rightOffsetBars = clampOffset(Infinity);
      } else {
        handled = false;
      }
      if (handled) e.preventDefault();
    };
    window.addEventListener('keydown', onKeyDown);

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
      const sig = `${market.timestamp}|${width}x${height}|${dpr}|${mode}|${step}|${JSON.stringify(settingsRef.current)}|${vp.visibleBars.toFixed(2)}|${vp.rightOffsetBars.toFixed(2)}|${JSON.stringify(interactionRef.current.manualRange)}|${vp.hoverX ?? ''}|${vp.hoverY ?? ''}|${drawingsRef.current.length}|${draft ? `${draft.barIndex2.toFixed(2)}:${draft.price2.toFixed(1)}` : ''}`;
      if (sig === lastDrawSig) return;
      lastDrawSig = sig;

      const bars = market.bars;
      const showFooter = mode === 'footprint';
      const plotW = Math.max(80, width - LEFT_PAD - RIGHT_AXIS_W);
      const plotH = Math.max(
        80,
        height - TOP_PAD - BOTTOM_AXIS_H - (showFooter ? FOOTER_TOTAL_H : 0),
      );

      const visibleCount = Math.max(2, vp.visibleBars);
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
      const cfg = settingsRef.current;
      const baseSpan = Math.max(step * 7, rawMax - rawMin);
      const pad = baseSpan * 0.13;
      // clusters mode draws a 4-line stats header above each bar's high
      const headPx = mode === 'clusters' && cfg.showBarStats ? 58 : 0;
      const headPrice = ((baseSpan + 2 * pad) * headPx) / Math.max(1, plotH - headPx);
      const manual = interactionRef.current.manualRange;
      const minPrice = manual ? manual.min : rawMin - pad;
      const maxPrice = manual ? manual.max : rawMax + pad + headPrice;
      const priceSpan = Math.max(1, maxPrice - minPrice);

      interactionRef.current.lastMinPrice = minPrice;
      interactionRef.current.lastMaxPrice = maxPrice;
      interactionRef.current.lastStartIndex = startFloat;
      interactionRef.current.lastVisibleCount = visibleCount;
      interactionRef.current.lastPlotWidth = plotW;
      if (realtimeBtnRef.current) realtimeBtnRef.current.style.display = vp.rightOffsetBars > 0.5 ? '' : 'none';
      if (autoBtnRef.current) autoBtnRef.current.style.display = manual ? '' : 'none';
      interactionRef.current.lastPlotHeight = plotH;

      const barToX = (idx: number) => LEFT_PAD + ((idx - startFloat) / visibleCount) * plotW;
      const priceToY = (p: number) => TOP_PAD + (1 - (p - minPrice) / priceSpan) * plotH;
      const colW = plotW / visibleCount;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      // Deep obsidian canvas background
      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, width, height);

      // Horizontal price gridlines
      const niceGridStep = choosePriceGridStep(priceSpan, plotH);
      const firstGridPrice = Math.ceil(minPrice / niceGridStep) * niceGridStep;

      ctx.strokeStyle = 'rgba(38, 38, 38, 0.72)';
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

        ctx.fillStyle = '#787B86';
        ctx.fillText(formatPrice(gp), LEFT_PAD + plotW + 8, y);
      }

      // Vertical time gridlines + NSE IST labels
      const timeLabelEvery = Math.max(1, Math.round(86 / Math.max(12, colW)));
      for (let i = startIdx; i <= endIdx; i++) {
        if (i % timeLabelEvery !== 0) continue;
        const cx = Math.round(barToX(i) + colW * 0.5) + 0.5;
        if (cx < LEFT_PAD || cx > LEFT_PAD + plotW) continue;
        ctx.strokeStyle = 'rgba(38, 38, 38, 0.5)';
        ctx.beginPath();
        ctx.moveTo(cx, TOP_PAD);
        ctx.lineTo(cx, TOP_PAD + plotH);
        ctx.stroke();

        ctx.fillStyle = '#787B86';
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
            ctx.fillStyle = `rgba(242, 54, 69, ${(askIntensity * 0.28).toFixed(3)})`;
            ctx.fillRect(LEFT_PAD, yTop, plotW, Math.max(1.5, bandH));
          }
          if (bidIntensity > 0.14) {
            ctx.fillStyle = `rgba(34, 171, 148, ${(bidIntensity * 0.28).toFixed(3)})`;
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
            ctx.fillStyle = 'rgba(242, 54, 69, 0.45)';
            ctx.fillRect(LEFT_PAD + plotW - bw, yTop, bw, Math.max(2, bandH - 1));
          } else if (rl.bidQty > 0) {
            const bw = (rl.bidQty / maxRest) * histMaxW;
            ctx.fillStyle = 'rgba(34, 171, 148, 0.45)';
            ctx.fillRect(LEFT_PAD + plotW - bw, yTop, bw, Math.max(2, bandH - 1));
          }
        }
      }

      // 2. Ultra-subtle Institutional Absorption Zones with Right-Anchored Pill Tags
      for (const zone of cfg.showLiquidityZones ? market.liquidityZones : []) {
        const x1 = Math.max(LEFT_PAD, barToX(zone.startBarIndex));
        const x2 = LEFT_PAD + plotW;
        if (x2 <= x1) continue;
        const y1 = priceToY(zone.priceHigh);
        const y2 = priceToY(zone.priceLow);
        const zh = Math.max(6, y2 - y1);
        if (y2 < TOP_PAD || y1 > TOP_PAD + plotH) continue;

        const isAskZone = zone.side === 'ASK';
        ctx.fillStyle = isAskZone ? 'rgba(242, 54, 69, 0.07)' : 'rgba(34, 171, 148, 0.07)';
        ctx.fillRect(x1, y1, x2 - x1, zh);

        // Crisp top/bottom zone boundary hairlines
        ctx.strokeStyle = isAskZone ? 'rgba(242, 54, 69, 0.24)' : 'rgba(34, 171, 148, 0.24)';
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

        ctx.fillStyle = isAskZone ? 'rgba(10, 10, 10, 0.88)' : 'rgba(10, 10, 10, 0.88)';
        ctx.strokeStyle = isAskZone ? 'rgba(242, 54, 69, 0.42)' : 'rgba(34, 171, 148, 0.42)';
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
      if (!isWideMode(mode)) {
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
            b.close >= b.open ? 'rgba(34, 171, 148, 0.20)' : 'rgba(242, 54, 69, 0.20)';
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
        const candleColor = isBull ? cfg.bullColor : cfg.bearColor;

        if (mode === 'clusters') {
          drawClusterBar(ctx, b, i > 0 ? bars[i - 1] : null, x, colW, step, priceToY, cfg);
        } else if (mode === 'footprint') {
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
              ctx.fillStyle = `rgba(34, 171, 148, ${cellAlpha})`;
            } else {
              ctx.fillStyle = `rgba(242, 54, 69, ${cellAlpha})`;
            }
            ctx.fillRect(cellX, ry, cellW, cellH);

            // Subtle hairline cell border for institutional structure
            ctx.strokeStyle = 'rgba(38, 38, 38, 0.55)';
            ctx.lineWidth = 1;
            ctx.strokeRect(cellX + 0.5, Math.round(yTop) + 0.5, cellW - 1, Math.max(2, ch - 1));

            // Diagonal Imbalances: crisp 2px side accent bar (NOT painting entire box loud red/green)
            if (cfg.showImbalances && lvl.bidImbalance) {
              ctx.fillStyle = '#FB7185';
              ctx.fillRect(cellX, ry, 2, cellH);
            }
            if (cfg.showImbalances && lvl.askImbalance) {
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
                  ? '#D1D4DC'
                  : '#787B86';
              ctx.fillText(formatCellVol(lvl.bidVol), midX - 5, cy);

              // Subtle vertical divider "│"
              ctx.font = `400 ${fontSize}px "JetBrains Mono", monospace`;
              ctx.textAlign = 'center';
              ctx.fillStyle = '#3A3A3A';
              ctx.fillText('│', midX, cy - 0.5);

              // Ask volume (right of center divider)
              ctx.font = `${lvl.askImbalance ? '700' : '500'} ${fontSize}px "JetBrains Mono", monospace`;
              ctx.textAlign = 'left';
              ctx.fillStyle = lvl.askImbalance
                ? '#34D399'
                : lvl.askVol >= lvl.bidVol
                  ? '#D1D4DC'
                  : '#787B86';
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
                sw.side === 'BUY' ? 'rgba(34, 171, 148, 0.26)' : 'rgba(242, 54, 69, 0.26)';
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
      if (cfg.showVwap) {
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
      }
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
          market.stats.pointChange >= 0 ? 'rgba(34, 171, 148, 0.65)' : 'rgba(242, 54, 69, 0.65)';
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
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.55)';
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

        ctx.fillStyle = '#0A0A0A';
        ctx.fillRect(0, footerY, width, FOOTER_TOTAL_H);

        // Horizontal table dividers
        ctx.strokeStyle = '#1F1F1F';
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
          ctx.fillStyle = isPos ? 'rgba(34, 171, 148, 0.11)' : 'rgba(242, 54, 69, 0.11)';
          ctx.fillRect(x + 2, row1Y + 2, Math.max(4, colW - 4), FOOTER_ROW_H - 3);

          // Subtle Vol neutral cell on Row 2
          ctx.fillStyle = 'rgba(38, 38, 38, 0.42)';
          ctx.fillRect(x + 2, row2Y + 2, Math.max(4, colW - 4), FOOTER_ROW_H - 3);

          if (colW >= 36) {
            ctx.font = '600 9.5px "JetBrains Mono", monospace';
            ctx.fillStyle = isPos ? '#22AB94' : '#F23645';
            ctx.fillText(formatCompactNumber(b.delta, true), cx, row1Y + FOOTER_ROW_H / 2 + 0.5);

            ctx.font = '500 9.5px "JetBrains Mono", monospace';
            ctx.fillStyle = '#D1D4DC';
            ctx.fillText(formatCompactNumber(b.volume), cx, row2Y + FOOTER_ROW_H / 2 + 0.5);
          }
        }

        // Right-axis table row labels
        ctx.textAlign = 'left';
        ctx.font = '600 9.5px "Inter", sans-serif';
        ctx.fillStyle = '#787B86';
        ctx.fillText('Bar Δ', LEFT_PAD + plotW + 8, row1Y + FOOTER_ROW_H / 2 + 0.5);
        ctx.fillText('Vol', LEFT_PAD + plotW + 8, row2Y + FOOTER_ROW_H / 2 + 0.5);
      }

      // 10. Axis Borders
      ctx.strokeStyle = '#1F1F1F';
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

      if (cfg.showVwap && rawVwapY >= TOP_PAD - 10 && rawVwapY <= TOP_PAD + plotH + 10) {
        drawAxisTag(
          ctx,
          LEFT_PAD + plotW + 3,
          clampedVwapY,
          RIGHT_AXIS_W - 6,
          formatPrice(market.stats.vwap),
          '#F59E0B',
          '#000000',
        );
      }

      if (ltpY >= TOP_PAD - 10 && ltpY <= TOP_PAD + plotH + 10) {
        const ltpBg = market.stats.pointChange >= 0 ? '#22AB94' : '#F23645';
        drawAxisTag(
          ctx,
          LEFT_PAD + plotW + 3,
          clampedLtpY,
          RIGHT_AXIS_W - 6,
          formatPrice(ltp),
          ltpBg,
          '#000000',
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
          '#2A2A2A',
          '#E2E8F0',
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
            '#2A2A2A',
            '#E2E8F0',
          );
          if (cfg.showCrosshairTooltip) drawHoverTooltip(ctx, hoveredBar, vp.hoverX, vp.hoverY, LEFT_PAD + plotW, TOP_PAD + plotH);
        }
      }

      // Update live top-bar OHLCV readout directly via DOM ref
      if (now - lastOhlcUpdate > 100 && ohlcReadoutRef.current) {
        lastOhlcUpdate = now;
        const targetBar: FootprintBar =
          vp.hoverBarIndex !== null && bars[vp.hoverBarIndex]
            ? bars[vp.hoverBarIndex]
            : bars[bars.length - 1];
        const deltaColor = targetBar.delta >= 0 ? '#22AB94' : '#F23645';
        const closeColor = targetBar.close >= targetBar.open ? '#22AB94' : '#F23645';
        const chg = targetBar.close - targetBar.open;
        const chgPct = (chg / Math.max(1, targetBar.open)) * 100;
        ohlcReadoutRef.current.innerHTML =
          `<span class="text-[#787B86]">O</span> <span class="text-[#D1D4DC]">${formatPrice(targetBar.open)}</span> ` +
          `<span class="text-[#787B86] ml-1">H</span> <span class="text-[#D1D4DC]">${formatPrice(targetBar.high)}</span> ` +
          `<span class="text-[#787B86] ml-1">L</span> <span class="text-[#D1D4DC]">${formatPrice(targetBar.low)}</span> ` +
          `<span class="text-[#787B86] ml-1">C</span> <span style="color:${closeColor}">${formatPrice(targetBar.close)}</span> ` +
          `<span style="color:${closeColor}" class="ml-1">${chg >= 0 ? '+' : ''}${chg.toFixed(2)} (${chgPct >= 0 ? '+' : ''}${chgPct.toFixed(2)}%)</span> ` +
          `<span class="text-[#787B86] ml-1.5">Δ</span> <span style="color:${deltaColor}">${formatCompactNumber(targetBar.delta, true)}</span>`;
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
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [marketRef, viewportRef]);

  return (
    <section
      aria-label="Main Order Flow Chart"
      className="relative flex flex-col flex-1 min-h-0 bg-[#000000] overflow-hidden"
    >
      {/* TradingView-style legend overlay */}
      <div className="pointer-events-none absolute left-3 right-[112px] top-2 z-10 flex items-center gap-3 text-[12px] overflow-hidden">
        <span className="font-medium text-[#E2E8F0] whitespace-nowrap">{legend}</span>
        <span ref={ohlcReadoutRef} className="font-num text-[11px] whitespace-nowrap" aria-label="Active bar OHLC and delta" />
      </div>
      <div className="absolute right-[82px] bottom-8 z-10 flex gap-1">
        <button
          ref={autoBtnRef}
          type="button"
          onClick={() => { interactionRef.current.manualRange = null; }}
          title="Auto-scale price (Alt+A)"
          style={{ display: 'none' }}
          className="h-6 px-2 rounded bg-[#1A1A1A] border border-[#262626] text-[11px] font-semibold text-[#D1D4DC] hover:bg-[#262626] cursor-pointer"
        >
          AUTO
        </button>
        <button
          ref={realtimeBtnRef}
          type="button"
          onClick={() => { viewportRef.current.rightOffsetBars = 0; }}
          title="Scroll to the most recent bar (End)"
          aria-label="Scroll to the most recent bar"
          style={{ display: 'none' }}
          className="h-6 w-7 rounded bg-[#1A1A1A] border border-[#262626] text-[#D1D4DC] hover:bg-[#262626] cursor-pointer flex items-center justify-center"
        >
          <ChevronsRight className="w-4 h-4" />
        </button>
      </div>
      <button
        type="button"
        onClick={handleResetView}
        title="Reset chart view (Alt+R, double-click chart)"
        aria-label="Reset chart view"
        className="absolute right-[82px] top-2 z-10 p-1 rounded text-[#787B86] hover:text-[#E2E8F0] hover:bg-[#1A1A1A] transition-colors cursor-pointer"
      >
        <RotateCcw className="w-3.5 h-3.5" />
      </button>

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

const isWideMode = (mode: ChartTab) => mode === 'clusters' || mode === 'footprint';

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
  ctx.fillStyle = 'rgba(10, 10, 10, 0.96)';
  ctx.strokeStyle = '#1F1F1F';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(tx, ty, w, h, 6);
  ctx.fill();
  ctx.stroke();

  const rows: Array<[string, string, string]> = [
    ['Time', formatBarTimeIst(bar.openTime) + ' IST', '#9598A1'],
    ['O / C', `${bar.open.toFixed(1)} / ${bar.close.toFixed(1)}`, bar.close >= bar.open ? '#22AB94' : '#F23645'],
    ['H / L', `${bar.high.toFixed(1)} / ${bar.low.toFixed(1)}`, '#F8FAFC'],
    ['Bar Δ', formatCompactNumber(bar.delta, true), bar.delta >= 0 ? '#22AB94' : '#F23645'],
    ['Vol / POC', `${formatCompactNumber(bar.volume)} · ${bar.pocPrice.toFixed(0)}`, '#F59E0B'],
  ];

  ctx.font = '500 10px "JetBrains Mono", monospace';
  ctx.textBaseline = 'middle';
  rows.forEach(([label, val, color], idx) => {
    const ry = ty + 13 + idx * 15;
    ctx.textAlign = 'left';
    ctx.fillStyle = '#787B86';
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
    ctx.strokeStyle = '#2962FF';
    ctx.lineWidth = 1.25;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.moveTo(leftPad, Math.round(y1) + 0.5);
    ctx.lineTo(leftPad + plotW, Math.round(y1) + 0.5);
    ctx.stroke();

    ctx.setLineDash([]);
    ctx.fillStyle = '#2962FF';
    ctx.font = '600 9px "JetBrains Mono", monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'bottom';
    ctx.fillText(`LVL ${formatPrice(d.price1)}`, leftPad + 6, y1 - 3);
  } else if (d.type === 'trendline') {
    ctx.strokeStyle = '#2962FF';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
    ctx.fillStyle = '#2962FF';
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
        r === 0.618 || r === 0.5 ? 'rgba(245, 158, 11, 0.8)' : 'rgba(41, 98, 255, 0.45)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(rx1, Math.round(fy) + 0.5);
      ctx.lineTo(rx1 + rw, Math.round(fy) + 0.5);
      ctx.stroke();
      ctx.fillStyle = '#9598A1';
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

    ctx.fillStyle = isUp ? 'rgba(34, 171, 148, 0.14)' : 'rgba(242, 54, 69, 0.14)';
    ctx.strokeStyle = isUp ? '#22AB94' : '#F23645';
    ctx.lineWidth = 1;
    ctx.fillRect(rx, ry, rw, rh);
    ctx.strokeRect(rx, ry, rw, rh);

    ctx.fillStyle = '#0A0A0A';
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

/** Clusters mode: per bar a Volume column, candle, and Delta column, with stats header above. */
function drawClusterBar(
  ctx: CanvasRenderingContext2D,
  b: FootprintBar,
  prev: FootprintBar | null,
  x: number,
  colW: number,
  step: number,
  priceToY: (p: number) => number,
  cfg: ChartSettings,
) {
  if (b.levels.length === 0) return;
  const usable = colW - 10;
  const candleW = Math.max(3, Math.min(7, colW * 0.06));
  const gap = 2;
  const cellW = Math.max(6, (usable - candleW - gap * 2) / 2);
  const volX = x + 5;
  const candleX = volX + cellW + gap;
  const deltaX = candleX + candleW + gap;

  let maxAbsDelta = 1;
  let lo = Infinity;
  let hi = -Infinity;
  for (const l of b.levels) {
    maxAbsDelta = Math.max(maxAbsDelta, Math.abs(l.delta));
    lo = Math.min(lo, l.price);
    hi = Math.max(hi, l.price);
  }
  const maxVol = Math.max(1, b.maxLevelVol);
  const showText = cellW >= 24;
  const font = cellW >= 40 ? 10 : 8.5;

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const l of b.levels) {
    const yTop = Math.round(priceToY(l.price + step)) + 1;
    const h = Math.round(priceToY(l.price)) - yTop - 1;
    if (h < 1) continue;
    const vInt = l.totalVol / maxVol;
    const dInt = Math.abs(l.delta) / maxAbsDelta;

    // Volume cell: POC highlighted light grey, others tinted by level delta
    ctx.fillStyle = l.isPoc
      ? 'rgba(203, 213, 225, 0.78)'
      : l.delta >= 0
        ? `rgba(34, 171, 148, ${(0.06 + vInt * 0.26).toFixed(3)})`
        : `rgba(242, 54, 69, ${(0.06 + vInt * 0.26).toFixed(3)})`;
    ctx.fillRect(volX, yTop, cellW, h);

    ctx.fillStyle =
      l.delta >= 0
        ? `rgba(34, 171, 148, ${(0.08 + dInt * 0.5).toFixed(3)})`
        : `rgba(242, 54, 69, ${(0.08 + dInt * 0.5).toFixed(3)})`;
    ctx.fillRect(deltaX, yTop, cellW, h);

    if (cfg.showImbalances && l.bidImbalance) {
      ctx.fillStyle = cfg.bearColor;
      ctx.fillRect(volX, yTop, 2, h);
    }
    if (cfg.showImbalances && l.askImbalance) {
      ctx.fillStyle = cfg.bullColor;
      ctx.fillRect(deltaX + cellW - 2, yTop, 2, h);
    }

    if (showText && h >= 11) {
      const cy = yTop + h / 2 + 0.5;
      ctx.font = `600 ${font}px "JetBrains Mono", monospace`;
      ctx.fillStyle = l.isPoc ? '#0A0A0A' : '#E2E8F0';
      ctx.fillText(formatCompactNumber(l.totalVol), volX + cellW / 2, cy);
      ctx.fillStyle = '#F1F5F9';
      ctx.fillText(formatCompactNumber(l.delta), deltaX + cellW / 2, cy);
    }
  }

  // Dotted outline around the bar's traded range
  const boxTop = Math.round(priceToY(hi + step)) + 0.5;
  const boxBot = Math.round(priceToY(lo)) + 0.5;
  ctx.save();
  ctx.setLineDash([2, 2]);
  ctx.strokeStyle = 'rgba(226, 232, 240, 0.5)';
  ctx.lineWidth = 1;
  ctx.strokeRect(Math.round(volX) - 1.5, boxTop, deltaX + cellW - volX + 3, boxBot - boxTop);
  ctx.restore();

  // Candle in the middle slot
  const color = b.close >= b.open ? cfg.bullColor : cfg.bearColor;
  const wickX = Math.round(candleX + candleW / 2) + 0.5;
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(wickX, priceToY(b.high));
  ctx.lineTo(wickX, priceToY(b.low));
  ctx.stroke();
  const yO = priceToY(b.open);
  const yC = priceToY(b.close);
  ctx.fillStyle = color;
  ctx.fillRect(candleX, Math.min(yO, yC), candleW, Math.max(2, Math.abs(yC - yO)));

  // Stats header: Volume / Δ Chg over the volume column, Delta / Cum Δ over the delta column
  if (!cfg.showBarStats || cellW < 26) return;
  const sign = (v: number) => (v >= 0 ? cfg.bullColor : cfg.bearColor);
  const dChg = prev ? b.delta - prev.delta : b.delta;
  const lineH = 12.5;
  const y0 = boxTop - 4 - lineH * 3.5;
  const block = (cx: number, rows: Array<[string, string, string]>) => {
    rows.forEach(([label, value, color], r) => {
      const y = y0 + r * 2 * lineH;
      ctx.font = '500 9px "Inter", sans-serif';
      ctx.fillStyle = '#9598A1';
      ctx.fillText(label, cx, y);
      ctx.font = `700 ${cellW >= 40 ? 10 : 8.5}px "JetBrains Mono", monospace`;
      ctx.fillStyle = color;
      ctx.fillText(value, cx, y + lineH);
    });
  };
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  block(volX + cellW / 2, [
    ['Volume', formatCompactNumber(b.volume), '#F1F5F9'],
    ['Δ Chg', formatCompactNumber(dChg), sign(dChg)],
  ]);
  block(deltaX + cellW / 2, [
    ['Delta', formatCompactNumber(b.delta), sign(b.delta)],
    ['Cum Δ', formatCompactNumber(b.cvd), sign(b.cvd)],
  ]);
}
