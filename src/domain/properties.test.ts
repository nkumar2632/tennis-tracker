/**
 * Property-based tests: fast-check generates random point logs in every format and checks rules that
 * must always hold, whatever happens in the match.
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { FORMAT_PRESETS, isFinishedSetScore, setsToWin } from './format';
import { MatchLogError, appendPoint, awardCurrentGame, deletePoint, editPoint, insertPoint, recordFault, replaceLog, setServer, undo, type PointEdit } from './log';
import { pointsOf } from './match';
import { replay, type GameItem, type GameSummary } from './replay';
import { isBreakPoint, pointStakes, serverOf, setsWon, type ScoreState } from './scoring';
import { simulateMatch } from './simulate';
import { computeStats, chartedSetNumbers } from './stats';
import { newMatch } from './test-helpers';
import type { Ending, LogEntry, Match, MatchFormat, Side } from './types';
import { RETURN_STROKES, STROKES, isPoint, isReturnStroke, isServeEnding, otherSide } from './types';

const ENDINGS: Ending[] = ['ace', 'unreturned', 'double_fault', 'winner', 'forced_error', 'unforced_error'];

// Enough runs that tiebreaks, match tiebreaks and finished matches all show up in every test run.
fc.configureGlobal({ numRuns: 300 });

const formatArb: fc.Arbitrary<MatchFormat> = fc
  .tuple(fc.constantFrom(...Object.values(FORMAT_PRESETS)), fc.boolean())
  .map(([preset, noAd]) => ({ ...preset, noAd }));

const editArb: fc.Arbitrary<PointEdit> = fc
  .record({
    ending: fc.constantFrom(...ENDINGS),
    endedBy: fc.constantFrom('player' as const, 'opponent' as const),
    serve: fc.constantFrom(1 as const, 2 as const),
    stroke: fc.option(fc.constantFrom(...STROKES), { nil: undefined }),
  })
  .map((e) => {
    const edit: PointEdit = { ending: e.ending, endedBy: e.endedBy, serve: e.ending === 'double_fault' ? 2 : e.serve };
    // Rally endings take any stroke; an unreturned serve only the side of the missed return.
    const fits = e.ending === 'unreturned' ? RETURN_STROKES.includes(e.stroke!) : !isServeEnding(e.ending);
    if (e.stroke && fits) edit.stroke = e.stroke;
    return edit;
  });

type EventInput = { kind: 'game_awarded' | 'server_changed'; side: Side };
const eventArb: fc.Arbitrary<EventInput> = fc.record({
  kind: fc.constantFrom('game_awarded' as const, 'server_changed' as const),
  side: fc.constantFrom('player' as const, 'opponent' as const),
});
// Mostly points, with the odd correction (an awarded game or a change of server).
const entryArb = fc.oneof({ weight: 15, arbitrary: editArb }, { weight: 1, arbitrary: eventArb });

/** A normalized match: random points (and corrections), cut off where the match ends. */
const matchArb: fc.Arbitrary<Match> = fc
  .record({
    format: formatArb,
    firstServer: fc.constantFrom('player' as const, 'opponent' as const),
    // Mix short logs with full-length matches (fast-check's default arrays are only a few items long).
    entries: fc.oneof(
      fc.array(entryArb, { maxLength: 40 }),
      fc.array(entryArb, { minLength: 150, maxLength: 400, size: 'max' }),
    ),
  })
  .map(({ format, firstServer, entries }) => {
    const base = newMatch(format, { firstServer });
    const log: LogEntry[] = entries.map((e, i): LogEntry => {
      if ('kind' in e) {
        return e.kind === 'game_awarded'
          ? { id: `e${i}`, kind: 'game_awarded', winner: e.side, loggedAt: i }
          : { id: `e${i}`, kind: 'server_changed', server: e.side, loggedAt: i };
      }
      return {
        id: `p${i}`,
        server: 'player',
        serve: e.serve,
        ending: e.ending,
        endedBy: e.endedBy ?? 'player',
        ...(e.stroke ? { stroke: e.stroke } : {}),
        loggedAt: i,
      };
    });
    const r = replay({ ...base, points: log });
    return replaceLog(base, log.slice(0, log.length - r.pointsAfterMatchEnd), 0);
  });

function assertLegal(format: MatchFormat, s: ScoreState): void {
  const won = setsWon(s);
  const needed = setsToWin(format);
  expect(s.completedSets.length).toBeLessThanOrEqual(format.bestOf);
  expect(won.player).toBeLessThanOrEqual(needed);
  expect(won.opponent).toBeLessThanOrEqual(needed);
  if (s.winner) {
    expect(won[s.winner]).toBe(needed);
    return;
  }
  for (const set of s.completedSets) {
    if (!set.matchTiebreak) expect(isFinishedSetScore(format, set.games)).toBe(true);
  }
  expect(isFinishedSetScore(format, s.games)).toBe(false);
  const { player: a, opponent: b } = s.points;
  if (s.tiebreak) {
    if (Math.max(a, b) >= s.tiebreak.target) expect(Math.abs(a - b)).toBeLessThanOrEqual(1);
  } else if (format.noAd) {
    expect(Math.max(a, b)).toBeLessThanOrEqual(3);
  } else if (Math.min(a, b) >= 3) {
    expect(Math.abs(a - b)).toBeLessThanOrEqual(1);
  } else {
    expect(Math.max(a, b)).toBeLessThanOrEqual(3);
  }
}

