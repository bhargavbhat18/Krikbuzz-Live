'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { fetchCommentary } from '@/lib/ask';
import { readStoredAuth } from '@/lib/auth';
import { fetchChatMessages, mergeChatMessages } from '@/lib/chat';
import { getApiUrl, getMatchId, getWsUrl } from '@/lib/config';
import {
  formatOvers,
  getBallChip,
  getCurrentOverBalls,
  LiveMatchConnection,
  type ConnectionStatus,
  type LiveFeedSnapshot,
} from '@/lib/liveFeed';
import { fetchLeaderboard, fetchPredictions } from '@/lib/predictions';
import {
  formatLastUpdated,
  loadScorecardSnapshot,
  saveScorecardSnapshot,
} from '@/lib/offlineScorecard';
import { fetchSummaries, mergeSummaries } from '@/lib/summaries';
import {
  LatestLineSpeaker,
  persistReadCommentaryPref,
  speakText,
  stopSpeaking,
} from '@/lib/voice';
import { WicketOverlayTracker, type WicketOverlayData } from '@/lib/wicketOverlay';
import type {
  Ball,
  ChatMessage,
  CommentaryMessage,
  LeaderboardEntry,
  MatchScorecard,
  OpenOverTarget,
  PredictionRecord,
  SummaryMessage,
} from '@/lib/types';
import { AskPanel } from './AskPanel';
import { ChatPanel } from './ChatPanel';
import { PredictionsPanel } from './PredictionsPanel';
import { PushToggle } from './PushToggle';
import { ScorecardView } from './ScorecardView';
import { AUTH_CHANGE_EVENT } from './SiteHeader';
import { SummaryCard } from './SummaryCard';
import { WicketOverlay } from './WicketOverlay';

type TabKey = 'feed' | 'scorecard' | 'predictions' | 'chat' | 'ask';
const TAB_ORDER: readonly TabKey[] = ['feed', 'scorecard', 'predictions', 'chat', 'ask'];

const CHIP_STYLES = {
  dot: 'bg-white/15 text-emerald-100 border-white/25',
  run: 'bg-emerald-400/25 text-emerald-50 border-emerald-300/40',
  four: 'bg-sky-500 text-white border-sky-300/70',
  six: 'bg-violet-500 text-white border-violet-300/70',
  wicket: 'bg-rose-500 text-white border-rose-300/70',
  extra: 'bg-amber-300/90 text-amber-950 border-amber-200',
} as const;

function StatusBadge({
  status,
  nextRetryMs,
}: {
  status: ConnectionStatus;
  nextRetryMs: number | null;
}) {
  if (status === 'live') {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/20 px-2.5 py-1 text-xs font-semibold text-emerald-200 ring-1 ring-emerald-400/40">
        <span aria-hidden="true" className="h-2 w-2 rounded-full bg-emerald-400" />
        Live
      </span>
    );
  }
  if (status === 'reconnecting') {
    const secs = nextRetryMs ? Math.max(1, Math.round(nextRetryMs / 1000)) : null;
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-500/20 px-2.5 py-1 text-xs font-semibold text-amber-200 ring-1 ring-amber-400/40">
        <span aria-hidden="true" className="h-2 w-2 rounded-full bg-amber-400" />
        Reconnecting{secs ? ` (${secs}s)` : ''}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-rose-500/20 px-2.5 py-1 text-xs font-semibold text-rose-200 ring-1 ring-rose-400/40">
      <span aria-hidden="true" className="h-2 w-2 rounded-full bg-rose-400" />
      Offline
    </span>
  );
}

function describeBall(ball: Ball): string {
  const extraType = ball.extraType ?? ball.extra ?? null;
  const batter = ball.striker ?? 'Batter';
  const bowler = ball.bowler ?? 'Bowler';
  const runsOffBat = typeof ball.runsOffBat === 'number' ? ball.runsOffBat : null;

  if (ball.wicket) {
    const outName = ball.playerOut ?? batter;
    const how = ball.dismissalType ?? 'out';
    return `WICKET! ${outName} (${how}) b ${bowler}`;
  }
  if (extraType === 'wide') {
    const extraRuns = typeof ball.extraRuns === 'number' ? ball.extraRuns : 1;
    return `Wide ball from ${bowler} (+${extraRuns} extra)`;
  }
  if (extraType === 'noball') {
    const extraRuns = typeof ball.extraRuns === 'number' ? ball.extraRuns : 1;
    if (runsOffBat && runsOffBat > 0) {
      return `No-ball! ${batter} scores ${runsOffBat} off ${bowler} (+${extraRuns} extra)`;
    }
    return `No-ball from ${bowler} (+${extraRuns} extra)`;
  }
  if (runsOffBat === 4) {
    return `FOUR! ${batter} off ${bowler}`;
  }
  if (runsOffBat === 6) {
    return `SIX! ${batter} off ${bowler}`;
  }
  if (runsOffBat === 0) {
    return `No run, ${batter} defends off ${bowler}`;
  }
  if (runsOffBat !== null) {
    return `${runsOffBat} ${runsOffBat === 1 ? 'run' : 'runs'}, ${batter} off ${bowler}`;
  }
  return `Ball delivered by ${bowler}`;
}

