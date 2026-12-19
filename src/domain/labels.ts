/** Plain-language wording, so the timeline never needs codes like "1:FOR". */
import type { BigPoint, BigPointKind } from './bigPoints';
import { isFast4 } from './format';
import type { GameSummary, Replay, ReplayedPoint } from './replay';
import { setScoreLine, type ScoreState } from './scoring';
import type { BySide, Ending, EventType, LogEvent, Match, MatchFormat, Side, Stroke, Surface } from './types';
import { RETURN_STROKES, STROKES, isReturnStroke, isServeEnding, otherSide } from './types';

export const ENDING_LABELS: Record<Ending, string> = {
  ace: 'ace',
  unreturned: 'unreturned serve',
  double_fault: 'double fault',
  winner: 'winner',
  forced_error: 'forced error',
  unforced_error: 'unforced error',
};

export const STROKE_LABELS: Record<Stroke, string> = {
  forehand: 'forehand',
  backhand: 'backhand',
  volley: 'volley',
  overhead: 'overhead',
  drop_shot: 'drop shot',
  forehand_return: 'forehand return',
  backhand_return: 'backhand return',
  return: 'return',
};

/** Short labels for the shot buttons (four to a row on a phone). */
export const STROKE_BUTTON_LABELS: Record<Stroke, string> = {
  forehand: 'Forehand',
  backhand: 'Backhand',
  volley: 'Volley',
  overhead: 'Overhead',
  drop_shot: 'Drop shot',
  forehand_return: 'FH return',
  backhand_return: 'BH return',
  return: 'Return',
};

/** The shot buttons, always all shown in this order so the row never shifts (returns last). */
export const STROKE_BUTTONS: readonly Stroke[] = STROKES.filter((s) => s !== 'return');

export const EVENT_TYPE_LABELS: Record<EventType, string> = {
  hs_dual: 'HS dual match',
  usta: 'USTA',
  utr: 'UTR',
  practice: 'Practice',
};

export const SURFACE_LABELS: Record<Surface, string> = {
  hard: 'Hard',
  clay: 'Clay',
  grass: 'Grass',
};

/** e.g. "Sam: backhand unforced error", "Lee: ace (2nd serve)" or "Sam: unreturned serve to Lee's backhand". */
export function describePoint(rp: ReplayedPoint, names: BySide<string>): string {
  const { point } = rp;
  const who = names[rp.endedBy];
  let what = ENDING_LABELS[point.ending];
  if (point.stroke && point.ending === 'unreturned') {
    what += ` to ${names[rp.receiver]}'s ${point.stroke === 'forehand_return' ? 'forehand' : 'backhand'}`;
  } else if (point.stroke) what = `${STROKE_LABELS[point.stroke]} ${what}`;
  const secondServe = point.serve === 2 && point.ending !== 'double_fault' ? ' (2nd serve)' : '';
  return `${who}: ${what}${secondServe}`;
}

/**
 * The shot buttons that apply to a point (the others are shown greyed out): none for aces and double
 * faults; only the return sides for an unreturned serve; returns only when the receiver ended it.
 */
export function strokeChoices(rp: Pick<ReplayedPoint, 'point' | 'endedBy' | 'receiver'>): Stroke[] {
  if (rp.point.ending === 'unreturned') return [...RETURN_STROKES];
  if (isServeEnding(rp.point.ending)) return [];
  return rp.endedBy === rp.receiver ? [...STROKE_BUTTONS] : STROKE_BUTTONS.filter((s) => !isReturnStroke(s));
}

/** The question above the shot buttons, e.g. "Lee's unforced error: which shot?". */
export function strokeQuestion(rp: Pick<ReplayedPoint, 'point' | 'endedBy' | 'receiver'>, names: BySide<string>): string {
  if (rp.point.ending === 'unreturned') return `${names[rp.receiver]}'s missed return: which side?`;
  return `${names[rp.endedBy]}'s ${ENDING_LABELS[rp.point.ending]}: which shot?`;
}

