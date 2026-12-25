import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, Radio, RefreshCw, X, XCircle } from 'lucide-react';
import { API_BASE } from '../services/liveFeed';
import type { FeedMode } from '../types/market';

type ReplaySpeed = 1 | 5 | 10 | 20;

interface ReplaySession {
  sessionDate: string;
  symbol: string;
  tickCount: number;
  firstTs: number;
  lastTs: number;
}

interface ActiveReplay {
  sessionDate: string;
  speed: ReplaySpeed;
  paused: boolean;
}

interface FeedConfigResponse {
  provider: string;
  angelConfigured: boolean;
  angelApiKeySet: boolean;
  angelClientCodeSet: boolean;
  angelPasswordSet: boolean;
  angelTotpSecretSet: boolean;
  missingAngelVars?: string[];
  oauthConfigured: boolean;
  resolvedSymbol: string | null;
  lotSize: number | null;
  sessionDate: string | null;
  isEstimatedDelta: boolean;
  marketOpen: boolean;
  mode: FeedMode;
  connected: boolean;
  lastError: string | null;
  replaySessions: ReplaySession[];
  activeReplay: ActiveReplay | null;
}

interface FeedSettingsModalProps {
  open: boolean;
  onClose: () => void;
  backendOnline: boolean;
  provider: string;
  feedMode: FeedMode;
  resolvedSymbol: string | null;
  lotSize: number | null;
  sessionDate: string | null;
  lastError: string | null;
  onReconnectAngel: () => Promise<void>;
  onConnectFyers: () => void;
  onDisconnectFyers: () => Promise<void>;
}

const controlClass =
  'h-10 rounded border border-[#1F1F1F] bg-[#000000] px-3 text-sm text-[#F8FAFC] focus:border-[#2962FF] focus:outline-none';

