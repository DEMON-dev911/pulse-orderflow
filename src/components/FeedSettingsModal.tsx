import React, { useCallback, useEffect, useState } from 'react';
import { Radio, X } from 'lucide-react';

type FeedMode =
  | 'LIVE'
  | 'REPLAY'
  | 'REPLAY_PAUSED'
  | 'STANDBY'
  | 'OFFLINE'
  | 'CONNECTING';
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
  oauthConfigured: boolean;
  replaySessions: ReplaySession[];
  activeReplay: ActiveReplay | null;
}

interface FeedSettingsModalProps {
  open: boolean;
  onClose: () => void;
  backendOnline: boolean;
  feedMode: FeedMode;
  lastError: string | null;
  onConnectFyers: () => void;
  onDisconnectFyers: () => Promise<void>;
}

const API_BASE = 'http://127.0.0.1:8080';
const controlClass =
  'h-10 rounded border border-[#263247] bg-[#05070B] px-3 text-sm text-[#F8FAFC] focus:border-[#00E5FF] focus:outline-none';

export const FeedSettingsModal: React.FC<FeedSettingsModalProps> = ({
  open,
  onClose,
  backendOnline,
  feedMode,
  lastError,
  onConnectFyers,
  onDisconnectFyers,
}) => {
  const [oauthConfigured, setOauthConfigured] = useState(false);
  const [sessions, setSessions] = useState<ReplaySession[]>([]);
  const [activeReplay, setActiveReplay] = useState<ActiveReplay | null>(null);
  const [sessionDate, setSessionDate] = useState('');
  const [speed, setSpeed] = useState<ReplaySpeed>(1);
  const [busy, setBusy] = useState(false);
  const [statusNote, setStatusNote] = useState<string | null>(null);

  const refreshConfig = useCallback(async () => {
    try {
      const response = await fetch(`${API_BASE}/api/config/feed`);
      if (!response.ok) throw new Error(`Backend returned HTTP ${response.status}`);
      const config = (await response.json()) as FeedConfigResponse;
      setOauthConfigured(config.oauthConfigured);
      setSessions(config.replaySessions);
      setActiveReplay(config.activeReplay);
      setSessionDate((current) =>
        config.replaySessions.some((session) => session.sessionDate === current)
          ? current
          : (config.activeReplay?.sessionDate ?? config.replaySessions[0]?.sessionDate ?? ''),
      );
      if (config.activeReplay) setSpeed(config.activeReplay.speed);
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

  if (!open) return null;

  const replayActive = activeReplay !== null;
  const replayPlaying = replayActive && !activeReplay.paused;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 px-4 py-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="feed-settings-title"
    >
      <div className="flex max-h-full w-full max-w-xl flex-col overflow-hidden rounded-lg border border-[#263247] bg-[#0A0E16]">
        <div className="flex shrink-0 items-center justify-between border-b border-[#161F30] px-5 py-4">
          <div className="flex items-center gap-2.5">
            <Radio className="h-4 w-4 text-[#00E5FF]" />
            <h2 id="feed-settings-title" className="text-base font-semibold text-[#F8FAFC]">
              Market Feed
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close feed settings"
            className="rounded p-1 text-[#94A3B8] hover:text-[#F8FAFC]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-5 overflow-y-auto p-5">
          <div
            className={`flex items-center justify-between rounded border px-3 py-2 text-sm ${
              backendOnline
                ? 'border-emerald-900 bg-emerald-950/30 text-emerald-300'
                : 'border-rose-900 bg-rose-950/30 text-rose-300'
            }`}
            role="status"
          >
            <span>{backendOnline ? 'Backend Online :8080' : 'Backend Not Running'}</span>
            <span className="font-num text-xs">
              {feedMode === 'REPLAY_PAUSED' ? 'REPLAY · PAUSED' : feedMode}
            </span>
          </div>

          {lastError && (
            <div
              className="rounded border border-rose-900/80 bg-rose-950/30 px-3 py-2 text-sm text-rose-200"
              role="alert"
            >
              {lastError}
            </div>
          )}

          <section aria-labelledby="fyers-connect-title" className="space-y-3">
            <div>
              <h3 id="fyers-connect-title" className="text-sm font-semibold text-[#F8FAFC]">
                Connect to live market data
              </h3>
              <p className="mt-1 text-sm text-[#94A3B8]">
                Authorize securely on FYERS. Pulse Trade never asks for or displays your API secret or access token.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={onConnectFyers}
                disabled={!backendOnline || !oauthConfigured || busy}
                className="h-10 rounded bg-[#00E5FF] px-4 text-sm font-semibold text-[#05070B] disabled:cursor-not-allowed disabled:opacity-50"
              >
                Connect with FYERS (1-Click)
              </button>
              {feedMode === 'LIVE' && (
                <button
                  type="button"
                  onClick={() => void onDisconnectFyers()}
                  disabled={busy}
                  className="h-10 rounded border border-[#52617A] px-4 text-sm text-[#CBD5E1] hover:text-white disabled:opacity-50"
                >
                  Disconnect
                </button>
              )}
              <span className="text-xs text-[#94A3B8]">
                {feedMode === 'LIVE'
                  ? 'Live FYERS session active'
                  : oauthConfigured
                    ? 'FYERS login is ready on this backend'
                    : 'FYERS developer app is not configured on this backend'}
              </span>
            </div>
          </section>

          <section className="space-y-3 border-t border-[#161F30] pt-4" aria-labelledby="replay-title">
            <div>
              <h3 id="replay-title" className="text-sm font-semibold text-[#F8FAFC]">
                SQLite Market Replay
              </h3>
              <p className="mt-1 text-sm text-[#94A3B8]">
                {sessions.length
                  ? 'Play a recorded NIFTY session at the selected speed.'
                  : 'No recorded sessions are available in this backend database yet.'}
              </p>
            </div>
            <div className="grid grid-cols-[minmax(0,1fr)_100px] gap-2">
              <label className="sr-only" htmlFor="replay-session">
                Replay session date
              </label>
              <select
                id="replay-session"
                value={sessionDate}
                onChange={(event) => setSessionDate(event.target.value)}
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
                    className="h-9 rounded border border-[#52617A] px-3 text-sm text-[#F8FAFC] disabled:opacity-50"
                  >
                    {replayPlaying ? 'Pause' : 'Play'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void sendReplayCommand('start', { sessionDate, speed })}
                    disabled={!backendOnline || busy}
                    className="h-9 rounded border border-[#52617A] px-3 text-sm text-[#F8FAFC] disabled:opacity-50"
                  >
                    Restart
                  </button>
                  <button
                    type="button"
                    onClick={() => void sendReplayCommand('stop')}
                    disabled={!backendOnline || busy}
                    className="h-9 rounded border border-[#52617A] px-3 text-sm text-[#F8FAFC] disabled:opacity-50"
                  >
                    Stop
                  </button>
                  <span className="self-center text-xs text-[#94A3B8]">
                    {activeReplay.sessionDate} at {activeReplay.speed}x
                  </span>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => void sendReplayCommand('start', { sessionDate, speed })}
                  disabled={!backendOnline || !sessionDate || sessions.length === 0 || busy}
                  className="h-9 rounded border border-[#52617A] px-3 text-sm text-[#F8FAFC] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  Start Replay
                </button>
              )}
            </div>
          </section>

          <details className="border-t border-[#161F30] pt-4">
            <summary className="cursor-pointer text-sm font-medium text-[#CBD5E1]">
              Advanced / Self-Hosted Config
            </summary>
            <div className="mt-3 space-y-2 text-sm text-[#94A3B8]">
              <p>
                Server owners configure the registered FYERS app in <code>backend/.env</code>, then restart the backend.
                These values are never sent to this page.
              </p>
              <code className="block whitespace-pre-wrap text-xs text-[#CBD5E1]">
                FYERS_APP_ID{'\n'}FYERS_SECRET_KEY{'\n'}FYERS_REDIRECT_URI
              </code>
              <p>
                OAuth app configured: {oauthConfigured ? 'Yes' : 'No'}. Register the redirect URI shown in the local
                backend environment.
              </p>
            </div>
          </details>

          {statusNote && (
            <p className="text-sm text-[#CBD5E1]" role="status">
              {statusNote}
            </p>
          )}

          <div className="flex justify-end border-t border-[#161F30] pt-3">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-2 text-sm text-[#94A3B8] hover:text-[#F8FAFC]"
            >
              Close
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
