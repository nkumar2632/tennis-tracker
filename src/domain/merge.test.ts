import { describe, expect, it } from 'vitest';
import { makeBackup, makeMatchFile, parseBackup } from './backup';
import { planMerge } from './merge';
import { newMatch, play } from './test-helpers';
import type { Match, Player } from './types';

const sam: Player = { id: 'p1', name: 'Sam', createdAt: 1 };
const maya: Player = { id: 'p2', name: 'Maya', createdAt: 2 };
const match = (id: string, playerId = 'p1', updatedAt = 10): Match => ({ ...play(newMatch(undefined, { playerId }), 'A pW:fh'), id, updatedAt });

describe('match files', () => {
  it('round-trips one match and its player, marked as a match file', () => {
    const file = makeMatchFile(sam, match('m1'), new Date('2026-12-06T12:00:00Z'));
    expect(file).toMatchObject({ kind: 'match', players: [sam], settings: {} });
    const parsed = parseBackup(JSON.stringify(file));
    expect(parsed).toEqual({ ok: true, backup: file });
  });

  it('is checked like a backup', () => {
    const file = makeMatchFile(sam, { ...match('m1'), playerId: 'someone-else' });
    expect(parseBackup(JSON.stringify(file))).toMatchObject({ ok: false, error: expect.stringMatching(/unknown player/) });
    expect(parseBackup(JSON.stringify({ ...file, kind: 'other' }))).toMatchObject({ ok: false, error: expect.stringMatching(/isn't a Tennis Tracker/) });
  });
});

describe('adding matches from a file', () => {
  it('adds a new match for a player already here, matched by name when the id differs', () => {
    const theirSam: Player = { id: 'other-phone', name: ' sam ', createdAt: 5 };
    const plan = planMerge({ players: [sam], matches: [] }, makeMatchFile(theirSam, match('m1', 'other-phone')));
    expect(plan).toMatchObject({ newPlayers: [], added: 1, updated: 0, unchanged: 0, players: [{ name: 'Sam', isNew: false }] });
    expect(plan.matches.map((m) => [m.id, m.playerId])).toEqual([['m1', 'p1']]);
  });

  it('adds a player who is new here, after the players already here', () => {
    const plan = planMerge({ players: [sam], matches: [] }, makeMatchFile(maya, match('m2', 'p2')), 1000);
    expect(plan.newPlayers).toEqual([{ ...maya, createdAt: 1000 }]);
    expect(plan.players).toEqual([{ name: 'Maya', isNew: true }]);
    expect(plan.matches[0]!.playerId).toBe('p2');
  });

  it('replaces a match already here only with a newer version', () => {
    const here = { players: [sam], matches: [match('m1', 'p1', 10)] };
    expect(planMerge(here, makeMatchFile(sam, match('m1', 'p1', 10)))).toMatchObject({ matches: [], unchanged: 1 });
    expect(planMerge(here, makeMatchFile(sam, match('m1', 'p1', 5)))).toMatchObject({ matches: [], unchanged: 1 });
    expect(planMerge(here, makeMatchFile(sam, match('m1', 'p1', 20)))).toMatchObject({ updated: 1, added: 0 });
  });

  it('adds a whole backup without touching what is already here', () => {
    const backup = makeBackup([sam, maya], [match('m1', 'p1', 10), match('m2', 'p2'), match('m3', 'p1')], {});
    const plan = planMerge({ players: [sam], matches: [match('m1', 'p1', 10)] }, backup, 1000);
    expect(plan).toMatchObject({ added: 2, updated: 0, unchanged: 1 });
    expect(plan.newPlayers.map((p) => p.name)).toEqual(['Maya']);
    expect(plan.players).toEqual([
      { name: 'Sam', isNew: false },
      { name: 'Maya', isNew: true },
    ]);
  });
});
