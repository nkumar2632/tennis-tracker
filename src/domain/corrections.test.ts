import { describe, expect, it } from 'vitest';
import { makeBackup, parseBackup } from './backup';
import { pointsSheet } from './excel';
import { FORMAT_PRESETS } from './format';
import { describeEvent, resultLine } from './labels';
import { MatchLogError, appendPoint, awardCurrentGame, deletePoint, editPoint, endMatchEarly, recordFault, setServer, setStroke, suspendMatch, undo } from './log';
import { pointsOf } from './match';
import { matchInfo } from './report';
import { replay } from './replay';
import { setScoreLine } from './scoring';
import { computeStats } from './stats';
import { newMatch, play } from './test-helpers';
import type { Match } from './types';

const names = { player: 'Sam', opponent: 'Lee' };
let t = 1_000_000;
const award = (m: Match, side: 'player' | 'opponent') => awardCurrentGame(m, side, ++t, `award-${t}`);
const serve = (m: Match, side: 'player' | 'opponent') => setServer(m, side, ++t, `server-${t}`);

describe('awarding a game', () => {
  it('gives a missed game to one side: the score moves on and the serve passes, with nothing charted', () => {
    let m = play(newMatch(), 'gp'); // Sam held: 1-0, Lee to serve
    m = award(m, 'opponent');
    const r = replay(m);
    expect(r.final.games).toEqual({ player: 1, opponent: 1 });
    expect(r.games[1]).toMatchObject({ server: 'opponent', winner: 'opponent', awarded: true, pointIndices: [] });
    expect(r.events[0]!.event).toMatchObject({ kind: 'game_awarded', winner: 'opponent' });
    expect(describeEvent(r.events[0]!.event, names)).toBe('Game awarded to Lee (not charted)');
    // Sam serves next; points keep their numbers.
    m = play(m, 'p');
    expect(replay(m).points.at(-1)).toMatchObject({ index: 4, server: 'player' });
    expect(matchInfo(m, replay(m), names)).toContain('5 points charted, 1 game awarded without charting');
    // A match with only awarded games so far has started.
    const onlyAwarded = award(newMatch(), 'player');
    expect(resultLine(onlyAwarded, replay(onlyAwarded), names)).toBe('In progress · 1-0');
  });

  it('can finish a game already being charted; its points stay in the stats, the game itself does not', () => {
    const m = award(play(newMatch(), 'A A'), 'player');
    const r = replay(m);
    expect(r.final.games).toEqual({ player: 1, opponent: 0 });
    expect(r.games[0]).toMatchObject({ awarded: true, pointIndices: [0, 1] });
    const s = computeStats(r);
    expect(s.player.serve.aces).toBe(2);
    expect(s.player.serve.serviceGamesHeld).toEqual({ num: 0, den: 0 });
  });

  it('drops a pending fault, and carries on a suspended match', () => {
    const m = award(suspendMatch(recordFault(newMatch())), 'player');
    expect(m).toMatchObject({ pendingFault: false, status: 'in_progress' });
    expect(() => award(endMatchEarly(newMatch(), { kind: 'stopped' }), 'player')).toThrow(MatchLogError);
  });

  it('decides a set tiebreak or a match tiebreak without a made-up tiebreak score', () => {
    const tb = award(play(newMatch(), 'gp go '.repeat(6)), 'player');
    expect(setScoreLine(replay(tb).final, 'player')).toBe('7-6');
    let m = play(newMatch(FORMAT_PRESETS.twoSetsMatchTiebreak), 'gp*6 go*6');
    m = award(m, 'opponent');
    expect(replay(m).final.winner).toBe('opponent');
    expect(setScoreLine(replay(m).final, 'opponent')).toBe('0-6 6-0 [match tiebreak]');
    expect(m.status).toBe('completed');
  });

  it('can catch up a whole missed stretch, then charting carries on', () => {
    let m = newMatch(FORMAT_PRESETS.bestOf3);
    for (const side of ['player', 'opponent', 'player', 'player', 'opponent'] as const) m = award(m, side);
    m = play(m, 'o');
    const r = replay(m);
    expect(r.final.games).toEqual({ player: 3, opponent: 2 });
    expect(r.points[0]).toMatchObject({ index: 0, server: 'opponent', setNumber: 1 }); // 6th game: Lee serves
  });

  it('is undone like a point, and can be deleted from the timeline', () => {
    const before = play(newMatch(), 'gp p');
    const after = award(before, 'player');
    expect(undo(after).points).toEqual(before.points);
    expect(deletePoint(after, after.points.at(-1)!.id).points).toEqual(before.points);
    expect(() => editPoint(after, after.points.at(-1)!.id, { serve: 1, ending: 'ace' })).toThrow(MatchLogError);
    expect(() => setStroke(after, after.points.at(-1)!.id, 'forehand')).toThrow(MatchLogError);
  });
});

