/** Adding matches from a file (a match sent from another phone, or a backup) without replacing anything. */
import type { Backup } from './backup';
import { playerNameKey } from './players';
import type { Match, Player } from './types';

export interface MergePlan {
  /** Players from the file that aren't on this phone yet. */
  newPlayers: Player[];
  /** Matches to save: new ones, and newer versions of ones already here (with player ids for this phone). */
  matches: Match[];
  added: number;
  updated: number;
  /** Already here, the same or newer. */
  unchanged: number;
  /** Each player in the file, by this phone's name for them, and whether they are new here. */
  players: { name: string; isNew: boolean }[];
}

/**
 * Plan adding a file's data to this phone's. A player in the file is the same player here when the id
 * matches (the same phone, or a restored backup) or, failing that, the name does; otherwise they are
 * added. A match already here (same id) is replaced only by a newer version.
 */
export function planMerge(current: { players: readonly Player[]; matches: readonly Match[] }, file: Backup, now = Date.now()): MergePlan {
  const playerIdFor = new Map<string, string>();
  const newPlayers: Player[] = [];
  const players: MergePlan['players'] = [];
  for (const p of file.players) {
    const here = current.players.find((q) => q.id === p.id) ?? current.players.find((q) => playerNameKey(q.name) === playerNameKey(p.name));
    if (here) {
      playerIdFor.set(p.id, here.id);
      players.push({ name: here.name, isNew: false });
    } else {
      // Listed after this phone's own players.
      newPlayers.push({ ...p, createdAt: now + newPlayers.length });
      playerIdFor.set(p.id, p.id);
      players.push({ name: p.name, isNew: true });
    }
  }

  const plan: MergePlan = { newPlayers, matches: [], added: 0, updated: 0, unchanged: 0, players };
  for (const m of file.matches) {
    const match = { ...m, playerId: playerIdFor.get(m.playerId) ?? m.playerId };
    const here = current.matches.find((q) => q.id === m.id);
    if (!here) plan.added += 1;
    else if (match.updatedAt > here.updatedAt) plan.updated += 1;
    else {
      plan.unchanged += 1;
      continue;
    }
    plan.matches.push(match);
  }
  return plan;
}
