import type { Ball, ChatMessage, CommentaryMessage, SummaryMessage } from './types.ts';

export type ConnectionStatus = 'live' | 'reconnecting' | 'offline';
export type LoadPhase = 'loading' | 'ready' | 'error';

export type LiveFeedSnapshot = {
  phase: LoadPhase;
  connectionStatus: ConnectionStatus;
  balls: Ball[];
  lastSeq: number;
  missedBallsCount: number | null;
  error: string | null;
  nextRetryMs: number | null;
};

export type SocketLike = {
  readyState?: number;
  send?: (data: string) => void;
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: (() => void) | null;
  onerror: (() => void) | null;
  close: () => void;
};

export type SocketConstructor = new (url: string) => SocketLike;
export type TimerHandle = ReturnType<typeof setTimeout>;

export function formatOvers(legalBalls: number): string {
  return `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;
}

export function getReconnectDelayMs(
  attempt: number,
  random: () => number = Math.random,
  baseMs = 1000,
  maxMs = 30000,
  jitterMs = 1000,
): number {
  const exponential = Math.min(maxMs, baseMs * 2 ** Math.max(0, attempt));
  const jitter = Math.max(0, random()) * jitterMs;
  return Math.round(exponential + jitter);
}

export function mergeBalls(
  existing: readonly Ball[],
  incoming: readonly Ball[],
): { balls: Ball[]; added: Ball[]; lastSeq: number } {
  const seen = new Set(existing.map((b) => b.seq));
  const added: Ball[] = [];

  for (const ball of incoming) {
    if (typeof ball?.seq !== 'number' || !Number.isInteger(ball.seq) || seen.has(ball.seq)) {
      continue;
    }
    seen.add(ball.seq);
    added.push(ball);
  }

  if (added.length === 0) {
    const lastSeq = existing.reduce((max, b) => (b.seq > max ? b.seq : max), 0);
    return { balls: existing as Ball[], added: [], lastSeq };
  }

  const balls = [...existing, ...added].sort((a, b) => a.seq - b.seq);
  const lastSeq = balls[balls.length - 1].seq;
  return { balls, added, lastSeq };
}

export function buildWsUrl(baseWsUrl: string, matchId: string, since: number): string {
  const url = new URL(baseWsUrl);
  url.searchParams.set('matchId', matchId);
  url.searchParams.set('since', String(Math.max(0, Math.floor(since))));
  return url.toString();
}

export function getAnnouncementForBall(ball: Ball): string | null {
  const batter = ball.striker ?? 'Batter';
  const bowler = ball.bowler ?? 'bowler';
  const score = `${ball.runs} for ${ball.wickets}`;

  if (ball.wicket) {
    const how = ball.dismissalType ?? 'out';
    const outName = ball.playerOut ?? batter;
    return `Wicket! ${outName} is out ${how}, bowled by ${bowler}. Score ${score}.`;
  }

  const runsOffBat =
    typeof ball.runsOffBat === 'number' ? ball.runsOffBat : null;

  if (runsOffBat === 4) {
    return `Four! ${batter} hits a boundary off ${bowler}. Score ${score}.`;
  }
  if (runsOffBat === 6) {
    return `Six! ${batter} hits a maximum off ${bowler}. Score ${score}.`;
  }
  return null;
}

export function getBallChip(ball: Ball): {
  label: string;
  srLabel: string;
  tone: 'dot' | 'run' | 'four' | 'six' | 'wicket' | 'extra';
} {
  const extraType = ball.extraType ?? ball.extra ?? null;
  const runsOffBat = typeof ball.runsOffBat === 'number' ? ball.runsOffBat : 0;

  if (ball.wicket) {
    return { label: 'W', srLabel: 'Wicket', tone: 'wicket' };
  }
  if (extraType === 'wide') {
    const extraRuns = typeof ball.extraRuns === 'number' ? ball.extraRuns : 1;
    return {
      label: extraRuns > 1 ? `${extraRuns}Wd` : 'Wd',
      srLabel: `Wide, ${extraRuns} extra ${extraRuns === 1 ? 'run' : 'runs'}`,
      tone: 'extra',
    };
  }
  if (extraType === 'noball') {
    const total = (typeof ball.extraRuns === 'number' ? ball.extraRuns : 1) + runsOffBat;
    return {
      label: runsOffBat > 0 ? `Nb+${runsOffBat}` : 'Nb',
      srLabel: `No-ball, ${total} ${total === 1 ? 'run' : 'runs'}`,
      tone: 'extra',
    };
  }
  if (runsOffBat === 4) {
    return { label: '4', srLabel: 'Four runs', tone: 'four' };
  }
  if (runsOffBat === 6) {
    return { label: '6', srLabel: 'Six runs', tone: 'six' };
  }
  if (runsOffBat === 0) {
    return { label: '•', srLabel: 'Dot ball, 0 runs', tone: 'dot' };
  }
  return {
    label: String(runsOffBat),
    srLabel: `${runsOffBat} ${runsOffBat === 1 ? 'run' : 'runs'}`,
    tone: 'run',
  };
}

export function getCurrentCycleBalls(balls: readonly Ball[]): Ball[] {
  if (balls.length === 0) return [];
  const latest = balls[balls.length - 1];
  return balls.filter((b) => b.cycle === latest.cycle && b.innings === latest.innings);
}

export function getCurrentOverBalls(balls: readonly Ball[]): Ball[] {
  const inningsBalls = getCurrentCycleBalls(balls);
  if (inningsBalls.length === 0) return [];
  const currentOver = inningsBalls[inningsBalls.length - 1].over;
  return inningsBalls.filter((b) => b.over === currentOver);
}

export type LiveMatchConnectionOptions = {
  apiUrl: string;
  wsUrl: string;
  matchId: string;
  onState: (snapshot: LiveFeedSnapshot) => void;
  onAnnouncement?: (message: string) => void;
  onNewBalls?: (balls: Ball[], meta?: { isReplay: boolean }) => void;
  onChatMessage?: (message: ChatMessage) => void;
  onCommentary?: (message: CommentaryMessage) => void;
  onSummary?: (message: SummaryMessage) => void;
  onSocketOpen?: (isReconnect: boolean) => void;
  fetchImpl?: typeof fetch;
  WebSocketImpl?: SocketConstructor;
  setTimer?: (fn: () => void, ms: number) => TimerHandle;
  clearTimer?: (handle: TimerHandle) => void;
  random?: () => number;
  isOnline?: () => boolean;
  onNetworkEvents?: (handlers: { online: () => void; offline: () => void }) => () => void;
  catchupWindowMs?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  jitterMs?: number;
};

export class LiveMatchConnection {
  private readonly opts: Required<
    Pick<
      LiveMatchConnectionOptions,
      'apiUrl' | 'wsUrl' | 'matchId' | 'onState' | 'catchupWindowMs' | 'baseDelayMs' | 'maxDelayMs' | 'jitterMs'
    >
  > &
    LiveMatchConnectionOptions;

  private phase: LoadPhase = 'loading';
  private connectionStatus: ConnectionStatus = 'reconnecting';
  private balls: Ball[] = [];
  private lastSeq = 0;
  private missedBallsCount: number | null = null;
  private error: string | null = null;
  private nextRetryMs: number | null = null;

  private socket: SocketLike | null = null;
  private reconnectTimer: TimerHandle | null = null;
  private catchupTimer: TimerHandle | null = null;
  private reconnectAttempt = 0;
  private hasLoadedOnce = false;
  private wasConnected = false;
  private inCatchup = false;
  private catchupCounter = 0;
  private disposed = false;
  private pageVisible = true;
  private removeNetworkListeners: (() => void) | null = null;

  private readonly fetchFn: typeof fetch;
  private readonly WsCtor: SocketConstructor;
  private readonly setTimerFn: (fn: () => void, ms: number) => TimerHandle;
  private readonly clearTimerFn: (handle: TimerHandle) => void;
  private readonly randomFn: () => number;
  private readonly isOnlineFn: () => boolean;

  constructor(options: LiveMatchConnectionOptions) {
    this.opts = {
      catchupWindowMs: 600,
      baseDelayMs: 1000,
      maxDelayMs: 30000,
      jitterMs: 1000,
      ...options,
    };
    this.fetchFn = options.fetchImpl ?? ((...args) => fetch(...args));
    this.WsCtor =
      options.WebSocketImpl ??
      (WebSocket as unknown as SocketConstructor);
    this.setTimerFn = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimerFn = options.clearTimer ?? ((handle) => clearTimeout(handle));
    this.randomFn = options.random ?? Math.random;
    this.isOnlineFn =
      options.isOnline ?? (() => (typeof navigator === 'undefined' ? true : navigator.onLine));
  }

  private emit() {
    if (this.disposed) return;
    this.opts.onState({
      phase: this.phase,
      connectionStatus: this.connectionStatus,
      balls: this.balls,
      lastSeq: this.lastSeq,
      missedBallsCount: this.missedBallsCount,
      error: this.error,
      nextRetryMs: this.nextRetryMs,
    });
  }

  private clearReconnectTimer() {
    if (this.reconnectTimer !== null) {
      this.clearTimerFn(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private clearCatchupTimer() {
    if (this.catchupTimer !== null) {
      this.clearTimerFn(this.catchupTimer);
      this.catchupTimer = null;
    }
  }

  private closeSocket() {
    if (!this.socket) return;
    const old = this.socket;
    this.socket = null;
    old.onopen = null;
    old.onmessage = null;
    old.onclose = null;
    old.onerror = null;
    try {
      old.close();
    } catch {
      // Ignore close errors.
    }
  }

  private attachNetworkListeners() {
    if (this.removeNetworkListeners) return;
    const handleOnline = () => {
      if (this.disposed) return;
      if (this.hasLoadedOnce) {
        this.reconnectAttempt = 0;
        this.connectSocket();
      } else {
        void this.start();
      }
    };
    const handleOffline = () => {
      if (this.disposed) return;
      this.clearReconnectTimer();
      this.clearCatchupTimer();
      this.inCatchup = false;
      this.closeSocket();
      this.connectionStatus = 'offline';
      this.nextRetryMs = null;
      this.emit();
    };

    if (this.opts.onNetworkEvents) {
      this.removeNetworkListeners = this.opts.onNetworkEvents({
        online: handleOnline,
        offline: handleOffline,
      });
      return;
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('online', handleOnline);
      window.addEventListener('offline', handleOffline);
      this.removeNetworkListeners = () => {
        window.removeEventListener('online', handleOnline);
        window.removeEventListener('offline', handleOffline);
      };
    }
  }

  async start(): Promise<void> {
    if (this.disposed) return;
    this.attachNetworkListeners();
    this.clearReconnectTimer();
    this.clearCatchupTimer();
    this.closeSocket();

    this.phase = 'loading';
    this.error = null;
    this.connectionStatus = this.isOnlineFn() ? 'reconnecting' : 'offline';
    this.nextRetryMs = null;
    this.emit();

    const base = this.opts.apiUrl.replace(/\/+$/, '');
    const url = `${base}/api/matches/${encodeURIComponent(this.opts.matchId)}/balls?since=${this.lastSeq}`;

    try {
      const res = await this.fetchFn(url);
      if (!res.ok) {
        throw new Error(`Server responded with status ${res.status}`);
      }
      const data = (await res.json()) as { balls?: Ball[] };
      const incoming = Array.isArray(data.balls) ? data.balls : [];
      const merged = mergeBalls(this.balls, incoming);
      this.balls = merged.balls;
      this.lastSeq = merged.lastSeq;
      this.hasLoadedOnce = true;
      this.phase = 'ready';
      this.error = null;
      this.emit();
      this.connectSocket();
    } catch (err) {
      if (this.disposed) return;
      this.phase = 'error';
      this.connectionStatus = 'offline';
      this.error = err instanceof Error ? err.message : 'Could not load match data';
      this.emit();
    }
  }

  private scheduleCatchupEnd() {
    this.clearCatchupTimer();
    this.catchupTimer = this.setTimerFn(() => {
      this.inCatchup = false;
      this.catchupTimer = null;
      this.missedBallsCount = this.catchupCounter;
      this.emit();
    }, this.opts.catchupWindowMs);
  }

  private connectSocket(): void {
    if (this.disposed) return;
    this.clearReconnectTimer();
    this.closeSocket();

    if (!this.isOnlineFn()) {
      this.connectionStatus = 'offline';
      this.nextRetryMs = null;
      this.emit();
      return;
    }

    const wsUrl = buildWsUrl(this.opts.wsUrl, this.opts.matchId, this.lastSeq);
    const socket = new this.WsCtor(wsUrl);
    this.socket = socket;

    socket.onopen = () => {
      if (this.disposed || this.socket !== socket) return;
      const isReconnect = this.wasConnected;
      this.wasConnected = true;
      this.reconnectAttempt = 0;
      this.nextRetryMs = null;
      this.connectionStatus = 'live';
      this.error = null;

      if (isReconnect) {
        this.inCatchup = true;
        this.catchupCounter = 0;
        this.missedBallsCount = 0;
        this.scheduleCatchupEnd();
      }
      this.emit();
      this.setPageVisibility(this.pageVisible);
      this.opts.onSocketOpen?.(isReconnect);
    };

    socket.onmessage = (event) => {
      if (this.disposed || this.socket !== socket) return;
      let payload: Ball | ChatMessage | CommentaryMessage | SummaryMessage;
      try {
        payload = JSON.parse(String(event.data)) as
          | Ball
          | ChatMessage
          | CommentaryMessage
          | SummaryMessage;
      } catch {
        return;
      }
      if (payload && (payload as ChatMessage).type === 'chat') {
        this.opts.onChatMessage?.(payload as ChatMessage);
        return;
      }
      if (payload && (payload as CommentaryMessage).type === 'commentary') {
        this.opts.onCommentary?.(payload as CommentaryMessage);
        return;
      }
      if (payload && (payload as SummaryMessage).type === 'summary') {
        this.opts.onSummary?.(payload as SummaryMessage);
        return;
      }
      const ball = payload as Ball;
      const merged = mergeBalls(this.balls, [ball]);
      if (merged.added.length === 0) {
        // Ignore duplicate seq numbers.
        return;
      }
      this.balls = merged.balls;
      this.lastSeq = merged.lastSeq;

      if (this.inCatchup) {
        this.catchupCounter += merged.added.length;
        this.missedBallsCount = this.catchupCounter;
        this.scheduleCatchupEnd();
      }

      this.emit();
      this.opts.onNewBalls?.(merged.added, { isReplay: this.inCatchup });

      for (const addedBall of merged.added) {
        const announcement = getAnnouncementForBall(addedBall);
        if (announcement) {
          this.opts.onAnnouncement?.(announcement);
        }
      }
    };

    socket.onerror = () => {
      // Wait for onclose to schedule the reconnect so we don't schedule twice.
    };

    socket.onclose = () => {
      if (this.disposed || this.socket !== socket) return;
      this.socket = null;
      this.clearCatchupTimer();
      this.inCatchup = false;
      this.scheduleReconnect();
    };
  }

  private scheduleReconnect(): void {
    if (this.disposed) return;
    if (!this.isOnlineFn()) {
      this.connectionStatus = 'offline';
      this.nextRetryMs = null;
      this.emit();
      return;
    }

    const delay = getReconnectDelayMs(
      this.reconnectAttempt,
      this.randomFn,
      this.opts.baseDelayMs,
      this.opts.maxDelayMs,
      this.opts.jitterMs,
    );
    this.reconnectAttempt += 1;
    this.connectionStatus = 'reconnecting';
    this.nextRetryMs = delay;
    this.emit();

    this.reconnectTimer = this.setTimerFn(() => {
      this.reconnectTimer = null;
      this.connectSocket();
    }, delay);
  }

  setPageVisibility(visible: boolean): void {
    this.pageVisible = visible;
    if (this.socket && this.socket.readyState === 1 && typeof this.socket.send === 'function') {
      try {
        this.socket.send(JSON.stringify({ type: 'visibility', visible }));
      } catch {
        // Ignore visibility send failures.
      }
    }
  }

  retry(): void {
    if (this.disposed) return;
    this.clearReconnectTimer();
    this.reconnectAttempt = 0;
    if (!this.hasLoadedOnce) {
      void this.start();
      return;
    }
    this.connectionStatus = this.isOnlineFn() ? 'reconnecting' : 'offline';
    this.nextRetryMs = null;
    this.emit();
    this.connectSocket();
  }

  dispose(): void {
    this.disposed = true;
    this.clearReconnectTimer();
    this.clearCatchupTimer();
    this.closeSocket();
    if (this.removeNetworkListeners) {
      this.removeNetworkListeners();
      this.removeNetworkListeners = null;
    }
  }
}