export const FeedSettingsModal: React.FC<FeedSettingsModalProps> = ({
  open,
  onClose,
  backendOnline,
  provider,
  feedMode,
  resolvedSymbol,
  lotSize,
  sessionDate,
  lastError,
  onReconnectAngel,
  onConnectFyers,
  onDisconnectFyers,
}) => {
  const [config, setConfig] = useState<FeedConfigResponse | null>(null);
  const [sessions, setSessions] = useState<ReplaySession[]>([]);
  const [activeReplay, setActiveReplay] = useState<ActiveReplay | null>(null);
  const [sessionDateInput, setSessionDateInput] = useState('');
  const [speed, setSpeed] = useState<ReplaySpeed>(1);
  const [busy, setBusy] = useState(false);
  const [statusNote, setStatusNote] = useState<string | null>(null);

  const refreshConfig = useCallback(async () => {
    try {
      const response = await fetch(`${API_BASE}/api/config/feed`);
      if (!response.ok) throw new Error(`Backend returned HTTP ${response.status}`);
      const data = (await response.json()) as FeedConfigResponse;
      setConfig(data);
      setSessions(data.replaySessions ?? []);
      setActiveReplay(data.activeReplay ?? null);
      setSessionDateInput((current) =>
        (data.replaySessions ?? []).some((session) => session.sessionDate === current)
          ? current
          : (data.activeReplay?.sessionDate ?? data.replaySessions?.[0]?.sessionDate ?? ''),
      );
      if (data.activeReplay) setSpeed(data.activeReplay.speed);
    } catch (error) {
      setStatusNote(error instanceof Error ? error.message : 'Could not load feed settings.');
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setStatusNote(null);
    void refreshConfig();
    const timer = window.setInterval(() => void refreshConfig(), 2000);
    return () => window.clearInterval(timer);
  }, [open, refreshConfig]);

  const sendReplayCommand = async (path: string, body?: object) => {
    setBusy(true);
    setStatusNote(null);
    try {
      const response = await fetch(`${API_BASE}/api/replay/${path}`, {
        method: 'POST',
        ...(body
          ? {
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(body),
            }
          : {}),
      });
      const result = (await response.json()) as { error?: string; tickCount?: number };
      if (!response.ok) throw new Error(result.error ?? `Backend returned HTTP ${response.status}`);
      setStatusNote(
        result.tickCount === undefined
          ? 'Replay control updated.'
          : `Replay started with ${result.tickCount.toLocaleString()} recorded ticks.`,
      );
      await refreshConfig();
    } catch (error) {
      setStatusNote(error instanceof Error ? error.message : 'Could not update replay.');
    } finally {
      setBusy(false);
    }
  };

  const handleReconnect = async () => {
    setBusy(true);
    setStatusNote(null);
    try {
      await onReconnectAngel();
      setStatusNote('Triggered Angel One TOTP re-authentication.');
      await refreshConfig();
    } catch (error) {
      setStatusNote(error instanceof Error ? error.message : 'Could not reconnect Angel One.');
    } finally {
      setBusy(false);
    }
  };

  if (!open) return null;

  const isAngel = (config?.provider ?? provider) !== 'fyers';
  const replayActive = activeReplay !== null;
  const replayPlaying = replayActive && !activeReplay.paused;
  const effectiveError = lastError ?? config?.lastError ?? null;
  const displaySymbol = config?.resolvedSymbol ?? resolvedSymbol ?? '--';
  const displayLotSize = config?.lotSize ?? lotSize;
  const displaySessionDate = config?.sessionDate ?? sessionDate;

  const statusRows = [
    { label: 'ANGEL_API_KEY', set: config?.angelApiKeySet ?? false },
    { label: 'ANGEL_CLIENT_CODE', set: config?.angelClientCodeSet ?? false },
    { label: 'ANGEL_PASSWORD', set: config?.angelPasswordSet ?? false },
    { label: 'ANGEL_TOTP_SECRET', set: config?.angelTotpSecretSet ?? false },
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 px-4 py-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="feed-settings-title"
    >
      <div className="flex max-h-full w-full max-w-xl flex-col overflow-hidden rounded-lg border border-[#1F1F1F] bg-[#0A0A0A]">
        <div className="flex shrink-0 items-center justify-between border-b border-[#1F1F1F] px-5 py-4">
          <div className="flex items-center gap-2.5">
            <Radio className="h-4 w-4 text-[#2962FF]" />
            <h2 id="feed-settings-title" className="text-base font-semibold text-[#F8FAFC]">
              Market Feed Configuration
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close feed settings"
            className="rounded p-1 text-[#9598A1] hover:text-[#F8FAFC] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-5 overflow-y-auto p-5">
          {/* Backend Status Banner */}
          <div
            className={`flex items-center justify-between rounded border px-3 py-2 text-sm ${
              backendOnline
                ? 'border-emerald-900 bg-emerald-950/30 text-emerald-300'
                : 'border-rose-900 bg-rose-950/30 text-rose-300'
            }`}
            role="status"
          >
            <span>{backendOnline ? 'Rust Backend Online' : 'Backend Not Running'}</span>
            <span className="font-num text-xs font-semibold">
              {feedMode === 'REPLAY_PAUSED' ? 'REPLAY · PAUSED' : feedMode}
            </span>
          </div>

          {effectiveError && (
            <div
              className="rounded border border-rose-900/80 bg-rose-950/30 px-3 py-2 text-sm text-rose-200"
              role="alert"
            >
              {effectiveError}
            </div>
          )}

          {/* Primary Provider: Angel One SmartAPI */}
          <section aria-labelledby="angel-connect-title" className="space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 id="angel-connect-title" className="text-sm font-semibold text-[#F8FAFC]">
                  Angel One SmartAPI (TOTP • 5L Depth)
                </h3>
                <p className="mt-1 text-xs text-[#9598A1]">
                  Credentials remain strictly inside <code>backend/.env</code>. Only boolean presence flags are sent to the UI.
                </p>
              </div>
              <span className="shrink-0 rounded border border-[#2962FF]/30 bg-[#2962FF]/10 px-2 py-0.5 text-[10.5px] font-num font-semibold text-[#2962FF]">
                {config?.marketOpen ? 'NSE LIVE' : 'NSE CLOSED'}
              </span>
            </div>

            {/* Resolved Contract & Mode Grid */}
            <div className="grid grid-cols-3 gap-2 rounded border border-[#1F1F1F] bg-[#000000] p-3 text-xs">
              <div>
                <div className="text-[#787B86]">Contract</div>
                <div className="mt-0.5 font-num font-semibold text-[#F8FAFC] truncate">
                  {displaySymbol.replace(/^NFO:/, '')}
                </div>
              </div>
              <div>
                <div className="text-[#787B86]">Lot Size</div>
                <div className="mt-0.5 font-num font-semibold text-[#F8FAFC]">
                  {displayLotSize ? displayLotSize : '--'}
                </div>
              </div>
              <div>
                <div className="text-[#787B86]">Session Date</div>
                <div className="mt-0.5 font-num font-semibold text-[#F8FAFC]">
                  {displaySessionDate ?? '--'}
                </div>
              </div>
            </div>

            {/* Masked Credential Checklist */}
            <div className="grid grid-cols-2 gap-2">
              {statusRows.map((row) => (
                <div
                  key={row.label}
                  className="flex items-center justify-between rounded border border-[#1F1F1F] bg-[#000000] px-2.5 py-1.5 text-xs"
                >
                  <code className="text-[#D1D4DC]">{row.label}</code>
                  <span
                    className={`inline-flex items-center gap-1 font-medium ${
                      row.set ? 'text-emerald-400' : 'text-rose-400'
                    }`}
                  >
                    {row.set ? (
                      <>
                        <CheckCircle2 className="h-3.5 w-3.5" /> Configured
                      </>
                    ) : (
                      <>
                        <XCircle className="h-3.5 w-3.5" /> Missing
                      </>
                    )}
                  </span>
                </div>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => void handleReconnect()}
                disabled={!backendOnline || busy || !(config?.angelConfigured ?? false)}
                className="inline-flex h-9 items-center gap-1.5 rounded bg-[#2962FF] px-4 text-sm font-semibold text-[#000000] disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} />
                Reconnect Angel One
              </button>
              <span className="text-xs text-[#9598A1]">
                {feedMode === 'LIVE'
                  ? 'Streaming live SnapQuote (5L depth) via WebSocket 2.0'
                  : feedMode === 'HISTORY'
                    ? 'Hydrated with real 1m historical candles (candle-estimated delta)'
                    : feedMode === 'AUTH_REQUIRED'
                      ? 'Configure missing credentials in backend/.env'
                      : 'Ready to authenticate via automated TOTP'}
              </span>
            </div>
          </section>

          {/* SQLite Market Replay */}
          <section className="space-y-3 border-t border-[#1F1F1F] pt-4" aria-labelledby="replay-title">
            <div>
              <h3 id="replay-title" className="text-sm font-semibold text-[#F8FAFC]">
                SQLite Market Replay
              </h3>
              <p className="mt-1 text-xs text-[#9598A1]">
                {sessions.length
                  ? 'Play a recorded NIFTY Futures session from backend/pulse.db at the selected speed.'
                  : 'No recorded tick sessions exist in backend/pulse.db yet. Sessions record automatically during live market hours.'}
              </p>
            </div>
            <div className="grid grid-cols-[minmax(0,1fr)_100px] gap-2">
              <label className="sr-only" htmlFor="replay-session">
                Replay session date
              </label>
              <select
                id="replay-session"
                value={sessionDateInput}
                onChange={(event) => setSessionDateInput(event.target.value)}
                className={`${controlClass} min-w-0`}
                disabled={!backendOnline || sessions.length === 0 || busy}
              >
                {sessions.length === 0 && <option value="">No recorded sessions</option>}
                {sessions.map((session) => (
                  <option key={`${session.sessionDate}-${session.symbol}`} value={session.sessionDate}>
                    {session.sessionDate} · {session.symbol} · {session.tickCount.toLocaleString()} ticks
                  </option>
                ))}
              </select>
              <label className="sr-only" htmlFor="replay-speed">
                Replay speed
              </label>
              <select
                id="replay-speed"
                value={speed}
                onChange={(event) => setSpeed(Number(event.target.value) as ReplaySpeed)}
                className={controlClass}
                disabled={!backendOnline || busy}
              >
                {[1, 5, 10, 20].map((value) => (
                  <option key={value} value={value}>
                    {value}x
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-wrap gap-2">
              {replayActive ? (
                <>
                  <button
                    type="button"
                    onClick={() => void sendReplayCommand(replayPlaying ? 'pause' : 'resume')}
                    disabled={!backendOnline || busy}
                    className="h-9 rounded border border-[#5D606B] px-3 text-sm text-[#F8FAFC] disabled:opacity-50 cursor-pointer"
                  >
                    {replayPlaying ? 'Pause' : 'Play'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void sendReplayCommand('start', { sessionDate: sessionDateInput, speed })}
                    disabled={!backendOnline || busy}
                    className="h-9 rounded border border-[#5D606B] px-3 text-sm text-[#F8FAFC] disabled:opacity-50 cursor-pointer"
                  >
                    Restart
                  </button>
                  <button
                    type="button"
                    onClick={() => void sendReplayCommand('stop')}
                    disabled={!backendOnline || busy}
                    className="h-9 rounded border border-[#5D606B] px-3 text-sm text-[#F8FAFC] disabled:opacity-50 cursor-pointer"
                  >
                    Stop
                  </button>
                  <span className="self-center text-xs text-[#9598A1]">
                    {activeReplay.sessionDate} at {activeReplay.speed}x
                  </span>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => void sendReplayCommand('start', { sessionDate: sessionDateInput, speed })}
                  disabled={!backendOnline || !sessionDateInput || sessions.length === 0 || busy}
                  className="h-9 rounded border border-[#5D606B] px-3 text-sm text-[#F8FAFC] disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
                >
                  Start Replay
                </button>
              )}
            </div>
          </section>

          {/* Optional FYERS Fallback */}
          {!isAngel && (
            <section className="space-y-2 border-t border-[#1F1F1F] pt-4">
              <h3 className="text-sm font-semibold text-[#F8FAFC]">FYERS OAuth Fallback</h3>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={onConnectFyers}
                  disabled={!backendOnline || !(config?.oauthConfigured ?? false) || busy}
                  className="h-9 rounded bg-[#2962FF] px-3 text-sm font-semibold text-[#000000] disabled:opacity-50 cursor-pointer"
                >
                  Connect FYERS
                </button>
                {feedMode === 'LIVE' && (
                  <button
                    type="button"
                    onClick={() => void onDisconnectFyers()}
                    disabled={busy}
                    className="h-9 rounded border border-[#5D606B] px-3 text-sm text-[#D1D4DC] cursor-pointer"
                  >
                    Disconnect
                  </button>
                )}
              </div>
            </section>
          )}

          {statusNote && (
            <p className="text-xs text-[#D1D4DC]" role="status">
              {statusNote}
            </p>
          )}

          <div className="flex justify-end border-t border-[#1F1F1F] pt-3">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 text-sm text-[#9598A1] hover:text-[#F8FAFC] cursor-pointer"
            >
              Close
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
