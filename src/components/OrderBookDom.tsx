import React, { useEffect, useRef } from 'react';
import type { DomLevel, MarketSnapshotEvent } from '../types/market';
import { formatPrice } from '../utils/orderflowMath';

interface OrderBookDomProps {
  marketRef: React.MutableRefObject<MarketSnapshotEvent | null>;
  domDepth: number;
  provider?: string;
  onDomDepthChange: (depth: number) => void;
}

export const OrderBookDom: React.FC<OrderBookDomProps> = ({
  marketRef,
  domDepth,
  provider = 'angel_one',
  onDomDepthChange,
}) => {
  const isAngel = provider !== 'fyers';
  const effectiveDepth = isAngel ? 5 : domDepth;
  const askBodyRef = useRef<HTMLDivElement | null>(null);
  const bidBodyRef = useRef<HTMLDivElement | null>(null);
  const ltpRef = useRef<HTMLSpanElement | null>(null);
  const spreadRef = useRef<HTMLSpanElement | null>(null);
  const bidPressureBarRef = useRef<HTMLDivElement | null>(null);
  const askPressureBarRef = useRef<HTMLDivElement | null>(null);
  const bidPressurePctRef = useRef<HTMLSpanElement | null>(null);
  const askPressurePctRef = useRef<HTMLSpanElement | null>(null);

  useEffect(() => {
    let lastTs = -1;

    const renderDom = () => {
      const market = marketRef.current;
      if (!market) {
        lastTs = -1;
        if (askBodyRef.current) askBodyRef.current.replaceChildren();
        if (bidBodyRef.current) bidBodyRef.current.replaceChildren();
        if (ltpRef.current) ltpRef.current.textContent = '--';
        if (spreadRef.current) spreadRef.current.textContent = 'Spread --';
        if (bidPressurePctRef.current) bidPressurePctRef.current.textContent = 'Bid --';
        if (askPressurePctRef.current) askPressurePctRef.current.textContent = 'Ask --';
        if (bidPressureBarRef.current) bidPressureBarRef.current.style.width = '0%';
        if (askPressureBarRef.current) askPressureBarRef.current.style.width = '0%';
        return;
      }
      if (market.timestamp === lastTs) return;
      lastTs = market.timestamp;

      const { dom, stats } = market;
      const visibleAsks = dom.asks; // index 0 = Best Ask (anchored right above Spread via flex-col-reverse)
      const visibleBids = dom.bids; // index 0 = Best Bid (anchored right below Spread)

      const maxQty = Math.max(
        1,
        ...visibleAsks.slice(0, 12).map((r) => r.qty),
        ...visibleBids.slice(0, 12).map((r) => r.qty),
      );

      if (askBodyRef.current) {
        askBodyRef.current.innerHTML = buildDomRowsHtml(visibleAsks, 'ASK', maxQty);
      }
      if (bidBodyRef.current) {
        bidBodyRef.current.innerHTML = buildDomRowsHtml(visibleBids, 'BID', maxQty);
      }

      if (ltpRef.current) {
        if (dom.ltp > 0) {
          const isUp = stats.pointChange >= 0;
          ltpRef.current.textContent = `${formatPrice(dom.ltp)} ${isUp ? '▲' : '▼'}`;
          ltpRef.current.style.color = isUp ? '#22AB94' : '#F23645';
        } else {
          ltpRef.current.textContent = '--';
          ltpRef.current.style.color = '#9598A1';
        }
      }
      if (spreadRef.current) {
        spreadRef.current.textContent = dom.spread > 0 ? `Spread ${dom.spread.toFixed(2)}` : 'Spread --';
      }

      const totalDepth = dom.totalBidQty + dom.totalAskQty;
      if (totalDepth <= 0) {
        if (bidPressurePctRef.current) bidPressurePctRef.current.textContent = 'Bid --';
        if (askPressurePctRef.current) askPressurePctRef.current.textContent = 'Ask --';
        if (bidPressureBarRef.current) bidPressureBarRef.current.style.width = '0%';
        if (askPressureBarRef.current) askPressureBarRef.current.style.width = '0%';
        return;
      }
      const bidPct = (dom.totalBidQty / totalDepth) * 100;
      const askPct = 100 - bidPct;

      if (bidPressureBarRef.current) {
        bidPressureBarRef.current.style.width = `${bidPct.toFixed(1)}%`;
      }
      if (askPressureBarRef.current) {
        askPressureBarRef.current.style.width = `${askPct.toFixed(1)}%`;
      }
      if (bidPressurePctRef.current) {
        bidPressurePctRef.current.textContent = `Bid ${bidPct.toFixed(1)}%`;
      }
      if (askPressurePctRef.current) {
        askPressurePctRef.current.textContent = `Ask ${askPct.toFixed(1)}%`;
      }
    };

    renderDom();
    const id = window.setInterval(renderDom, 220);
    return () => window.clearInterval(id);
  }, [marketRef]);

  return (
    <section
      aria-label="Order Book Depth of Market"
      className="flex flex-col flex-[1.35] min-h-0 bg-[#0A0A0A] border border-[#1F1F1F] rounded-lg overflow-hidden"
    >
      {/* Header */}
      <div className="flex items-center justify-between px-3 h-9 border-b border-[#1F1F1F] bg-[#0A0A0A] shrink-0">
        <h2 className="text-xs font-semibold text-[#F8FAFC] tracking-tight whitespace-nowrap">
          Order Book <span className="text-[#787B86] font-normal">(DOM)</span>
        </h2>
        {isAngel ? (
          <span
            title="Angel One WebSocket 2.0 SnapQuote provides Best 5 bid/ask depth levels."
            className="px-1.5 py-0.5 text-[10px] font-num font-semibold rounded-[4px] bg-[#2962FF]/15 text-[#2962FF] border border-[#2962FF]/30 cursor-help"
          >
            5L
          </span>
        ) : (
          <div
            className="flex items-center bg-[#000000] border border-[#1F1F1F] rounded-md p-0.5"
            role="group"
            aria-label="Order Book Depth Levels"
          >
            {[20, 50].map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => onDomDepthChange(d)}
                aria-pressed={domDepth === d}
                className={`px-1.5 py-0.5 text-[10px] font-num font-medium rounded-[4px] transition-colors cursor-pointer ${
                  domDepth === d
                    ? 'bg-[#2962FF]/15 text-[#2962FF]'
                    : 'text-[#787B86] hover:text-[#D1D4DC]'
                }`}
              >
                {d}L
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Column Headers */}
      <div className="grid grid-cols-[1.15fr_0.85fr_0.65fr_0.95fr] px-2.5 py-1 text-[10px] font-medium text-[#787B86] border-b border-[#1F1F1F] shrink-0 bg-[#000000]">
        <span>Price</span>
        <span className="text-right">Qty</span>
        <span className="text-right">Orders</span>
        <span className="text-right">Total</span>
      </div>

      {/* Ask Ladder */}
      <div
        ref={askBodyRef}
        data-testid="dom-asks"
        className="flex-1 min-h-0 overflow-y-auto terminal-scroll flex flex-col-reverse"
      />

      {/* Centered Live LTP + Spread Banner */}
      <div className="flex items-center justify-between px-3 py-1.5 bg-[#000000] border-y border-[#1F1F1F] shrink-0">
        <span
          ref={ltpRef}
          data-testid="dom-ltp"
          className="font-num text-[14px] font-bold text-[#22AB94]"
        >
          --
        </span>
        <span ref={spreadRef} className="font-num text-[10.5px] text-[#9598A1]">
          Spread --
        </span>
      </div>

      {/* Bid Ladder */}
      <div
        ref={bidBodyRef}
        data-testid="dom-bids"
        className="flex-1 min-h-0 overflow-y-auto terminal-scroll flex flex-col"
      />

      {/* Bottom Buy vs Sell Depth Pressure Bar */}
      <div className="px-3 py-2 border-t border-[#1F1F1F] bg-[#0A0A0A] shrink-0">
        <div className="flex items-center justify-between font-num text-[10px] mb-1">
          <span ref={bidPressurePctRef} className="text-[#22AB94] font-medium">
            Bid --
          </span>
          <span className="text-[#787B86] font-sans text-[9.5px]">
            {effectiveDepth}L Depth Pressure
          </span>
          <span ref={askPressurePctRef} className="text-[#F23645] font-medium">
            Ask --
          </span>
        </div>
        <div className="h-[5px] w-full rounded-full bg-[#1F1F1F] overflow-hidden flex">
          <div ref={bidPressureBarRef} className="h-full bg-[#22AB94]" style={{ width: '0%' }} />
          <div ref={askPressureBarRef} className="h-full bg-[#F23645]" style={{ width: '0%' }} />
        </div>
      </div>
    </section>
  );
};

function buildDomRowsHtml(
  levels: DomLevel[],
  side: 'ASK' | 'BID',
  maxQty: number,
): string {
  const isAsk = side === 'ASK';
  const barColor = isAsk ? 'rgba(242, 54, 69, 0.14)' : 'rgba(34, 171, 148, 0.14)';
  const priceColor = isAsk ? '#F23645' : '#22AB94';

  let html = '';
  for (let i = 0; i < levels.length; i++) {
    const row = levels[i];
    const pct = Math.min(100, (row.qty / maxQty) * 100);
    const isBest = i === 0;
    const bestBg = isBest
      ? isAsk
        ? 'background:rgba(242, 54, 69,0.08);box-shadow:inset 2px 0 0 #F23645;'
        : 'background:rgba(34, 171, 148,0.08);box-shadow:inset 2px 0 0 #22AB94;'
      : '';
    const priceWeight = isBest ? 'font-bold' : 'font-medium';
    const qtyColor = isBest ? 'text-[#F8FAFC] font-semibold' : 'text-[#D1D4DC]';

    html +=
      `<div class="relative shrink-0 grid grid-cols-[1.15fr_0.85fr_0.65fr_0.95fr] items-center px-2.5 h-[20px] font-num text-[11px] hover:bg-white/[0.03]" style="${bestBg}">` +
      `<div class="absolute top-[1px] bottom-[1px] right-0 pointer-events-none" style="width:${pct.toFixed(1)}%;background:${barColor}"></div>` +
      `<span class="relative z-10 ${priceWeight}" style="color:${priceColor}">${formatPrice(row.price)}</span>` +
      `<span class="relative z-10 text-right ${qtyColor}">${row.qty.toLocaleString('en-US')}</span>` +
      `<span class="relative z-10 text-right text-[#9598A1]">${row.orders}</span>` +
      `<span class="relative z-10 text-right text-[#D1D4DC]">${row.total.toLocaleString('en-US')}</span>` +
      `</div>`;
  }
  return html;
}
