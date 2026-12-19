import React, { useState } from 'react';
import {
  Activity,
  BarChart2,
  ChevronRight,
  Grid2x2,
  Layers,
  ListOrdered,
  Settings,
} from 'lucide-react';
import type { ChartTab } from '../types/market';

interface IconRailProps {
  activeTab: ChartTab;
  onSelectTab: (tab: ChartTab) => void;
  onOpenFeedModal: () => void;
  domDepth: number;
  onToggleDomDepth: () => void;
}

export const IconRail: React.FC<IconRailProps> = ({
  activeTab,
  onSelectTab,
  onOpenFeedModal,
  domDepth,
  onToggleDomDepth,
}) => {
  const [pinnedExpanded, setPinnedExpanded] = useState(false);
  const [hovered, setHovered] = useState(false);
  const isExpanded = pinnedExpanded || hovered;

  const navItems: Array<{
    id: string;
    label: string;
    active: boolean;
    icon: React.ReactNode;
    onClick: () => void;
  }> = [
    {
      id: 'footprint',
      label: 'Footprint Chart',
      active: activeTab === 'footprint',
      icon: <Grid2x2 className="w-4 h-4 shrink-0" />,
      onClick: () => onSelectTab('footprint'),
    },
    {
      id: 'orderflow',
      label: 'Order Flow',
      active: activeTab === 'orderflow',
      icon: <Activity className="w-4 h-4 shrink-0" />,
      onClick: () => onSelectTab('orderflow'),
    },
    {
      id: 'liquidity',
      label: 'Liquidity Map',
      active: activeTab === 'liquidity',
      icon: <Layers className="w-4 h-4 shrink-0" />,
      onClick: () => onSelectTab('liquidity'),
    },
    {
      id: 'dom',
      label: `DOM Depth (${domDepth}L)`,
      active: domDepth === 50,
      icon: <ListOrdered className="w-4 h-4 shrink-0" />,
      onClick: onToggleDomDepth,
    },
    {
      id: 'profile',
      label: 'Volume Profile',
      active: false,
      icon: <BarChart2 className="w-4 h-4 shrink-0" />,
      onClick: () => onSelectTab('footprint'),
    },
  ];

  return (
    <div className="relative w-12 shrink-0 h-full z-30">
      <aside
        aria-label="Primary Terminal Navigation"
        onPointerMove={() => {
          if (!hovered) setHovered(true);
        }}
        onPointerLeave={() => setHovered(false)}
        className={`absolute top-0 left-0 h-full flex flex-col justify-between bg-[#070A10] border-r border-[#161F30] transition-[width] duration-150 ease-out overflow-hidden ${
          isExpanded ? 'w-44 shadow-[8px_0_28px_rgba(0,0,0,0.72)]' : 'w-12'
        }`}
      >
        {/* Top Brand Mark + Navigation */}
        <div>
          <div
            className={`h-11 flex items-center border-b border-[#161F30] ${
              isExpanded ? 'px-2.5 gap-2.5' : 'justify-center'
            }`}
          >
            <div className="w-7 h-7 rounded-md bg-cyan-500/10 border border-cyan-500/30 flex items-center justify-center shrink-0">
              <PulseLogoSvg className="w-3.5 h-3.5 text-[#00E5FF]" />
            </div>
            {isExpanded && (
              <span className="text-[13px] font-semibold tracking-tight text-[#F8FAFC] whitespace-nowrap">
                Pulse <span className="text-[#00E5FF]">Trade</span>
              </span>
            )}
          </div>

          {/* Centered 32x32 icon buttons (zero border clipping) */}
          <nav className={`flex flex-col gap-1.5 py-2.5 ${isExpanded ? 'px-2' : 'items-center'}`}>
            {navItems.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={item.onClick}
                title={item.label}
                aria-label={item.label}
                aria-current={item.active ? 'page' : undefined}
                className={`h-8 rounded-md flex items-center transition-colors cursor-pointer whitespace-nowrap ${
                  isExpanded ? 'w-full px-2 gap-2.5 justify-start' : 'w-8 justify-center'
                } ${
                  item.active
                    ? 'bg-cyan-500/10 text-[#00E5FF] border border-cyan-500/30'
                    : 'text-[#64748B] hover:text-[#F8FAFC] hover:bg-[#111827] border border-transparent'
                }`}
              >
                {item.icon}
                {isExpanded && (
                  <span className="text-xs font-medium">{item.label}</span>
                )}
              </button>
            ))}
          </nav>
        </div>

        {/* Bottom Utility Actions */}
        <div
          className={`flex flex-col gap-1.5 py-2 border-t border-[#161F30] ${
            isExpanded ? 'px-2' : 'items-center'
          }`}
        >
          <button
            type="button"
            onClick={onOpenFeedModal}
            title="Stream & Feed Settings"
            aria-label="Stream and Feed Settings"
            className={`h-8 rounded-md flex items-center text-[#64748B] hover:text-[#F8FAFC] hover:bg-[#111827] border border-transparent transition-colors cursor-pointer whitespace-nowrap ${
              isExpanded ? 'w-full px-2 gap-2.5 justify-start' : 'w-8 justify-center'
            }`}
          >
            <Settings className="w-4 h-4 shrink-0" />
            {isExpanded && <span className="text-xs font-medium">Feed Settings</span>}
          </button>

          <button
            type="button"
            onClick={() => setPinnedExpanded((prev) => !prev)}
            title={pinnedExpanded ? 'Collapse Sidebar' : 'Pin Sidebar Open'}
            aria-label={pinnedExpanded ? 'Collapse sidebar' : 'Expand sidebar'}
            aria-expanded={isExpanded}
            className={`h-8 rounded-md flex items-center text-[#64748B] hover:text-[#00E5FF] hover:bg-[#111827] border border-transparent transition-colors cursor-pointer whitespace-nowrap ${
              isExpanded ? 'w-full px-2 gap-2.5 justify-start' : 'w-8 justify-center'
            }`}
          >
            <ChevronRight
              className={`w-4 h-4 shrink-0 transition-transform duration-150 ${
                pinnedExpanded ? 'rotate-180 text-[#00E5FF]' : ''
              }`}
            />
            {isExpanded && (
              <span className="text-[11px] font-medium">
                {pinnedExpanded ? 'Collapse' : 'Pin Rail'}
              </span>
            )}
          </button>
        </div>
      </aside>
    </div>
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
