import React from 'react';
import { X } from 'lucide-react';
import type { ChartSettings } from '../types/market';

interface ChartSettingsModalProps {
  open: boolean;
  onClose: () => void;
  settings: ChartSettings;
  onChange: (next: ChartSettings) => void;
  onReset: () => void;
  onOpenFeed: () => void;
}

const SHORTCUTS: Array<[string, string]> = [
  ['Drag chart', 'Pan time & price'],
  ['Drag price / time axis', 'Scale'],
  ['Wheel · ↑ ↓ · + −', 'Zoom'],
  ['← →  (Shift = faster)', 'Scroll bars'],
  ['End / Home', 'Latest / first bar'],
  ['Alt+R · double-click', 'Reset chart'],
  ['Alt+A · dbl-click price axis', 'Auto-scale'],
  ['Alt+T / H / F / M', 'Trend / Horizontal / Fib / Measure'],
  ['Esc', 'Crosshair'],
  ['Ctrl/⌘+Z · Delete', 'Remove last drawing'],
];

const TOGGLES: Array<{ key: keyof ChartSettings; label: string; hint: string }> = [
  { key: 'showBarStats', label: 'Bar statistics', hint: 'Volume, Δ Chg, Delta and Cum Δ above each cluster' },
  { key: 'showImbalances', label: 'Diagonal imbalances', hint: 'Edge markers where bid/ask exceed the imbalance ratio' },
  { key: 'showVwap', label: 'VWAP', hint: 'Session volume-weighted average price line' },
  { key: 'showLiquidityZones', label: 'Absorption zones', hint: 'Shaded bid/ask liquidity zones' },
  { key: 'showCrosshairTooltip', label: 'Crosshair tooltip', hint: 'Bar details next to the cursor' },
];

export const ChartSettingsModal: React.FC<ChartSettingsModalProps> = ({
  open,
  onClose,
  settings,
  onChange,
  onReset,
  onOpenFeed,
}) => {
  if (!open) return null;
  const set = <K extends keyof ChartSettings>(key: K, value: ChartSettings[K]) =>
    onChange({ ...settings, [key]: value });

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
      role="dialog"
      aria-modal="true"
      aria-label="Chart settings"
      onKeyDown={(e) => e.key === 'Escape' && onClose()}
    >
      <div className="w-[440px] max-w-[92vw] max-h-[90vh] overflow-y-auto rounded-lg border border-[#1F1F1F] bg-[#111111] shadow-2xl">
        <div className="flex items-center justify-between h-12 px-4 border-b border-[#1F1F1F]">
          <h2 className="text-[14px] font-semibold text-[#D1D4DC]">Chart settings</h2>
          <button
            type="button"
            onClick={onClose}
            autoFocus
            aria-label="Close"
            className="p-1 rounded text-[#787B86] hover:bg-[#1F1F1F] hover:text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-1">
          {TOGGLES.map((t) => (
            <label
              key={t.key}
              className="flex items-center justify-between gap-4 rounded px-2 py-2 hover:bg-[#1A1A1A] cursor-pointer"
            >
              <span>
                <span className="block text-[13px] text-[#D1D4DC]">{t.label}</span>
                <span className="block text-[11px] text-[#787B86]">{t.hint}</span>
              </span>
              <input
                type="checkbox"
                checked={settings[t.key] as boolean}
                onChange={(e) => set(t.key, e.target.checked as never)}
                className="w-4 h-4 accent-[#2962FF] cursor-pointer"
              />
            </label>
          ))}

          <div className="flex items-center gap-6 px-2 pt-3">
            {(['bullColor', 'bearColor'] as const).map((key) => (
              <label key={key} className="flex items-center gap-2 text-[13px] text-[#D1D4DC] cursor-pointer">
                <input
                  type="color"
                  value={settings[key]}
                  onChange={(e) => set(key, e.target.value)}
                  className="w-7 h-7 rounded border border-[#1F1F1F] bg-transparent cursor-pointer"
                />
                {key === 'bullColor' ? 'Up candles' : 'Down candles'}
              </label>
            ))}
          </div>
        </div>

        <div className="px-4 pb-3">
          <h3 className="px-2 pb-1 text-[11px] font-semibold uppercase tracking-wide text-[#787B86]">Shortcuts</h3>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 px-2 text-[12px]">
            {SHORTCUTS.map(([keys, action]) => (
              <React.Fragment key={keys}>
                <dt className="font-num text-[#D1D4DC]">{keys}</dt>
                <dd className="text-[#787B86]">{action}</dd>
              </React.Fragment>
            ))}
          </dl>
        </div>

        <div className="flex items-center justify-between px-4 h-14 border-t border-[#1F1F1F]">
          <button
            type="button"
            onClick={onOpenFeed}
            className="text-[12px] text-[#2962FF] hover:underline cursor-pointer"
          >
            Data feed (Angel One)…
          </button>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={onReset}
              className="h-8 px-3 rounded border border-[#1F1F1F] text-[12px] text-[#D1D4DC] hover:bg-[#1F1F1F] cursor-pointer"
            >
              Reset
            </button>
            <button
              type="button"
              onClick={onClose}
              className="h-8 px-4 rounded bg-[#2962FF] text-[12px] font-semibold text-white hover:bg-[#1E53E5] cursor-pointer"
            >
              Done
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
