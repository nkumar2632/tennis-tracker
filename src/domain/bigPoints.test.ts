import { describe, expect, it } from 'vitest';
import { nextBigPoints, type BigPoint } from './bigPoints';
import { FORMAT_PRESETS } from './format';
import { bigPointLabel, describeBigPoint } from './labels';
import { awardCurrentGame, setServer } from './log';
import { replay } from './replay';
import { initialScore, pointStakes, scorePoint } from './scoring';
import { newMatch, play } from './test-helpers';
import type { Match, MatchFormat, Side, StartingScore } from './types';

const AD = FORMAT_PRESETS.bestOf3;
const MTB = FORMAT_PRESETS.twoSetsMatchTiebreak;
const F4 = FORMAT_PRESETS.fast4;
const names = { player: 'Sam', opponent: 'Lee' };

/** A match joined late at this score; Sam serves first unless `firstServer` says otherwise. */
function at(format: MatchFormat, startingScore: StartingScore, firstServer: Side = 'player'): Match {
  return newMatch(format, { startingScore, firstServer });
}

const big = (m: Match): BigPoint[] => nextBigPoints(replay(m));
const bp = (side: Side, kind: BigPoint['kind'], number: number): BigPoint => ({ side, kind, number });

describe('what the next point is worth', () => {
  it('names the side that wins the game with it, and whether that is a break or the set or match', () => {
    const s = (seq: string, start = initialScore(AD, 'player')) =>
      seq.split('').reduce((st, c) => scorePoint(AD, st, c === 'p' ? 'player' : 'opponent').state, start);
    expect(pointStakes(AD, s(''))).toEqual([]);
    expect(pointStakes(AD, s('ppp'))).toEqual([{ side: 'player', wins: 'game', breakPoint: false }]);
    expect(pointStakes(AD, s('ooo'))).toEqual([{ side: 'opponent', wins: 'game', breakPoint: true }]);
    expect(pointStakes(AD, s('pppooo'))).toEqual([]); // deuce
  });
});

