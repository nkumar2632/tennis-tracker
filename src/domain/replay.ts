import {
  awardGame,
  changeServer,
  currentSetNumber,
  initialScore,
  isBreakPoint,
  isPressurePoint,
  scorePoint,
  serverOf,
  type ScoreState,
} from './scoring';
import type { LogEntry, LogEvent, Match, MatchFormat, Point, Side, StartingScore } from './types';
import { isPoint, isServeEnding, otherSide } from './types';

/** Who won a point, from how it ended. Winners/aces/unreturned serves win; errors/double faults lose. */
export function pointWinner(point: Pick<Point, 'ending' | 'endedBy'>): Side {
  switch (point.ending) {
    case 'ace':
    case 'unreturned':
    case 'winner':
      return point.endedBy;
    case 'double_fault':
    case 'forced_error':
    case 'unforced_error':
      return otherSide(point.endedBy);
  }
}

export type GameKind = 'game' | 'tiebreak' | 'match_tiebreak';

export interface ReplayedPoint {
  point: Point;
  /** 0-based point number (corrections in the log are not counted). */
  index: number;
  /** 0-based position in the log. */
  logIndex: number;
  /** Server derived by the scoring engine (authoritative). */
  server: Side;
  receiver: Side;
  /** Who ended the point; for serve endings always the derived server. */
  endedBy: Side;
  winner: Side;
  /** 1-based set number in the match, counting late-start sets. */
  setNumber: number;
  /** 1-based index into `Replay.games`. */
  gameNumber: number;
  gameKind: GameKind;
  isBreakPoint: boolean;
  isPressure: boolean;
  before: ScoreState;
  after: ScoreState;
  endsGame: boolean;
  endsSet: boolean;
  endsMatch: boolean;
}

/** A correction in the log (a game awarded, a server change), with the score around it. */
export interface ReplayedEvent {
  event: LogEvent;
  /** 0-based position in the log. */
  logIndex: number;
  /** 1-based index into `Replay.games`: the game it belongs to. */
  gameNumber: number;
  before: ScoreState;
  after: ScoreState;
}

/** What happened in a game, in log order: indices into `Replay.points` or `Replay.events`. */
export type GameItem = { kind: 'point'; index: number } | { kind: 'event'; index: number };

export interface GameSummary {
  /** 1-based across all games with log entries (tiebreaks count as games). */
  number: number;
  setNumber: number;
  kind: GameKind;
  /** Server of a regular game; first server of a tiebreak. */
  server: Side;
  /** Null while the game is unfinished. */
  winner: Side | null;
  /** Given to the winner without (all of) its points being charted. */
  awarded: boolean;
  /** Indices into `Replay.points`. */
  pointIndices: number[];
  /** Points and corrections in log order. */
  items: GameItem[];
  /** Score when the game started. */
  before: ScoreState;
  /** Score when it ended; null while unfinished. */
  after: ScoreState | null;
}

export interface Replay {
  format: MatchFormat;
  points: ReplayedPoint[];
  events: ReplayedEvent[];
  games: GameSummary[];
  /** Score after the last scored point (or the starting score). */
  final: ScoreState;
  /** Log entries after the match was already won. Ignored for scoring; log edits never allow them. */
  pointsAfterMatchEnd: number;
}

export interface ReplayInput {
  format: MatchFormat;
  firstServer: Side;
  startingScore?: StartingScore;
  points: readonly LogEntry[];
}

function gameKindOf(state: ScoreState): GameKind {
  if (!state.tiebreak) return 'game';
  return state.tiebreak.kind === 'match' ? 'match_tiebreak' : 'tiebreak';
}

/** Walk the log through the scoring engine. Pure and cheap (a full match takes well under 1 ms). */
export function replay(input: ReplayInput | Match): Replay {
  const { format, firstServer, startingScore, points: log } = input;
  let state = initialScore(format, firstServer, startingScore);
  const replayed: ReplayedPoint[] = [];
  const events: ReplayedEvent[] = [];
  const games: GameSummary[] = [];
  let currentGame: GameSummary | null = null;
  let pointsAfterMatchEnd = 0;

  const openGame = (): GameSummary => {
    if (!currentGame) {
      currentGame = {
        number: games.length + 1,
        setNumber: currentSetNumber(state),
        kind: gameKindOf(state),
        server: state.tiebreak ? state.tiebreak.firstServer : state.gameServer,
        winner: null,
        awarded: false,
        pointIndices: [],
        items: [],
        before: state,
        after: null,
      };
      games.push(currentGame);
    }
    return currentGame;
  };

  log.forEach((entry, logIndex) => {
    if (state.winner) {
      pointsAfterMatchEnd += 1;
      return;
    }
    if (!isPoint(entry)) {
      const before = state;
      let game: GameSummary;
      if (entry.kind === 'server_changed') {
        // At the start of a game the game itself takes the new server; mid-game only the rest of it does.
        state = changeServer(state, entry.server);
        game = openGame();
        if (game.items.length === 0 || game.items.every((it) => it.kind === 'event')) {
          game.server = state.tiebreak ? state.tiebreak.firstServer : state.gameServer;
        }
      } else {
        game = openGame();
        const result = awardGame(format, state, entry.winner);
        game.awarded = true;
        game.winner = entry.winner;
        game.after = result.state;
        state = result.state;
        currentGame = null;
      }
      game.items.push({ kind: 'event', index: events.length });
      events.push({ event: entry, logIndex, gameNumber: game.number, before, after: state });
      return;
    }

    const point = entry;
    const server = serverOf(state);
    const game = openGame();
    game.pointIndices.push(replayed.length);
    game.items.push({ kind: 'point', index: replayed.length });
    // Serve endings always belong to the server, whatever was stored.
    const endedBy = isServeEnding(point.ending) ? server : point.endedBy;
    const winner = pointWinner({ ending: point.ending, endedBy });
    const result = scorePoint(format, state, winner);
    replayed.push({
      point,
      index: replayed.length,
      logIndex,
      server,
      receiver: otherSide(server),
      endedBy,
      winner,
      setNumber: currentSetNumber(state),
      gameNumber: game.number,
      gameKind: game.kind,
      isBreakPoint: isBreakPoint(format, state),
      isPressure: isPressurePoint(format, state),
      before: state,
      after: result.state,
      endsGame: result.gameWinner !== null,
      endsSet: result.setWinner !== null,
      endsMatch: result.matchWinner !== null,
    });
    if (result.gameWinner) {
      game.winner = result.gameWinner;
      game.after = result.state;
      currentGame = null;
    }
    state = result.state;
  });

  return { format, points: replayed, events, games, final: state, pointsAfterMatchEnd };
}

/** Log index where the current (unfinished) game starts: everything after the last game that ended. */
export function currentGameStart(r: Replay, logLength: number): number {
  const lastEnded = [...r.games].reverse().find((g) => g.winner !== null);
  if (!lastEnded) return 0;
  const lastItem = lastEnded.items.at(-1)!;
  const logIndex = lastItem.kind === 'point' ? r.points[lastItem.index]!.logIndex : r.events[lastItem.index]!.logIndex;
  return Math.min(logIndex + 1, logLength);
}