describe('scoring invariants', () => {
  it('the score is always legal', () => {
    fc.assert(
      fc.property(matchArb, (m) => {
        const r = replay(m);
        for (const rp of r.points) assertLegal(m.format, rp.after);
        for (const re of r.events) assertLegal(m.format, re.after);
      }),
    );
  });

  it('what a point was worth (game, set, match, break point) matches what winning it did', () => {
    fc.assert(
      fc.property(matchArb, (m) => {
        for (const rp of replay(m).points) {
          const stakes = pointStakes(m.format, rp.before);
          const stake = stakes.find((s) => s.side === rp.winner);
          if (!rp.endsGame) expect(stake).toBeUndefined();
          else expect(stake?.wins).toBe(rp.endsMatch ? 'match' : rp.endsSet ? 'set' : 'game');
          // A break point is exactly the receiver's chance to win a regular game.
          const receiverStake = stakes.find((s) => s.side === rp.receiver);
          expect(receiverStake?.breakPoint ?? false).toBe(isBreakPoint(m.format, rp.before));
          expect(stakes.find((s) => s.side === rp.server)?.breakPoint ?? false).toBe(false);
        }
      }),
    );
  });

  it('servers alternate every game (a tiebreak counts as one game) and rotate correctly within tiebreaks', () => {
    fc.assert(
      fc.property(matchArb, (m) => {
        const r = replay(m);
        const eventOf = (it: GameItem) => (it.kind === 'event' ? r.events[it.index]!.event : null);
        // A server change before a game's first point sets that game's server.
        const changedAtStart = (game: GameSummary) => {
          let server: Side | undefined;
          for (const it of game.items) {
            if (it.kind === 'point') break;
            const ev = eventOf(it);
            if (ev?.kind === 'server_changed') server = ev.server;
          }
          return server;
        };
        // A change after the game's first point re-routes the rest of that game (tested separately).
        const changedMidGame = (game: GameSummary) =>
          game.items.some((it, k) => eventOf(it)?.kind === 'server_changed' && game.items.slice(0, k).some((x) => x.kind === 'point'));
        r.games.forEach((game, i) => {
          const set = changedAtStart(game);
          if (set) expect(game.server).toBe(set);
          else if (i > 0 && !changedMidGame(r.games[i - 1]!)) expect(game.server).toBe(otherSide(r.games[i - 1]!.server));
          if (changedMidGame(game)) return;
          game.pointIndices.forEach((pi, k) => {
            const { server, before } = r.points[pi]!;
            const last = m.format.tiebreakPoints - 1;
            // Fast4: the deciding point at 4-4 is served by the player who received first.
            const decider =
              game.kind === 'tiebreak' && !!m.format.tiebreakSuddenDeath && before.points.player === last && before.points.opponent === last;
            if (game.kind === 'game') expect(server).toBe(game.server);
            else if (decider) expect(server).toBe(otherSide(game.server));
            else expect(server).toBe(Math.floor((k + 1) / 2) % 2 === 0 ? game.server : otherSide(game.server));
          });
        });
      }),
    );
  });

  it('stored servers always match the rotation after any log operation', () => {
    fc.assert(
      fc.property(matchArb, (m) => {
        const r = replay(m);
        pointsOf(m).forEach((p, i) => expect(p.server).toBe(r.points[i]!.server));
      }),
    );
  });
});

