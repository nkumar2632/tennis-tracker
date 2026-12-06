/** Big points for the banner on the point-entry screen: break point, set point and match point. */
import type { Replay } from './replay';
import { currentSetNumber, pointStakes, type PointStake } from './scoring';
import type { Side } from './types';

export type BigPointKind = 'break' | 'set' | 'match';

export interface BigPoint {
  side: Side;
  /** Only the biggest is shown: match point, then set point, then break point. */
  kind: BigPointKind;
  /**
   * 1 for this side's first one in the current game (break point), set (set point) or match (match
   * point), 2 for the second, and so on. Only charted points count.
   */
  number: number;
}

function kindOf(stake: PointStake): BigPointKind | null {
  if (stake.wins === 'match') return 'match';
  if (stake.wins === 'set') return 'set';
  return stake.breakPoint ? 'break' : null;
}

/** Did `side` have a chance of this kind? A match point is also a set point, and either can be a break point. */
function hadChance(stakes: PointStake[], side: Side, kind: BigPointKind): boolean {
  const stake = stakes.find((s) => s.side === side);
  if (!stake) return false;
  if (kind === 'match') return stake.wins === 'match';
  if (kind === 'set') return stake.wins !== 'game';
  return stake.breakPoint;
}

/** The big points riding on the next point (none once the match is over), numbered. */
export function nextBigPoints(r: Replay): BigPoint[] {
  const { format, final } = r;
  const upcoming = pointStakes(format, final).flatMap((stake) => {
    const kind = kindOf(stake);
    return kind ? [{ side: stake.side, kind }] : [];
  });
  if (upcoming.length === 0) return [];

  // The next point belongs to the last game if it's unfinished, else to a game not started yet.
  const lastGame = r.games.at(-1);
  const gameNumber = lastGame && lastGame.winner === null ? lastGame.number : null;
  const setNumber = currentSetNumber(final);
  return upcoming.map(({ side, kind }) => {
    const inScope = r.points.filter((p) =>
      kind === 'match' ? true : kind === 'set' ? p.setNumber === setNumber : p.gameNumber === gameNumber,
    );
    const earlier = inScope.filter((p) => hadChance(pointStakes(format, p.before), side, kind)).length;
    return { side, kind, number: earlier + 1 };
  });
}