describe('changing the server', () => {
  it('is refused when re-scoring the current game would end the match before the last point', () => {
    // Lee won set 1 and leads 5-4; Sam serving goes 40-0 on aces, then deuce, then advantage on an ace.
    const late = newMatch(FORMAT_PRESETS.bestOf3, {
      startingScore: { completedSets: [{ games: { player: 3, opponent: 6 } }], games: { player: 4, opponent: 5 } },
    });
    const m = play(late, 'A A A o o o A');
    // If Lee was serving, those aces were Lee's: he'd have won the match on the 4th point, with points left over.
    expect(() => serve(m, 'opponent')).toThrow(MatchLogError);
    expect(() => serve(m, 'opponent')).toThrow('That change would end the match before the last logged point');
  });

  it('fixes who serves the current game, including points already charted in it', () => {
    // Sam was set to serve first, but Lee is serving: two points in, the parent notices.
    let m = play(newMatch(), 'A pU');
    m = serve(m, 'opponent');
    const r = replay(m);
    expect(m.points[0]).toMatchObject({ kind: 'server_changed', server: 'opponent' }); // at the start of this game
    expect(pointsOf(m).map((p) => p.server)).toEqual(['opponent', 'opponent']);
    expect(r.points[0]!.endedBy).toBe('opponent'); // the ace is Lee's now
    expect(r.games[0]!.server).toBe('opponent');
    // The rotation carries on from there: Lee holds, then Sam serves.
    m = play(m, 'o o p');
    expect(replay(m).games.map((g) => [g.server, g.winner])).toEqual([
      ['opponent', 'opponent'],
      ['player', null],
    ]);
  });

  it('leaves earlier games alone', () => {
    let m = play(newMatch(), 'gp go'); // Sam, then Lee served
    m = serve(m, 'opponent'); // game 3 should be Sam's, but Lee is serving it
    m = play(m, 'o');
    const r = replay(m);
    expect(r.games.map((g) => g.server)).toEqual(['player', 'opponent', 'opponent']);
    expect(pointsOf(m).slice(0, 8).map((p) => p.server)).toEqual([...Array(4).fill('player'), ...Array(4).fill('opponent')]);
  });

  it('replaces an earlier change for the same game, and setting it back removes the change', () => {
    let m = serve(play(newMatch(), 'gp'), 'player');
    expect(m.points.filter((e) => 'kind' in e)).toHaveLength(1);
    m = serve(m, 'opponent'); // back to the normal rotation
    expect(m.points.filter((e) => 'kind' in e)).toHaveLength(0);
    expect(replay(m).final).toMatchObject({ gameServer: 'opponent' });
  });

  it('sets who serves first in a tiebreak', () => {
    let m = play(newMatch(), 'gp go '.repeat(6) + 'p'); // 6-6, Sam served the first tiebreak point
    m = serve(m, 'opponent');
    const r = replay(m);
    expect(r.games.at(-1)).toMatchObject({ kind: 'tiebreak', server: 'opponent' });
    expect(r.points.at(-1)!.server).toBe('opponent');
  });

  it('is undone by Undo even though it went in at the start of the game', () => {
    const before = play(newMatch(), 'A pU');
    const after = serve(before, 'opponent');
    expect(undo(after).points).toEqual(before.points);
    expect(undo(undo(after)).points).toEqual(before.points.slice(0, 1));
  });

  it('keeps a match with corrections through a backup', () => {
    const m = award(serve(play(newMatch(), 'gp'), 'player'), 'opponent');
    const sam = { id: 'p1', name: 'Sam', createdAt: 1 };
    const parsed = parseBackup(JSON.stringify(makeBackup([sam], [m], {})));
    expect(parsed.ok && parsed.backup.matches[0]).toEqual(m);
    const broken = { ...m, points: [...m.points, { id: 'x', kind: 'game_awarded', winner: 'nobody', loggedAt: 1 }] };
    expect(parseBackup(JSON.stringify(makeBackup([sam], [broken as Match], {})))).toMatchObject({
      ok: false,
      error: expect.stringMatching(/invalid correction/),
    });
  });

  it('shows corrections in sequence in the Excel points sheet', () => {
    const m = play(award(serve(play(newMatch(), 'gp'), 'player'), 'opponent'), 'p');
    const rows = pointsSheet(replay(m), names).rows.slice(1);
    expect(rows.map((row) => row[0] ?? row[6])).toEqual([1, 2, 3, 4, 'Server changed: Sam serves', 'Game awarded to Lee (not charted)', 5]);
  });
});

it('a server change and a point logged after it are undone in turn', () => {
  let m = play(newMatch(), 'gp');
  m = serve(m, 'player');
  m = appendPoint(m, { ending: 'ace' }, ++t);
  expect(pointsOf(undo(m))).toHaveLength(4);
  expect(undo(undo(m)).points).toHaveLength(4);
});
