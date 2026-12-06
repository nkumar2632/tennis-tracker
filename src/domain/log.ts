/**
 * Every change to a match's point log goes through these pure functions. Each returns a new Match
 * and re-derives everything downstream, so undo and edits "just work".
 */
import { newId } from './ids';
import { currentGameStart, replay, type Replay } from './replay';
import { serverOf } from './scoring';
import type { Ending, LogEntry, LogEvent, Match, MatchStatus, Point, Side, Stroke } from './types';
import { RETURN_STROKES, isPoint, isReturnStroke, isServeEnding } from './types';

export class MatchLogError extends Error {}

/** What the user chose for a point. The server (and endedBy for serve endings) is derived. */
export interface PointInput {
  ending: Ending;
  /** Required for winner / forced_error / unforced_error. Ignored for serve endings. */
  endedBy?: Side;
  stroke?: Stroke;
}

/** A full description of a point for edit/insert, including which serve it was played on. */
export interface PointEdit extends PointInput {
  serve: 1 | 2;
}

function validateInput(input: PointEdit): void {
  if (input.ending === 'double_fault' && input.serve !== 2) {
    throw new MatchLogError('A double fault is always on the second serve.');
  }
  if (!isServeEnding(input.ending) && !input.endedBy) {
    throw new MatchLogError('Say who hit the winner or made the error.');
  }
  checkStroke(input.ending, input.stroke);
}

/** Strokes are recorded for rally endings, and for an unreturned serve only as the missed return's side. */
function checkStroke(ending: Ending, stroke: Stroke | undefined): void {
  if (!stroke) return;
  if (ending === 'unreturned') {
    if (!RETURN_STROKES.includes(stroke)) throw new MatchLogError('For an unreturned serve, record the side of the missed return.');
  } else if (isServeEnding(ending)) {
    throw new MatchLogError('Strokes are only recorded for rally endings and unreturned serves.');
  }
}

/** Only the receiver hits a return. */
function checkReturnHitter(ending: Ending, stroke: Stroke | undefined, endedBy: Side, server: Side): void {
  if (!isServeEnding(ending) && isReturnStroke(stroke) && endedBy === server) {
    throw new MatchLogError("The server can't end a point with a return.");
  }
}

function makePoint(input: PointEdit, server: Side, id: string, loggedAt: number): Point {
  const point: Point = {
    id,
    server,
    serve: input.serve,
    ending: input.ending,
    endedBy: isServeEnding(input.ending) ? server : (input.endedBy as Side),
    loggedAt,
  };
  if (input.stroke) point.stroke = input.stroke;
  return point;
}

/** A match won on the court is always 'completed'; un-winning it (undo/edit) makes it resumable again. */
function statusAfter(prev: MatchStatus, matchWon: boolean): MatchStatus {
  if (matchWon) return 'completed';
  return prev === 'completed' ? 'in_progress' : prev;
}

/**
 * Replace the log: re-derive each point's server (and endedBy for serve endings), reject logs that
 * continue past the end of the match, and update status.
 */
export function replaceLog(match: Match, log: LogEntry[], now = Date.now()): Match {
  return withPoints(match, log, now);
}

function withPoints(match: Match, log: LogEntry[], now: number, pendingFault = match.pendingFault): Match {
  const r = replay({ ...match, points: log });
  if (r.pointsAfterMatchEnd > 0) {
    throw new MatchLogError(
      'That change would end the match before the last logged point. Delete the later points first.',
    );
  }
  const replayedAt = new Map(r.points.map((rp) => [rp.logIndex, rp]));
  const normalized = log.map((p, i): LogEntry => {
    if (!isPoint(p)) return p;
    const server = replayedAt.get(i)!.server;
    const endedBy = isServeEnding(p.ending) ? server : p.endedBy;
    return p.server === server && p.endedBy === endedBy ? p : { ...p, server, endedBy };
  });
  const matchWon = r.final.winner !== null;
  const next: Match = {
    ...match,
    points: normalized,
    pendingFault: matchWon ? false : pendingFault,
    status: statusAfter(match.status, matchWon),
    updatedAt: now,
  };
  if (next.status !== 'retired') delete next.retiredSide;
  return next;
}

function assertCanLog(match: Match, r: Replay): void {
  if (r.final.winner) throw new MatchLogError('The match is over.');
  if (match.status === 'retired' || match.status === 'stopped') {
    throw new MatchLogError('This match has ended. Resume it to keep charting.');
  }
}

/** First serve missed: the next point is played on the second serve. */
export function recordFault(match: Match, now = Date.now()): Match {
  assertCanLog(match, replay(match));
  if (match.pendingFault) throw new MatchLogError('Already on the second serve. Log a double fault instead.');
  return { ...match, pendingFault: true, updatedAt: now };
}

/** Log the next point. Serve number comes from whether a fault is pending. */
export function appendPoint(match: Match, input: PointInput, now = Date.now(), id = newId()): Match {
  const r = replay(match);
  assertCanLog(match, r);
  const edit: PointEdit = { ...input, serve: match.pendingFault ? 2 : 1 };
  validateInput(edit);
  const server = serverOf(r.final);
  if (edit.endedBy) checkReturnHitter(edit.ending, edit.stroke, edit.endedBy, server);
  const point = makePoint(edit, server, id, now);
  const next = withPoints(match, [...match.points, point], now, false);
  return next.status === 'suspended' ? { ...next, status: 'in_progress' } : next;
}

/**
 * Step back one tap. A pending fault is cleared first. Undoing a second-serve point (including a
 * double fault) returns to "second serve", because the fault itself really happened. A correction
 * (awarded game, server change) is undone like a point.
 */