/** e.g. "Best of 3 sets · 7-pt tiebreak at 6-6 · 10-pt match tiebreak for the 3rd set · no-ad". */
export function formatSummary(f: MatchFormat): string {
  const parts: string[] = [];
  if (isFast4(f)) parts.push('Fast4: best of 3 sets to 4 games');
  else if (f.bestOf === 1) parts.push(f.gamesPerSet === 8 ? '8-game pro set' : `One ${f.gamesPerSet}-game set`);
  else parts.push(f.gamesPerSet === 6 ? 'Best of 3 sets' : `Best of 3 sets to ${f.gamesPerSet} games`);
  const decider = f.tiebreakSuddenDeath ? `, deciding point at ${f.tiebreakPoints - 1}-${f.tiebreakPoints - 1}` : '';
  parts.push(`${f.tiebreakPoints}-pt tiebreak at ${f.tiebreakAt}-${f.tiebreakAt}${decider}`);
  if (f.bestOf === 3 && f.finalSetMatchTiebreak) parts.push(`${f.matchTiebreakPoints}-pt match tiebreak for the 3rd set`);
  if (f.noAd) parts.push('no-ad');
  return parts.join(' · ');
}

/** Completed sets plus the set in progress, e.g. "6-4 2-1" or "6-4 4-6 [7-5]". */
export function scoreLine(state: ScoreState, first: Side): string {
  const done = setScoreLine(state, first);
  if (state.winner) return done;
  const second = otherSide(first);
  const current = state.tiebreak?.kind === 'match'
    ? `[${state.points[first]}-${state.points[second]}]`
    : `${state.games[first]}-${state.games[second]}`;
  return done ? `${done} ${current}` : current;
}

/** One line for match lists, e.g. "Sam won 6-4 6-3" or "Stopped at 6-4 2-1". */
export function resultLine(match: Match, r: Replay, names: BySide<string>): string {
  const winner = r.final.winner;
  if (winner) return `${names[winner]} won ${setScoreLine(r.final, winner)}`;
  const score = scoreLine(r.final, 'player');
  switch (match.status) {
    case 'retired':
      return match.retiredSide ? `${names[match.retiredSide]} retired at ${score}` : `Retired at ${score}`;
    case 'stopped':
      return `Stopped at ${score}`;
    case 'suspended':
      return `Suspended at ${score}`;
    default:
      return r.games.length === 0 ? 'Not started' : `In progress · ${score}`;
  }
}

/** 1-based number of a game within its set (a set tiebreak is game 13 of a 6-game set). */
export function gameNumberInSet(game: GameSummary): number {
  return game.before.games.player + game.before.games.opponent + 1;
}

/** e.g. "Game awarded to Sam (not charted)" or "Server changed: Lee serves"; `short` drops the detail. */
export function describeEvent(event: LogEvent, names: BySide<string>, short = false): string {
  if (event.kind === 'game_awarded') return `Game awarded to ${names[event.winner]}${short ? '' : ' (not charted)'}`;
  return short ? `${names[event.server]} serving` : `Server changed: ${names[event.server]} serves`;
}

/** e.g. "Set 1 · Game 3 · Sam serving", "Set 2 · Tiebreak", "Match tiebreak". */
export function gameHeading(game: GameSummary, names: BySide<string>): string {
  if (game.kind === 'match_tiebreak') return 'Match tiebreak';
  if (game.kind === 'tiebreak') return `Set ${game.setNumber} · Tiebreak`;
  return `Set ${game.setNumber} · Game ${gameNumberInSet(game)} · ${names[game.server]} serving`;
}

const BIG_POINT_LABELS: Record<BigPointKind, string> = {
  break: 'Break point',
  set: 'Set point',
  match: 'Match point',
};

/** e.g. "Break point", "Set point #2" (the side's second of the set): the number shows from the second on. */
export function bigPointLabel(bp: BigPoint): string {
  return BIG_POINT_LABELS[bp.kind] + (bp.number > 1 ? ` #${bp.number}` : '');
}

/** e.g. "Break point #2 for Lee". */
export function describeBigPoint(bp: BigPoint, names: BySide<string>): string {
  return `${bigPointLabel(bp)} for ${names[bp.side]}`;
}

/** "Deuce" for the first deuce of a game, then "Deuce #2", "Deuce #3"... */
export function deuceLabel(n: number): string {
  return n > 1 ? `Deuce #${n}` : 'Deuce';
}
