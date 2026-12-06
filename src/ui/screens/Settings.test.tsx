// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeBackup, makeMatchFile } from '../../domain/backup';
import { newMatch, play } from '../../domain/test-helpers';
import type { Match } from '../../domain/types';
import { db } from '../../storage/db';
import { listMatches, listPlayers } from '../../storage/repo';
import { renderAt, resetData, seed, spacedTaps } from '../test-utils';

const sam = { id: 'p1', name: 'Sam', createdAt: 1 };
const match = (id: string, playerId: string, opponentName: string): Match => ({
  ...play(newMatch(undefined, { playerId, opponentName }), 'A pW:fh S:br'),
  id,
});

beforeEach(async () => {
  await resetData();
  spacedTaps();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function pick(label: string, contents: object) {
  const file = new File([JSON.stringify(contents)], 'file.json', { type: 'application/json' });
  fireEvent.change(screen.getByLabelText(label), { target: { files: [file] } });
}

describe('adding matches from a file', () => {
  it("adds a match someone sent, for their player (a new player here), keeping this phone's matches", async () => {
    await seed(match('mine', 'p1', 'Lee'));
    renderAt('/settings');
    await screen.findByText('Players');
    await pick('Match file to add', makeMatchFile({ id: 'theirs-p', name: 'Maya', createdAt: 9 }, match('theirs', 'theirs-p', 'Kim')));
    const sheet = within(await screen.findByRole('dialog', { name: 'Add matches?' }));
    expect(sheet.getByText(/From a match file/)).toBeTruthy();
    expect(sheet.getByText('Maya')).toBeTruthy();
    expect(sheet.getByText('(new player)')).toBeTruthy();
    expect(sheet.getByText('1 match to add')).toBeTruthy();
    fireEvent.click(sheet.getByRole('button', { name: 'Add' }));
    expect(await screen.findByText('Done: added 1 match.')).toBeTruthy();
    expect((await listMatches(db)).map((m) => m.id).sort()).toEqual(['mine', 'theirs']);
    expect((await listPlayers(db)).map((p) => p.name)).toEqual(['Sam', 'Maya']);
  });

  it('matches the player by name and says when there is nothing new', async () => {
    renderAt('/settings');
    await screen.findByText('Players');
    const file = makeMatchFile({ id: 'other-phone', name: 'sam', createdAt: 9 }, match('m1', 'other-phone', 'Lee'));
    await pick('Match file to add', file);
    const sheet = within(await screen.findByRole('dialog', { name: 'Add matches?' }));
    expect(sheet.getByText('(already on this phone)')).toBeTruthy();
    fireEvent.click(sheet.getByRole('button', { name: 'Add' }));
    await waitFor(async () => expect((await listMatches(db)).map((m) => [m.id, m.playerId])).toEqual([['m1', 'p1']]));
    await screen.findByRole('button', { name: 'Back up all data (1 match)' }); // the screen has the new match
    await pick('Match file to add', file);
    expect(await screen.findByText('Nothing new to add: those matches are already on this phone.')).toBeTruthy();
  });

  it('adds a whole backup from another phone without replacing anything', async () => {
    await seed(match('mine', 'p1', 'Lee'));
    renderAt('/settings');
    await screen.findByText('Players');
    await pick('Match file to add', makeBackup([sam], [match('a', 'p1', 'Ana'), match('b', 'p1', 'Bo')], {}));
    const sheet = within(await screen.findByRole('dialog', { name: 'Add matches?' }));
    expect(sheet.getByText(/From a backup/)).toBeTruthy();
    fireEvent.click(sheet.getByRole('button', { name: 'Add' }));
    expect(await screen.findByText('Done: added 2 matches.')).toBeTruthy();
    expect(await listMatches(db)).toHaveLength(3);
  });

  it('will not restore (replace everything) from a single-match file', async () => {
    await seed(match('mine', 'p1', 'Lee'));
    renderAt('/settings');
    await screen.findByText('Players');
    await pick('Backup file', makeMatchFile(sam, match('theirs', 'p1', 'Kim')));
    expect((await screen.findByRole('alert')).textContent).toMatch(/That's a match file, not a backup/);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect((await listMatches(db)).map((m) => m.id)).toEqual(['mine']);
  });
});