export function undo(match: Match, now = Date.now()): Match {
  if (match.pendingFault) return { ...match, pendingFault: false, updatedAt: now };
  const index = lastActionIndex(match);
  if (index < 0) return match;
  const last = match.points[index]!;
  const rest = match.points.filter((_, i) => i !== index);
  return withPoints(match, rest, now, isPoint(last) && last.serve === 2);
}

/**
 * The log entry from the most recent tap: the last entry, unless a server change (which goes in at
 * the start of the current game) was made after it.
 */
export function lastActionIndex(match: Match): number {
  const log = match.points;
  let index = log.length - 1;
  log.forEach((e, i) => {
    if (!isPoint(e) && e.kind === 'server_changed' && e.loggedAt > log[index]!.loggedAt) index = i;
  });
  return index;
}

export function canUndo(match: Match): boolean {
  return match.pendingFault || match.points.length > 0;
}

function indexOfEntry(match: Match, id: string): number {
  const index = match.points.findIndex((p) => p.id === id);
  if (index < 0) throw new MatchLogError('That point no longer exists.');
  return index;
}

function pointAt(match: Match, pointId: string): { index: number; point: Point } {
  const index = indexOfEntry(match, pointId);
  const point = match.points[index]!;
  if (!isPoint(point)) throw new MatchLogError("That's a correction, not a point.");
  return { index, point };
}

/** Set or clear the optional stroke on a logged point. */
export function setStroke(match: Match, pointId: string, stroke: Stroke | undefined, now = Date.now()): Match {
  const { index, point } = pointAt(match, pointId);
  checkStroke(point.ending, stroke);
  checkReturnHitter(point.ending, stroke, point.endedBy, point.server);
  const updated: Point = { ...point };
  if (stroke) updated.stroke = stroke;
  else delete updated.stroke;
  const points = match.points.slice();
  points[index] = updated;
  return { ...match, points, updatedAt: now };
}

/** Change any past point. Later points are re-scored (and their servers re-derived). */
export function editPoint(match: Match, pointId: string, edit: PointEdit, now = Date.now()): Match {
  validateInput(edit);
  const { index, point: old } = pointAt(match, pointId);
  const points = match.points.slice();
  points[index] = makePoint(edit, old.server, old.id, old.loggedAt);
  return withPoints(match, points, now);
}

/** Delete a point, or a correction (awarded game, server change). Later points are re-scored. */
export function deletePoint(match: Match, entryId: string, now = Date.now()): Match {
  const index = indexOfEntry(match, entryId);
  const points = match.points.filter((_, i) => i !== index);
  return withPoints(match, points, now);
}

/** Insert a missed point before the given log entry (or at the end when `beforePointId` is null). */
export function insertPoint(
  match: Match,
  beforePointId: string | null,
  edit: PointEdit,
  now = Date.now(),
  id = newId(),
): Match {
  validateInput(edit);
  const index = beforePointId === null ? match.points.length : indexOfEntry(match, beforePointId);
  const neighbor = match.points[index] ?? match.points[index - 1];
  // Placeholder server: withPoints re-derives it.
  const point = makePoint(edit, 'player', id, neighbor?.loggedAt ?? now);
  const points = [...match.points.slice(0, index), point, ...match.points.slice(index)];
  return withPoints(match, points, now);
}

/**
 * Give the current game to `winner` without charting (the rest of) it, e.g. a game that was missed.
 * Points already charted in it stay in the stats. A pending fault is dropped with the game.
 */
export function awardCurrentGame(match: Match, winner: Side, now = Date.now(), id = newId()): Match {
  assertCanLog(match, replay(match));
  const event: LogEvent = { id, kind: 'game_awarded', winner, loggedAt: now };
  const next = withPoints(match, [...match.points, event], now, false);
  return next.status === 'suspended' ? { ...next, status: 'in_progress' } : next;
}

/**
 * `server` serves the current game: the change goes in at the start of this game, so points already
 * charted in it are re-scored with the right server, and the rotation continues from there. Earlier
 * games stay as they were. Replaces any earlier change for this game.
 */
export function setServer(match: Match, server: Side, now = Date.now(), id = newId()): Match {
  const r = replay(match);
  assertCanLog(match, r);
  const start = currentGameStart(r, match.points.length);
  const kept = match.points.filter((e, i) => i < start || isPoint(e) || e.kind !== 'server_changed');
  const atStart = replay({ ...match, points: kept.slice(0, start) }).final;
  if (serverOf(atStart) === server) return withPoints(match, kept, now);
  const event: LogEvent = { id, kind: 'server_changed', server, loggedAt: now };
  return withPoints(match, [...kept.slice(0, start), event, ...kept.slice(start)], now);
}

/** End a match early. Retirements count in the win/loss record; stopped matches do not. */
export function endMatchEarly(
  match: Match,
  reason: { kind: 'retired'; retiredSide: Side } | { kind: 'stopped' },
  now = Date.now(),
): Match {
  if (replay(match).final.winner) throw new MatchLogError('The match is already complete.');
  const next: Match = { ...match, pendingFault: false, updatedAt: now, status: reason.kind };
  if (reason.kind === 'retired') next.retiredSide = reason.retiredSide;
  else delete next.retiredSide;
  return next;
}

/** Pause a match to finish another day. It stays resumable. */
export function suspendMatch(match: Match, now = Date.now()): Match {
  if (replay(match).final.winner) throw new MatchLogError('The match is already complete.');
  return { ...match, status: 'suspended', updatedAt: now };
}

/** Reopen a suspended, retired or stopped match for charting. */
export function resumeMatch(match: Match, now = Date.now()): Match {
  if (replay(match).final.winner) throw new MatchLogError('The match is already complete.');
  const next: Match = { ...match, status: 'in_progress', updatedAt: now };
  delete next.retiredSide;
  return next;
}
