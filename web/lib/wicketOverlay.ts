import type { Ball } from './types.ts';

export const WICKET_OVERLAY_DURATION_MS = 3_000;

export type WicketOverlayData = {
  seq: number;
  batter: string;
  howOut: string;
  bowler: string;
  score: string;
};

export function toWicketOverlayData(ball: Ball): WicketOverlayData {
  const batter = ball.playerOut ?? ball.striker ?? 'Batter';
  const howOut = ball.dismissalType ?? 'out';
  const bowler = ball.bowler ?? 'Bowler';
  return {
    seq: ball.seq,
    batter,
    howOut,
    bowler,
    score: `${ball.runs}/${ball.wickets}`,
  };
}

export type WicketEventSource = 'history' | 'replay' | 'live';

/**
 * Pure controller enforcing wicket overlay display rules:
 * - Never show for initial history or replayed balls after reconnect
 * - Never show twice for the same seq
 * - Never show for seq at or below the initial history baseline
 */
export class WicketOverlayTracker {
  private baselineSeq = 0;
  private baselineLocked = false;
  private seenSeqs = new Set<number>();

  setBaseline(seq: number) {
    if (this.baselineLocked) {
      if (seq > this.baselineSeq) this.baselineSeq = seq;
      return;
    }
    this.baselineSeq = Math.max(0, seq);
    this.baselineLocked = true;
  }

  /**
   * Returns overlay data when a ball should trigger the full-screen wicket screen,
   * or null when it must be suppressed.
   */
  consider(ball: Ball, source: WicketEventSource): WicketOverlayData | null {
    if (source !== 'live') {
      if (ball.seq > this.baselineSeq) this.baselineSeq = ball.seq;
      if (ball.wicket) this.seenSeqs.add(ball.seq);
      return null;
    }

    if (!ball.wicket) return null;
    if (ball.seq <= this.baselineSeq) return null;
    if (this.seenSeqs.has(ball.seq)) return null;

    this.seenSeqs.add(ball.seq);
    if (this.seenSeqs.size > 500) {
      const oldest = this.seenSeqs.values().next().value;
      if (oldest !== undefined) this.seenSeqs.delete(oldest);
    }
    return toWicketOverlayData(ball);
  }

  reset() {
    this.baselineSeq = 0;
    this.baselineLocked = false;
    this.seenSeqs.clear();
  }
}

export function shouldDismissOverlayOnKey(key: string): boolean {
  return key === 'Escape';
}