describe('big points', () => {
  it('numbers break points within the game and starts again in the next game', () => {
    let m = play(newMatch(), 'o o'); // 0-30, Sam serving
    expect(big(m)).toEqual([]);
    m = play(m, 'o');
    expect(big(m)).toEqual([bp('opponent', 'break', 1)]); // 0-40
    m = play(m, 'p');
    expect(big(m)).toEqual([bp('opponent', 'break', 2)]); // 15-40
    m = play(m, 'p');
    expect(big(m)).toEqual([bp('opponent', 'break', 3)]); // 30-40
    m = play(m, 'p');
    expect(big(m)).toEqual([]); // deuce
    m = play(m, 'o');
    expect(big(m)).toEqual([bp('opponent', 'break', 4)]); // advantage Lee
    m = play(m, 'o'); // Lee breaks; Lee serves game 2
    expect(big(m)).toEqual([]);
    m = play(m, 'p p p');
    expect(big(m)).toEqual([bp('player', 'break', 1)]);
    // A server's game point is not a big point.
    expect(big(play(newMatch(), 'p p p'))).toEqual([]);
  });

  it('shows a set point instead of a break point, numbered for each side through the set', () => {
    // 5-4 to Sam, Sam serving for the set.
    let m = play(at(AD, { completedSets: [], games: { player: 5, opponent: 4 } }), 'p p p');
    expect(big(m)).toEqual([bp('player', 'set', 1)]);
    m = play(m, 'o o');
    expect(big(m)).toEqual([bp('player', 'set', 3)]); // 40-30
    m = play(m, 'o o');
    expect(big(m)).toEqual([bp('opponent', 'break', 1)]); // advantage Lee: a break, not a set point
    m = play(m, 'o p p p'); // Lee breaks for 5-5; Sam 0-40 up on Lee's serve
    expect(big(m)).toEqual([bp('player', 'break', 1)]);
    m = play(m, 'p p p p'); // Sam breaks for 6-5 and goes 40-0 serving for the set again
    expect(big(m)).toEqual([bp('player', 'set', 4)]);
    // Receiving at 5-4: a set point (and a break point), shown as the set point.
    const receiving = play(at(AD, { completedSets: [], games: { player: 5, opponent: 4 } }, 'opponent'), 'p p p');
    expect(big(receiving)).toEqual([bp('player', 'set', 1)]);
  });

  it('shows set points in a tiebreak, never break points', () => {
    let m = at(AD, { completedSets: [], games: { player: 6, opponent: 6 } });
    m = play(m, 'p o p o p o p o p o p');
    expect(big(m)).toEqual([bp('player', 'set', 1)]); // 6-5
    m = play(m, 'o');
    expect(big(m)).toEqual([]); // 6-6
    m = play(m, 'p'); // 7-6, Lee serving
    expect(big(m)).toEqual([bp('player', 'set', 2)]);
  });

  it('counts match points through the whole match, including a match tiebreak', () => {
    // Sam won the first set and serves for the match at 5-4.
    let m = at(MTB, { completedSets: [{ games: { player: 6, opponent: 3 } }], games: { player: 5, opponent: 4 } });
    m = play(m, 'p p p');
    expect(big(m)).toEqual([bp('player', 'match', 1)]);
    m = play(m, 'o o o o o'); // Lee saves three match points and breaks: 5-5
    m = play(m, 'go o o o'); // Lee holds for 5-6, then 0-40 on Sam's serve
    expect(big(m)).toEqual([bp('opponent', 'set', 1)]);
    m = play(m, 'o'); // one set all: match tiebreak
    m = play(m, 'p*9');
    expect(big(m)).toEqual([bp('player', 'match', 4)]); // 9-0
    const lee = play(at(MTB, { completedSets: [{ games: { player: 6, opponent: 3 } }, { games: { player: 3, opponent: 6 } }], games: { player: 0, opponent: 0 } }), 'o*9');
    expect(big(lee)).toEqual([bp('opponent', 'match', 1)]);
    // Win by two: no match point at 9-9.
    expect(big(play(lee, 'p*9'))).toEqual([]);
  });

  it('gives both sides a big point on a no-ad deciding point or a sudden-death tiebreak point', () => {
    // Fast4, 3-2 to Sam, Sam serving: at 40-40 Sam serves for the set and Lee has a break point.
    const m = play(at(F4, { completedSets: [], games: { player: 3, opponent: 2 } }), 'o o o p p p');
    expect(big(m)).toEqual([bp('player', 'set', 1), bp('opponent', 'break', 4)]);
    // Fast4 tiebreak at 4-4: one point for the set either way.
    const tb = play(at(F4, { completedSets: [], games: { player: 3, opponent: 3 } }), 'p*4 o*4');
    expect(big(tb)).toEqual([bp('player', 'set', 5), bp('opponent', 'set', 1)]);
  });

  it('has none once the match is over', () => {
    const m = play(at(AD, { completedSets: [{ games: { player: 6, opponent: 3 } }], games: { player: 5, opponent: 0 } }), 'gp');
    expect(replay(m).final.winner).toBe('player');
    expect(big(m)).toEqual([]);
  });

  it('follows corrections: an awarded game ends the count, a server change moves the break points', () => {
    let m = play(newMatch(), 'o o o p'); // break point #2 coming for Lee
    m = awardCurrentGame(m, 'opponent', 50_000, 'award-1'); // Lee serves game 2
    m = play(m, 'p p p');
    expect(big(m)).toEqual([bp('player', 'break', 1)]);
    const switched = play(setServer(newMatch(), 'opponent', 50_000, 'server-1'), 'p p p');
    expect(big(switched)).toEqual([bp('player', 'break', 1)]);
  });

  it('labels them with the number from the second one on', () => {
    expect(bigPointLabel(bp('opponent', 'break', 1))).toBe('Break point');
    expect(bigPointLabel(bp('opponent', 'break', 2))).toBe('Break point #2');
    expect(describeBigPoint(bp('player', 'set', 3), names)).toBe('Set point #3 for Sam');
    expect(describeBigPoint(bp('player', 'match', 1), names)).toBe('Match point for Sam');
  });
});