export function MatchClient() {
  const apiUrl = useMemo(() => getApiUrl(), []);
  const wsUrl = useMemo(() => getWsUrl(), []);
  const matchId = useMemo(() => getMatchId(), []);

  const [snapshot, setSnapshot] = useState<LiveFeedSnapshot>({
    phase: 'loading',
    connectionStatus: 'reconnecting',
    balls: [],
    lastSeq: 0,
    missedBallsCount: null,
    error: null,
    nextRetryMs: null,
  });
  const [missedDismissed, setMissedDismissed] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  const [activeTab, setActiveTab] = useState<TabKey>('feed');

  const [scorecard, setScorecard] = useState<MatchScorecard | null>(null);
  const [scorecardUpdatedAt, setScorecardUpdatedAt] = useState<number | null>(null);
  const [scorecardLoading, setScorecardLoading] = useState(true);
  const [scorecardError, setScorecardError] = useState<string | null>(null);

  const [authToken, setAuthToken] = useState<string | null>(null);
  const [openOver, setOpenOver] = useState<OpenOverTarget | null>(null);
  const [myPredictions, setMyPredictions] = useState<PredictionRecord[]>([]);
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [predLoading, setPredLoading] = useState(true);
  const [predError, setPredError] = useState<string | null>(null);

  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [chatLoading, setChatLoading] = useState(true);
  const [chatError, setChatError] = useState<string | null>(null);
  const [commentaryBySeq, setCommentaryBySeq] = useState<Record<number, CommentaryMessage>>({});
  const [summaries, setSummaries] = useState<SummaryMessage[]>([]);
  const [muted, setMuted] = useState(false);
  const [readCommentaryAloud, setReadCommentaryAloud] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [wicketOverlay, setWicketOverlay] = useState<WicketOverlayData | null>(null);
  const maxCommentarySeqRef = useRef(0);
  const latestBallSeqRef = useRef(0);
  const mutedRef = useRef(false);
  const readCommentaryRef = useRef(false);
  const speakerRef = useRef<LatestLineSpeaker | null>(null);
  const wicketTrackerRef = useRef<WicketOverlayTracker | null>(null);
  if (!wicketTrackerRef.current) {
    wicketTrackerRef.current = new WicketOverlayTracker();
  }

  if (!speakerRef.current) {
    speakerRef.current = new LatestLineSpeaker({
      canSpeak: () => readCommentaryRef.current && !mutedRef.current,
      speak: (line) => {
        if (!readCommentaryRef.current || mutedRef.current) {
          stopSpeaking();
          setSpeaking(false);
          return;
        }
        speakText(line, {
          lang: 'en-IN',
          shouldSpeak: () => readCommentaryRef.current && !mutedRef.current,
          onStart: () => setSpeaking(true),
          onEnd: () => setSpeaking(false),
          onError: () => setSpeaking(false),
        });
      },
      stop: () => {
        stopSpeaking();
        setSpeaking(false);
      },
    });
  }

  // Always start OFF on mount/reload and cancel any leftover speech on hide, pagehide (iOS Safari), or unmount.
  useEffect(() => {
    readCommentaryRef.current = false;
    persistReadCommentaryPref(false);
    speakerRef.current?.setEnabled(false);

    const cancelAllSpeech = () => {
      stopSpeaking();
      setSpeaking(false);
    };
    const onVisibility = () => {
      const visible = document.visibilityState === 'visible';
      connectionRef.current?.setPageVisibility(visible);
      if (!visible) {
        cancelAllSpeech();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', cancelAllSpeech);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', cancelAllSpeech);
      readCommentaryRef.current = false;
      speakerRef.current?.dispose();
    };
  }, []);

  const loadSummaries = useCallback(async () => {
    try {
      const items = await fetchSummaries(matchId, 20);
      if (items.length === 0) return;
      setSummaries((prev) => mergeSummaries(prev, items));
    } catch {
      // Summary load failures never block live scores.
    }
  }, [matchId]);

  const connectionRef = useRef<LiveMatchConnection | null>(null);
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const authTokenRef = useRef<string | null>(null);
  const tabRefs = useRef<Record<TabKey, HTMLButtonElement | null>>({
    feed: null,
    scorecard: null,
    predictions: null,
    chat: null,
    ask: null,
  });

  const loadCommentary = useCallback(async () => {
    try {
      const items = await fetchCommentary(matchId, 0);
      if (items.length === 0) return;
      const maxSeq = Math.max(...items.map((i) => i.seq));
      if (maxSeq > maxCommentarySeqRef.current) maxCommentarySeqRef.current = maxSeq;
      // Advance baseline without speaking backlog lines after load or reconnect.
      speakerRef.current?.syncBaselineSeq(maxSeq);
      setCommentaryBySeq((prev) => {
        const next = { ...prev };
        for (const item of items) {
          next[item.seq] = item;
        }
        return next;
      });
    } catch {
      // Commentary errors never block live scores.
    }
  }, [matchId]);

  const loadChat = useCallback(async () => {
    try {
      const recent = await fetchChatMessages(matchId);
      setChatMessages((prev) => mergeChatMessages(prev, recent));
      setChatError(null);
    } catch (err) {
      setChatError(err instanceof Error ? err.message : 'Could not load chat');
    } finally {
      setChatLoading(false);
    }
  }, [matchId]);

  const loadPredictionsAndBoard = useCallback(
    async (tokenOverride?: string | null) => {
      const token = tokenOverride !== undefined ? tokenOverride : authTokenRef.current;
      try {
        const [predData, boardData] = await Promise.all([
          fetchPredictions(matchId, token),
          fetchLeaderboard(matchId),
        ]);
        setOpenOver(predData.openOver);
        setMyPredictions(predData.myPredictions);
        setLeaderboard(boardData.leaderboard);
        setPredError(null);
      } catch (err) {
        setPredError(err instanceof Error ? err.message : 'Could not load predictions');
      } finally {
        setPredLoading(false);
      }
    },
    [matchId],
  );

  // Hydrate saved offline scorecard immediately and register service worker for app shell caching.
  useEffect(() => {
    const cached = loadScorecardSnapshot(matchId);
    if (cached) {
      setScorecard((prev) => prev ?? cached.scorecard);
      setScorecardUpdatedAt((prev) => prev ?? cached.savedAt);
      setScorecardLoading(false);
    }
    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js').catch(() => {
        // Offline caching is progressive enhancement only.
      });
    }
  }, [matchId]);

  const loadScorecard = useCallback(async () => {
    setScorecardLoading((prev) => prev || scorecard === null);
    try {
      const res = await fetch(
        `${apiUrl}/api/matches/${encodeURIComponent(matchId)}/scorecard`,
      );
      if (!res.ok) {
        throw new Error(`Status ${res.status}`);
      }
      const data = (await res.json()) as MatchScorecard;
      const savedAt = saveScorecardSnapshot(matchId, data);
      setScorecard(data);
      setScorecardUpdatedAt(savedAt);
      setScorecardError(null);
    } catch (err) {
      setScorecardError(err instanceof Error ? err.message : 'Network error');
    } finally {
      setScorecardLoading(false);
    }
  }, [apiUrl, matchId, scorecard]);

  const scheduleLiveRefresh = useCallback(() => {
    if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
    refreshTimerRef.current = setTimeout(() => {
      refreshTimerRef.current = null;
      void fetch(`${apiUrl}/api/matches/${encodeURIComponent(matchId)}/scorecard`)
        .then((res) => {
          if (!res.ok) throw new Error(`Status ${res.status}`);
          return res.json() as Promise<MatchScorecard>;
        })
        .then((data) => {
          const savedAt = saveScorecardSnapshot(matchId, data);
          setScorecard(data);
          setScorecardUpdatedAt(savedAt);
          setScorecardError(null);
          setScorecardLoading(false);
        })
        .catch((err: unknown) => {
          setScorecardError(err instanceof Error ? err.message : 'Network error');
          setScorecardLoading(false);
        });
      void loadPredictionsAndBoard();
    }, 150);
  }, [apiUrl, matchId, loadPredictionsAndBoard]);

  useEffect(() => {
    const syncAuth = () => {
      const token = readStoredAuth()?.token ?? null;
      authTokenRef.current = token;
      setAuthToken(token);
      void loadPredictionsAndBoard(token);
    };
    syncAuth();
    window.addEventListener(AUTH_CHANGE_EVENT, syncAuth);
    window.addEventListener('storage', syncAuth);
    return () => {
      window.removeEventListener(AUTH_CHANGE_EVENT, syncAuth);
      window.removeEventListener('storage', syncAuth);
    };
  }, [loadPredictionsAndBoard]);

  useEffect(() => {
    void loadScorecard();
    void loadChat();
    void loadCommentary();
    void loadSummaries();

    const connection = new LiveMatchConnection({
      apiUrl,
      wsUrl,
      matchId,
      onState: (next) => {
        if (next.phase === 'ready') {
          wicketTrackerRef.current?.setBaseline(next.lastSeq);
        }
        if (next.lastSeq > latestBallSeqRef.current) {
          latestBallSeqRef.current = next.lastSeq;
        }
        setSnapshot((prev) => {
          if (
            next.missedBallsCount !== prev.missedBallsCount &&
            next.missedBallsCount !== null &&
            next.missedBallsCount > 0
          ) {
            setMissedDismissed(false);
          }
          return next;
        });
      },
      onNewBalls: (added, meta) => {
        const source = meta?.isReplay ? 'replay' : 'live';
        for (const ball of added) {
          const trigger = wicketTrackerRef.current?.consider(ball, source);
          if (trigger) {
            setWicketOverlay(trigger);
          }
        }
        scheduleLiveRefresh();
      },
      onChatMessage: (message) => {
        setChatMessages((prev) => mergeChatMessages(prev, [message]));
      },
      onCommentary: (commentary) => {
        if (commentary.seq > maxCommentarySeqRef.current) {
          maxCommentarySeqRef.current = commentary.seq;
        }
        setCommentaryBySeq((prev) => ({ ...prev, [commentary.seq]: commentary }));
        // Never speak while off/muted or for older backlog/replayed commentary lines.
        if (
          readCommentaryRef.current &&
          !mutedRef.current &&
          commentary.seq >= latestBallSeqRef.current
        ) {
          speakerRef.current?.handleLiveCommentary(commentary);
        } else {
          speakerRef.current?.syncBaselineSeq(commentary.seq);
        }
      },
      onSummary: (summary) => {
        setSummaries((prev) => mergeSummaries(prev, [summary]));
      },
      onSocketOpen: (isReconnect) => {
        if (isReconnect && latestBallSeqRef.current > 0) {
          speakerRef.current?.syncBaselineSeq(latestBallSeqRef.current);
        }
        // Reload last 50 messages, saved commentary, and innings summaries on open/reconnect.
        void loadChat();
        void loadCommentary();
        void loadSummaries();
      },
      onAnnouncement: (message) => {
        // Clear then set on next frame so repeated announcements still read out.
        setAnnouncement('');
        requestAnimationFrame(() => setAnnouncement(message));
      },
    });
    connectionRef.current = connection;
    connection.setPageVisibility(
      typeof document === 'undefined' || document.visibilityState === 'visible',
    );
    void connection.start();

    return () => {
      if (refreshTimerRef.current) {
        clearTimeout(refreshTimerRef.current);
        refreshTimerRef.current = null;
      }
      connection.dispose();
      connectionRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiUrl, wsUrl, matchId]);

  const handleRetry = () => {
    connectionRef.current?.retry();
    void loadScorecard();
    void loadPredictionsAndBoard();
    void loadChat();
    void loadCommentary();
    void loadSummaries();
  };

  const handleTabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    const idx = TAB_ORDER.indexOf(activeTab);
    let next: TabKey | null = null;
    if (event.key === 'ArrowRight') {
      next = TAB_ORDER[(idx + 1) % TAB_ORDER.length];
    } else if (event.key === 'ArrowLeft') {
      next = TAB_ORDER[(idx - 1 + TAB_ORDER.length) % TAB_ORDER.length];
    } else if (event.key === 'Home') {
      next = TAB_ORDER[0];
    } else if (event.key === 'End') {
      next = TAB_ORDER[TAB_ORDER.length - 1];
    }
    if (!next) return;
    event.preventDefault();
    setActiveTab(next);
    tabRefs.current[next]?.focus();
  };

  const latestBall =
    snapshot.balls.length > 0 ? snapshot.balls[snapshot.balls.length - 1] : null;
  const currentOverBalls = useMemo(
    () => getCurrentOverBalls(snapshot.balls),
    [snapshot.balls],
  );
  const feedBalls = useMemo(
    () => [...snapshot.balls].reverse(),
    [snapshot.balls],
  );

  const battingTeam = scorecard?.battingTeam ?? latestBall?.battingTeam ?? 'Mumbai Comets';
  const bowlingTeam = scorecard?.bowlingTeam ?? latestBall?.bowlingTeam ?? 'Bengaluru Pulse';
  const totalRuns = scorecard?.total ?? latestBall?.runs ?? 0;
  const totalWickets = scorecard?.wickets ?? latestBall?.wickets ?? 0;
  const legalBalls = scorecard?.legalBalls ?? latestBall?.legalBalls ?? 0;
  const overs = scorecard?.overs ?? formatOvers(legalBalls);
  const runRate = scorecard?.runRate ?? latestBall?.runRate ?? 0;
  const target = scorecard?.target ?? latestBall?.target ?? null;
  const inningsNum = scorecard?.currentInnings ?? latestBall?.innings ?? 1;
  const cycleNum = scorecard?.cycle ?? latestBall?.cycle ?? 1;

  const strikerName = scorecard?.striker ?? latestBall?.striker ?? null;
  const nonStrikerName = scorecard?.nonStriker ?? latestBall?.nonStriker ?? null;
  const bowlerName = scorecard?.bowler ?? latestBall?.bowler ?? null;
  const strikerLine = scorecard?.batting.find((b) => b.player === strikerName) ?? null;
  const nonStrikerLine = scorecard?.batting.find((b) => b.player === nonStrikerName) ?? null;
  const bowlerLine = scorecard?.bowling.find((b) => b.player === bowlerName) ?? null;

  const runsNeeded = target !== null ? Math.max(0, target - totalRuns) : null;
  const ballsLeft = target !== null ? Math.max(0, 120 - legalBalls) : null;

  const closeWicketOverlay = useCallback(() => setWicketOverlay(null), []);

  return (
    <div className="space-y-4">
      <WicketOverlay data={wicketOverlay} onClose={closeWicketOverlay} />

      {/* Single polite live region strictly for wickets and boundaries */}
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className="sr-only"
      >
        {announcement}
      </div>

      {/* Loading state */}
      {snapshot.phase === 'loading' && (
        <section
          aria-busy="true"
          aria-label="Loading match"
          className="space-y-4"
        >
          <div className="glass-hero space-y-3 rounded-3xl p-5 text-white">
            <div className="flex items-center justify-between">
              <div className="h-4 w-28 animate-pulse rounded-full bg-white/15" />
              <div className="h-6 w-20 animate-pulse rounded-full bg-white/15" />
            </div>
            <div className="h-12 w-40 animate-pulse rounded-2xl bg-white/15" />
            <div className="h-4 w-48 animate-pulse rounded-full bg-white/15" />
          </div>
          <div className="glass-panel space-y-2 rounded-2xl p-4">
            <div className="h-5 w-32 animate-pulse rounded bg-white/10" />
            <div className="h-12 w-full animate-pulse rounded-xl bg-white/10" />
            <div className="h-12 w-full animate-pulse rounded-xl bg-white/10" />
          </div>
        </section>
      )}

      {/* Initial load error state (or cached offline scorecard) */}
      {snapshot.phase === 'error' && (
        <div className="space-y-4">
          {scorecard && scorecardUpdatedAt !== null ? (
            <>
              <div
                role="status"
                className="glass-card flex items-center justify-between gap-2 rounded-2xl border-amber-300/40 px-4 py-3 text-sm font-medium text-amber-100"
              >
                <span>Offline, last updated {formatLastUpdated(scorecardUpdatedAt)}</span>
                <button
                  type="button"
                  onClick={handleRetry}
                  className="glass-btn-primary min-h-[38px] shrink-0 rounded-full px-4 text-xs font-bold"
                >
                  Retry
                </button>
              </div>
              <ScorecardView
                scorecard={scorecard}
                loading={false}
                error={null}
                isOffline={false}
                lastUpdatedAt={scorecardUpdatedAt}
                onRetry={handleRetry}
              />
            </>
          ) : (
            <section
              role="alert"
              className="glass-card space-y-3 rounded-3xl border-rose-300/40 p-5 text-rose-50"
            >
              <h1 className="text-xl font-bold">Could not load live match</h1>
              <p className="text-sm text-rose-100">
                {snapshot.error ?? 'Check that the server is running and try again.'}
              </p>
              <button
                type="button"
                onClick={handleRetry}
                className="min-h-[44px] rounded-full bg-rose-500 px-5 text-sm font-bold text-white transition-colors hover:bg-rose-400"
              >
                Retry
              </button>
            </section>
          )}
        </div>
      )}

      {/* Ready state (empty or populated) */}
      {snapshot.phase === 'ready' && (
        <>
          {/* Missed balls reconnect banner */}
          {!missedDismissed &&
            snapshot.missedBallsCount !== null &&
            snapshot.missedBallsCount > 0 && (
              <div
                role="status"
                className="glass-card flex items-center justify-between gap-2 rounded-2xl border-emerald-300/40 px-3.5 py-2.5 text-xs font-medium text-emerald-50 sm:text-sm"
              >
                <span>
                  Reconnected — {snapshot.missedBallsCount}{' '}
                  {snapshot.missedBallsCount === 1 ? 'missed ball' : 'missed balls'} arrived.
                </span>
                <button
                  type="button"
                  onClick={() => setMissedDismissed(true)}
                  className="glass-btn min-h-[36px] shrink-0 rounded-full px-3 text-xs font-semibold"
                >
                  Dismiss
                </button>
              </div>
            )}

          {/* Scoreboard card */}
          <section
            aria-label="Live scoreboard"
            className="glass-hero overflow-hidden rounded-3xl text-white"
          >
            <div className="space-y-3.5 p-4 sm:p-6">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <p className="text-xs font-semibold tracking-wider text-emerald-200 uppercase">
                    Demo T20 &middot; Match {cycleNum} &middot; Inn {inningsNum}
                  </p>
                  <h1 className="mt-0.5 text-lg font-bold leading-snug sm:text-2xl">
                    {battingTeam} <span className="font-normal text-emerald-200/80">vs</span>{' '}
                    {bowlingTeam}
                  </h1>
                </div>
                <StatusBadge
                  status={snapshot.connectionStatus}
                  nextRetryMs={snapshot.nextRetryMs}
                />
              </div>

              {snapshot.connectionStatus !== 'live' && (
                <div className="flex items-center justify-between gap-2 rounded-2xl border border-amber-300/30 bg-amber-500/15 px-3 py-2 text-xs text-amber-50">
                  <span>
                    {snapshot.connectionStatus === 'offline'
                      ? 'You are offline. Live updates paused.'
                      : 'Connection lost. Reconnecting automatically...'}
                  </span>
                  <button
                    type="button"
                    onClick={handleRetry}
                    className="glass-btn-primary min-h-[36px] shrink-0 rounded-full px-3.5 text-xs font-bold"
                  >
                    Retry
                  </button>
                </div>
              )}

              <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-2 pt-1 tabular-nums">
                <div className="flex items-baseline gap-2.5">
                  <span className="text-5xl font-extrabold tracking-tight text-white drop-shadow-sm sm:text-6xl">
                    {totalRuns}/{totalWickets}
                  </span>
                  <span className="text-base font-semibold text-emerald-200 sm:text-lg">
                    ({overs} ov)
                  </span>
                </div>
                <div className="text-right text-sm text-emerald-100">
                  <p>
                    CRR <strong className="font-bold text-white">{runRate.toFixed(2)}</strong>
                  </p>
                  {target !== null && (
                    <p className="text-xs font-semibold text-amber-200">
                      Target {target}
                      {runsNeeded !== null && runsNeeded > 0 && ballsLeft !== null
                        ? ` · Need ${runsNeeded} off ${ballsLeft}`
                        : runsNeeded === 0
                          ? ' · Target reached'
                          : ''}
                    </p>
                  )}
                </div>
              </div>
            </div>

            {/* Active batters and bowler */}
            {(strikerName || nonStrikerName || bowlerName) && (
              <div className="grid grid-cols-1 gap-2 border-t border-white/15 bg-black/20 px-4 py-3 text-xs tabular-nums sm:grid-cols-2 sm:px-6 sm:text-sm">
                <div className="space-y-1">
                  <p className="text-[11px] font-semibold tracking-wider text-emerald-200 uppercase">
                    Batters
                  </p>
                  {strikerName && (
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-semibold text-white">
                        {strikerName}
                        <span aria-hidden="true" className="ml-0.5 text-emerald-300">
                          *
                        </span>
                        <span className="sr-only"> (on strike)</span>
                      </span>
                      <span className="shrink-0 text-emerald-100">
                        {strikerLine ? `${strikerLine.runs} (${strikerLine.balls})` : '—'}
                      </span>
                    </div>
                  )}
                  {nonStrikerName && (
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-emerald-100/90">{nonStrikerName}</span>
                      <span className="shrink-0 text-emerald-200/90">
                        {nonStrikerLine ? `${nonStrikerLine.runs} (${nonStrikerLine.balls})` : '—'}
                      </span>
                    </div>
                  )}
                </div>

                {bowlerName && (
                  <div className="space-y-1 border-t border-white/15 pt-2 sm:border-t-0 sm:border-l sm:pt-0 sm:pl-4">
                    <p className="text-[11px] font-semibold tracking-wider text-emerald-200 uppercase">
                      Bowler
                    </p>
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-semibold text-white">{bowlerName}</span>
                      <span className="shrink-0 text-emerald-100">
                        {bowlerLine
                          ? `${bowlerLine.wickets}/${bowlerLine.runs} (${bowlerLine.overs})`
                          : '—'}
                      </span>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* This over's balls */}
            <div className="border-t border-white/15 bg-black/25 px-4 py-3 sm:px-6">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="shrink-0 text-xs font-bold tracking-wider text-emerald-200 uppercase">
                  This Over
                </h2>
                {currentOverBalls.length === 0 ? (
                  <p className="text-xs text-emerald-100/75">Waiting for first ball</p>
                ) : (
                  <ol className="flex flex-wrap items-center gap-1.5" aria-label="Balls in current over">
                    {currentOverBalls.map((ball) => {
                      const chip = getBallChip(ball);
                      return (
                        <li key={ball.seq}>
                          <span
                            className={`inline-flex h-8 min-w-[2rem] items-center justify-center rounded-full border px-1.5 text-xs font-bold tabular-nums ${CHIP_STYLES[chip.tone]}`}
                          >
                            <span aria-hidden="true">{chip.label}</span>
                            <span className="sr-only">{chip.srLabel}</span>
                          </span>
                        </li>
                      );
                    })}
                  </ol>
                )}
              </div>
            </div>
          </section>

          <PushToggle matchId={matchId} token={authToken} />

          {/* Accessible Tabs: Feed | Scorecard | Predict | Chat | Ask */}
          <div className="space-y-3">
            <div
              role="tablist"
              aria-label="Match views"
              className="glass-tab-bar flex gap-1 overflow-x-auto rounded-full p-1"
            >
              <button
                ref={(el) => {
                  tabRefs.current.feed = el;
                }}
                id="tab-feed"
                type="button"
                role="tab"
                aria-selected={activeTab === 'feed'}
                tabIndex={activeTab === 'feed' ? 0 : -1}
                onClick={() => setActiveTab('feed')}
                onKeyDown={handleTabKeyDown}
                className="tab-button min-h-[42px] flex-1 shrink-0 px-2.5 text-xs font-semibold whitespace-nowrap sm:px-3 sm:text-sm"
              >
                Feed
              </button>
              <button
                ref={(el) => {
                  tabRefs.current.scorecard = el;
                }}
                id="tab-scorecard"
                type="button"
                role="tab"
                aria-selected={activeTab === 'scorecard'}
                tabIndex={activeTab === 'scorecard' ? 0 : -1}
                onClick={() => setActiveTab('scorecard')}
                onKeyDown={handleTabKeyDown}
                className="tab-button min-h-[42px] flex-1 shrink-0 px-2.5 text-xs font-semibold whitespace-nowrap sm:px-3 sm:text-sm"
              >
                Scorecard
              </button>
              <button
                ref={(el) => {
                  tabRefs.current.predictions = el;
                }}
                id="tab-predictions"
                type="button"
                role="tab"
                aria-selected={activeTab === 'predictions'}
                tabIndex={activeTab === 'predictions' ? 0 : -1}
                onClick={() => setActiveTab('predictions')}
                onKeyDown={handleTabKeyDown}
                className="tab-button min-h-[42px] flex-1 shrink-0 px-2.5 text-xs font-semibold whitespace-nowrap sm:px-3 sm:text-sm"
              >
                Predict
              </button>
              <button
                ref={(el) => {
                  tabRefs.current.chat = el;
                }}
                id="tab-chat"
                type="button"
                role="tab"
                aria-selected={activeTab === 'chat'}
                tabIndex={activeTab === 'chat' ? 0 : -1}
                onClick={() => setActiveTab('chat')}
                onKeyDown={handleTabKeyDown}
                className="tab-button min-h-[42px] flex-1 shrink-0 px-2.5 text-xs font-semibold whitespace-nowrap sm:px-3 sm:text-sm"
              >
                Chat
              </button>
              <button
                ref={(el) => {
                  tabRefs.current.ask = el;
                }}
                id="tab-ask"
                type="button"
                role="tab"
                aria-selected={activeTab === 'ask'}
                tabIndex={activeTab === 'ask' ? 0 : -1}
                onClick={() => setActiveTab('ask')}
                onKeyDown={handleTabKeyDown}
                className="tab-button min-h-[42px] flex-1 shrink-0 px-2.5 text-xs font-semibold whitespace-nowrap sm:px-3 sm:text-sm"
              >
                Ask
              </button>
            </div>

            <div
              role="tabpanel"
              aria-labelledby="tab-feed"
              hidden={activeTab !== 'feed'}
              className="space-y-3"
            >
              <SummaryCard summaries={summaries} />
              {feedBalls.length === 0 ? (
                <div className="glass-panel rounded-2xl p-6 text-center text-sm text-emerald-100/85">
                  No balls bowled yet. Live deliveries will appear here as soon as the match begins.
                </div>
              ) : (
                <ol
                  aria-label="Ball-by-ball commentary, newest first"
                  className="glass-panel divide-y divide-white/10 overflow-hidden rounded-2xl"
                >
                  {feedBalls.map((ball) => {
                    const chip = getBallChip(ball);
                    return (
                      <li
                        key={ball.seq}
                        className="flex items-start gap-3 px-3 py-3 sm:px-4"
                      >
                        <div className="flex w-11 shrink-0 flex-col items-center gap-1 pt-0.5 tabular-nums">
                          <span className="text-xs font-semibold text-emerald-200">
                            {ball.over}.{ball.ball}
                          </span>
                          <span
                            className={`inline-flex h-7 min-w-[1.75rem] items-center justify-center rounded-full border px-1 text-[11px] font-bold ${CHIP_STYLES[chip.tone]}`}
                          >
                            <span aria-hidden="true">{chip.label}</span>
                            <span className="sr-only">{chip.srLabel}</span>
                          </span>
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-medium text-white">
                            {commentaryBySeq[ball.seq]?.line ?? describeBall(ball)}
                          </p>
                          <p className="mt-0.5 text-xs text-emerald-100/75 tabular-nums">
                            {ball.battingTeam ? `${ball.battingTeam} · ` : ''}
                            Inn {ball.innings} &middot; {ball.runs}/{ball.wickets} &middot; #{ball.seq}
                            {commentaryBySeq[ball.seq]?.source === 'ai' ? ' · AI' : ''}
                          </p>
                        </div>
                      </li>
                    );
                  })}
                </ol>
              )}
            </div>

            <div
              role="tabpanel"
              aria-labelledby="tab-scorecard"
              hidden={activeTab !== 'scorecard'}
            >
              <ScorecardView
                scorecard={scorecard}
                loading={scorecardLoading}
                error={scorecardError}
                isOffline={
                  snapshot.connectionStatus === 'offline' ||
                  (Boolean(scorecardError) && scorecard !== null)
                }
                lastUpdatedAt={scorecardUpdatedAt}
                onRetry={loadScorecard}
              />
            </div>

            <div
              role="tabpanel"
              aria-labelledby="tab-predictions"
              hidden={activeTab !== 'predictions'}
            >
              <PredictionsPanel
                matchId={matchId}
                token={authToken}
                openOver={openOver}
                myPredictions={myPredictions}
                leaderboard={leaderboard}
                loading={predLoading}
                error={predError}
                onRetry={() => void loadPredictionsAndBoard()}
                onChanged={() => void loadPredictionsAndBoard()}
              />
            </div>

            <div
              role="tabpanel"
              aria-labelledby="tab-chat"
              hidden={activeTab !== 'chat'}
            >
              <ChatPanel
                matchId={matchId}
                token={authToken}
                messages={chatMessages}
                loading={chatLoading}
                loadError={chatError}
                onRetry={() => void loadChat()}
                onMessageSent={(msg) =>
                  setChatMessages((prev) => mergeChatMessages(prev, [msg]))
                }
              />
            </div>

            <div
              role="tabpanel"
              aria-labelledby="tab-ask"
              hidden={activeTab !== 'ask'}
            >
              <AskPanel
                matchId={matchId}
                token={authToken}
                isActive={activeTab === 'ask'}
                muted={muted}
                onToggleMute={() => {
                  const next = !mutedRef.current;
                  mutedRef.current = next;
                  setMuted(next);
                  speakerRef.current?.setMuted(next);
                  if (next) {
                    stopSpeaking();
                    setSpeaking(false);
                  }
                }}
                readCommentaryAloud={readCommentaryAloud}
                onToggleReadCommentary={() => {
                  const next = !readCommentaryRef.current;
                  readCommentaryRef.current = next;
                  persistReadCommentaryPref(next);
                  setReadCommentaryAloud(next);
                  speakerRef.current?.setEnabled(next, maxCommentarySeqRef.current);
                  if (!next) {
                    stopSpeaking();
                    setSpeaking(false);
                  }
                }}
                speaking={speaking}
                onSpeakingChange={setSpeaking}
              />
            </div>
          </div>
        </>
      )}
    </div>
  );
}