describe('log operation invariants', () => {
  it('undo exactly reverses awarding a game or changing the server', () => {
    fc.assert(
      fc.property(matchArb, eventArb, (m, e) => {
        fc.pre(replay(m).final.winner === null);
        let after: Match;
        try {
          after = e.kind === 'game_awarded' ? awardCurrentGame(m, e.side, 10_000, 'new') : setServer(m, e.side, 10_000, 'new');
        } catch (err) {
          // A server change re-scores the current game's aces and double faults; it is refused when that
          // would end the match before the last logged point (see corrections.test.ts).
          if (err instanceof MatchLogError) return fc.pre(false);
          throw err;
        }
        fc.pre(after.points.length === m.points.length + 1); // a server change can be a no-op
        expect(undo(after, 10_001).points).toEqual(m.points);
      }),
    );
  });

  it('undo exactly reverses logging a point', () => {
    fc.assert(
      fc.property(matchArb, editArb, (m, edit) => {
        fc.pre(replay(m).final.winner === null);
        const before = edit.serve === 2 ? recordFault(m, 1) : m;
        // Only the receiver hits a return.
        const { stroke, ...rest } = edit;
        const serverHitReturn = !isServeEnding(edit.ending) && isReturnStroke(stroke) && edit.endedBy === serverOf(replay(before).final);
        const after = appendPoint(before, serverHitReturn || !stroke ? rest : edit, 10_000, 'new');
        const undone = undo(after, 10_001);
        expect(undone.points).toEqual(before.points);
        expect(undone.pendingFault).toBe(before.pendingFault);
        expect(undone.status).toBe(before.status);
      }),
    );
  });

  it('editing a point to its own values changes nothing', () => {
    fc.assert(
      fc.property(matchArb, fc.nat(), (m, n) => {
        const points = pointsOf(m);
        fc.pre(points.length > 0);
        const p = points[n % points.length]!;
        const edit: PointEdit = { serve: p.serve, ending: p.ending, endedBy: p.endedBy };
        if (p.stroke) edit.stroke = p.stroke;
        expect(editPoint(m, p.id, edit, 9).points).toEqual(m.points);
      }),
    );
  });

  it('deleting a point and inserting it back restores the log', () => {
    fc.assert(
      fc.property(matchArb, fc.nat(), (m, n) => {
        fc.pre(m.points.length > 1);
        const i = n % (m.points.length - 1);
        const p = m.points[i]!;
        fc.pre(isPoint(p));
        const next = m.points[i + 1]!;
        let removed: Match;
        try {
          removed = deletePoint(m, p.id, 9);
        } catch {
          return; // deleting can legitimately end the match early; nothing to restore
        }
        const edit: PointEdit = { serve: p.serve, ending: p.ending, endedBy: p.endedBy };
        if (p.stroke) edit.stroke = p.stroke;
        const restored = insertPoint(removed, next.id, edit, 9, p.id);
        expect(restored.points.map(({ loggedAt: _, ...rest }) => rest)).toEqual(
          m.points.map(({ loggedAt: _, ...rest }) => rest),
        );
      }),
    );
  });
});

describe('stat invariants', () => {
  it('serve and return stats mirror each other and add up', () => {
    fc.assert(
      fc.property(matchArb, (m) => {
        const s = computeStats(replay(m));
        const { player: P, opponent: O } = s;
        expect(P.pointsWon + O.pointsWon).toBe(s.totalPoints);
        expect(P.serve.firstServeIn.den + O.serve.firstServeIn.den).toBe(s.totalPoints);
        for (const [sv, rt] of [
          [P, O],
          [O, P],
        ] as const) {
          expect(sv.serve.firstServePointsWon.den).toBe(sv.serve.firstServeIn.num);
          expect(sv.serve.firstServePointsWon.den).toBe(rt.return.pointsWonVsFirstServe.den);
          expect(sv.serve.firstServePointsWon.num + rt.return.pointsWonVsFirstServe.num).toBe(
            sv.serve.firstServePointsWon.den,
          );
          expect(sv.serve.secondServePointsWon.num + rt.return.pointsWonVsSecondServe.num).toBe(
            sv.serve.secondServePointsWon.den,
          );
          expect(sv.serve.serviceGamesHeld.den).toBe(rt.return.returnGamesWon.den);
          expect(sv.serve.serviceGamesHeld.num + rt.return.returnGamesWon.num).toBe(sv.serve.serviceGamesHeld.den);
          expect(sv.breakPoints.saved.num + rt.breakPoints.converted.num).toBe(sv.breakPoints.saved.den);
          expect(rt.return.returnInPlay.den).toBe(sv.serve.firstServeIn.den - sv.serve.doubleFaults);
          expect(sv.serve.doubleFaultsOnPressure).toBeLessThanOrEqual(sv.serve.doubleFaults);
          expect(sv.response.consolidation.den).toBe(rt.response.breakBack.den);
        }
        expect(P.pressure.pressurePointsWon.num + O.pressure.pressurePointsWon.num).toBe(
          P.pressure.pressurePointsWon.den,
        );
        expect(P.pressure.pressurePointsWon.den + P.pressure.otherPointsWon.den).toBe(s.totalPoints);
      }),
    );
  });

  it('per-set stats add up to the match', () => {
    fc.assert(
      fc.property(matchArb, (m) => {
        const r = replay(m);
        const whole = computeStats(r);
        const sets = chartedSetNumbers(r).map((n) => computeStats(r, { setNumber: n }));
        const sum = (f: (s: typeof whole) => number) => sets.reduce((acc, s) => acc + f(s), 0);
        expect(sum((s) => s.totalPoints)).toBe(whole.totalPoints);
        expect(sum((s) => s.player.pointsWon)).toBe(whole.player.pointsWon);
        expect(sum((s) => s.opponent.serve.aces)).toBe(whole.opponent.serve.aces);
        expect(sum((s) => s.player.rally.unforcedErrors)).toBe(whole.player.rally.unforcedErrors);
        expect(sum((s) => s.player.serve.serviceGamesHeld.den)).toBe(whole.player.serve.serviceGamesHeld.den);
      }),
    );
  });
});

describe('simulated matches', () => {
  it('run to completion in every format', () => {
    for (const format of Object.values(FORMAT_PRESETS)) {
      for (const seed of [1, 2, 3]) {
        const m = simulateMatch(newMatch(format), seed, { now: 0 });
        expect(m.status).toBe('completed');
        expect(replay(m).final.winner).not.toBeNull();
      }
    }
  });
});
