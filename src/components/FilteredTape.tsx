import React, { useEffect, useRef } from 'react';
import type { MarketSnapshotEvent, TapeFilter, TapePrint } from '../types/market';
import { filterTapePrints, formatIstTime, formatPrice } from '../utils/orderflowMath';

interface FilteredTapeProps {
  marketRef: React.MutableRefObject<MarketSnapshotEvent | null>;
  tapeFilter: TapeFilter;
  onTapeFilterChange: (filter: TapeFilter) => void;
}

const TAPE_FILTERS: Array<{ value: TapeFilter; label: string }> = [
  { value: 0, label: 'All' },
  { value: 250, label: '250+' },
  { value: 500, label: '500+' },
  { value: 1000, label: '1000+' },
];

export const FilteredTape: React.FC<FilteredTapeProps> = ({
  marketRef,
  tapeFilter,
  onTapeFilterChange,
}) => {
  const listRef = useRef<HTMLDivElement | null>(null);
  const countRef = useRef<HTMLSpanElement | null>(null);
  const filterRef = useRef<TapeFilter>(tapeFilter);
  const forceRefreshRef = useRef<boolean>(true);

  useEffect(() => {
    filterRef.current = tapeFilter;
    forceRefreshRef.current = true;
  }, [tapeFilter]);

  useEffect(() => {
    let lastTopId = -1;

    const renderTape = () => {
      const market = marketRef.current;
      if (!market) {
        lastTopId = -1;
        forceRefreshRef.current = true;
        if (countRef.current) countRef.current.textContent = '0';
        if (listRef.current) {
          listRef.current.innerHTML =
            '<div class="h-full flex items-center justify-center text-[11px] text-[#787B86] px-3 text-center">Waiting for market data…</div>';
        }
        return;
      }

      const topId = market.tapeBuffer[0]?.id ?? -1;
      if (!forceRefreshRef.current && topId === lastTopId) {
        return;
      }

      lastTopId = topId;
      forceRefreshRef.current = false;

      const filtered = filterTapePrints(market.tapeBuffer, filterRef.current, 50);

      if (countRef.current) {
        countRef.current.textContent = `${filtered.length}`;
      }

      if (listRef.current) {
        if (filtered.length === 0) {
          listRef.current.innerHTML = `<div class="h-full flex items-center justify-center text-[11px] text-[#787B86] px-3 text-center">Waiting for institutional prints ≥ ${filterRef.current} qty...</div>`;
        } else {
          listRef.current.innerHTML = buildTapeHtml(filtered);
        }
      }
    };

    renderTape();
    const id = window.setInterval(renderTape, 180);
    return () => window.clearInterval(id);
  }, [marketRef, tapeFilter]);

  return (
    <section
      aria-label="Filtered Recent Trades Tape"
      className="flex flex-col flex-1 min-h-0 bg-[#0A0A0A] border border-[#1F1F1F] rounded-lg overflow-hidden"
    >
      {/* Header + Filter Pills */}
      <div className="flex items-center justify-between gap-2 px-2.5 h-9 border-b border-[#1F1F1F] bg-[#0A0A0A] shrink-0">
        <div className="flex items-center gap-1.5 min-w-0">
          <h2 className="text-xs font-semibold text-[#F8FAFC] tracking-tight whitespace-nowrap">
            Tape
          </h2>
          <span
            ref={countRef}
            className="font-num text-[10px] text-[#787B86]"
            aria-label="Matching print count"
          >
            0
          </span>
        </div>

        <div
          className="flex items-center gap-0.5 bg-[#000000] border border-[#1F1F1F] rounded-md p-0.5 shrink-0"
          role="group"
          aria-label="Filter tape by minimum trade size"
        >
          {TAPE_FILTERS.map((f) => (
            <button
              key={f.value}
              type="button"
              onClick={() => onTapeFilterChange(f.value)}
              aria-pressed={tapeFilter === f.value}
              className={`px-1.5 py-0.5 text-[10px] font-num font-medium rounded-[4px] transition-colors cursor-pointer whitespace-nowrap ${
                tapeFilter === f.value
                  ? 'bg-[#2962FF]/15 text-[#2962FF]'
                  : 'text-[#787B86] hover:text-[#D1D4DC]'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {/* Column Headers */}
      <div className="grid grid-cols-[1.05fr_0.75fr_0.55fr_1.15fr] px-2.5 py-1 text-[10px] font-medium text-[#787B86] border-b border-[#1F1F1F] bg-[#000000] shrink-0">
        <span>Price</span>
        <span className="text-right">Qty</span>
        <span className="text-center">Side</span>
        <span className="text-right">Time (ms)</span>
      </div>

      {/* Live Scrolling Prints */}
      <div
        ref={listRef}
        data-testid="tape-list"
        data-filter={tapeFilter}
        className="flex-1 min-h-0 overflow-y-auto terminal-scroll divide-y divide-[#1F1F1F]/45"
      />
    </section>
  );
};

function buildTapeHtml(prints: TapePrint[]): string {
  let html = '';
  for (let i = 0; i < prints.length; i++) {
    const p = prints[i];
    const isBuy = p.side === 'BUY';
    const priceColor = isBuy ? '#22AB94' : '#F23645';
    const isLarge = p.qty >= 500;
    const rowStyle = isLarge
      ? isBuy
        ? 'background:rgba(34, 171, 148, 0.14);box-shadow:inset 2px 0 0 #22AB94;'
        : 'background:rgba(242, 54, 69, 0.14);box-shadow:inset 2px 0 0 #F23645;'
      : 'background:transparent;';
    const qtyClass = isLarge ? 'font-bold text-[#F8FAFC]' : 'text-[#D1D4DC]';

    html +=
      `<div class="grid grid-cols-[1.05fr_0.75fr_0.55fr_1.15fr] items-center px-2.5 h-[20px] font-num text-[10.5px]" style="${rowStyle}" data-qty="${p.qty}">` +
      `<span class="font-medium" style="color:${priceColor}">${formatPrice(p.price)}</span>` +
      `<span class="text-right ${qtyClass}">${p.qty.toLocaleString('en-US')}</span>` +
      `<span class="text-center text-[10px] font-semibold" style="color:${priceColor}">${isBuy ? 'BUY' : 'SELL'}</span>` +
      `<span class="text-right text-[#9598A1]">${formatIstTime(p.timestamp, true)}</span>` +
      `</div>`;
  }
  return html;
}
