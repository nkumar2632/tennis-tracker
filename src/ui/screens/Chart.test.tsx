// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FORMAT_PRESETS } from '../../domain/format';
import { endMatchEarly } from '../../domain/log';
import { pointsOf } from '../../domain/match';
import { replay } from '../../domain/replay';
import { newMatch, play } from '../../domain/test-helpers';
import { db } from '../../storage/db';
import { getMatch, getSetting } from '../../storage/repo';
import { renderAt, resetData, seed, spacedTaps } from '../test-utils';

const match = { ...newMatch(FORMAT_PRESETS.bestOf3, { opponentName: 'Lee' }), id: 'm1' };
const tap = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const statusText = () => screen.getAllByRole('status').map((el) => el.textContent).join(' | ');
const lastPoint = () => document.querySelector('.lastpoint')!.textContent;
const stored = async () => (await getMatch(db, 'm1'))!;

beforeEach(async () => {
  await resetData();
  spacedTaps();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function openChart(m = match) {
  await seed(m);
  const view = renderAt('/match/m1/chart');
  await screen.findByText('Sam', { selector: '.sb-name' }); // settings (the name) have loaded
  return view;
}

describe('point entry', () => {
  it('logs a point with one tap, confirms it, and saves it', async () => {
    await openChart();
    expect(lastPoint()).toContain('Ready for the first point');
    tap('Sam winner');
    expect(lastPoint()).toContain('✓ Point 1 · Sam: winner');
    expect(within(screen.getByLabelText('Score')).getByText('15')).toBeTruthy();
    await waitFor(async () => expect((await stored()).points).toHaveLength(1));
    expect(await getSetting(db, 'activeMatchId')).toBe('m1');
  });

  it('shows the second serve clearly after a fault, then logs a double fault', async () => {
    await openChart();
    tap('Fault');
    expect(statusText()).toContain('2ND SERVE · Sam serving');
    expect(screen.queryByRole('button', { name: 'Fault' })).toBeNull();
    tap('Double fault');
    expect(lastPoint()).toContain('Sam: double fault');
    expect(statusText()).toContain('1st serve');
    await waitFor(async () => expect((await stored()).points[0]).toMatchObject({ serve: 2, ending: 'double_fault' }));
  });

  it('logs a second-serve rally point in two taps', async () => {
    await openChart();
    tap('Fault');
    tap('Lee unforced error');
    expect(lastPoint()).toContain('Lee: unforced error (2nd serve)');
  });

  it('reads top to bottom in the order a point is charted: serve, how it ended, which shot', async () => {
    await openChart();
    tap('Lee unforced error');
    const order = [
      screen.getByRole('button', { name: 'Fault' }),
      screen.getByRole('button', { name: 'Sam winner' }),
      screen.getByLabelText('Shot that ended the last point'),
      screen.getByRole('button', { name: /Undo/ }),
    ];
    for (let i = 1; i < order.length; i++) {
      expect(order[i - 1]!.compareDocumentPosition(order[i]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });

  it('asks which shot ended the point, with every shot always in the same place and the returns last', async () => {
    await openChart();
    tap('Lee unforced error');
    const strokes = screen.getByLabelText('Shot that ended the last point');
    expect(strokes.textContent).toContain("Lee's unforced error: which shot?");
    const chips = within(strokes).getAllByRole('button');
    expect(chips.map((b) => b.textContent)).toEqual(['Forehand', 'Backhand', 'Volley', 'Overhead', 'Drop shot', 'FH return', 'BH return']);
    expect(chips.every((b) => !(b as HTMLButtonElement).disabled)).toBe(true);
    tap('Backhand return');
    expect(lastPoint()).toContain('Lee: backhand return unforced error');
    tap('Backhand return'); // tapping again clears it
    expect(lastPoint()).toContain('Lee: unforced error');
  });

  it("greys out the returns for the server's shot, and asks only the side after Unreturned", async () => {
    await openChart();
    const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;
    tap('Sam winner');
    expect(button('Forehand').disabled).toBe(false);
    expect(button('Forehand return').disabled).toBe(true);
    tap('Fault');
    expect(screen.queryByRole('button', { name: 'Forehand' })).toBeNull();
    tap('Unreturned');
    expect(screen.getByLabelText('Shot that ended the last point').textContent).toContain("Lee's missed return: which side?");
    expect(button('Forehand').disabled).toBe(true);
    expect(button('Backhand return').disabled).toBe(false);
    tap('Backhand return');
    expect(lastPoint()).toContain("Sam: unreturned serve to Lee's backhand (2nd serve)");
    await waitFor(async () => expect(pointsOf(await stored()).at(-1)!.stroke).toBe('backhand_return'));
    tap('Ace');
    expect(screen.queryByRole('button', { name: 'Forehand' })).toBeNull();
  });

  it('the next tap moves on: the stroke strip never blocks', async () => {
    await openChart();
    tap('Sam winner');
    tap('Lee winner');
    expect(lastPoint()).toContain('Point 2 · Lee: winner');
  });

  it('undoes one tap at a time and says what was undone', async () => {
    await openChart();
    tap('Sam winner');
    tap('Fault');
    tap(/Undo/);
    expect(statusText()).toContain('Undid the fault');
    tap(/Undo/);
    expect(statusText()).toContain('Undid point 1 (Sam: winner)');
    expect(lastPoint()).toContain('Ready for the first point');
    await waitFor(async () => expect((await stored()).points).toHaveLength(0));
  });

  it('returns to the second serve when undoing a double fault', async () => {
    await openChart();
    tap('Fault');
    tap('Double fault');
    tap(/Undo/);
    expect(statusText()).toContain('2ND SERVE');
  });

  it('ignores an accidental double tap', async () => {
    vi.spyOn(performance, 'now').mockReturnValue(5000);
    await openChart();
    tap('Sam winner');
    tap('Sam winner');
    expect(lastPoint()).toContain('Point 1 ·');
    await waitFor(async () => expect((await stored()).points).toHaveLength(1));
  });

  it('shows the result when the match is won and hides the entry buttons', async () => {
    await openChart({ ...play(newMatch(FORMAT_PRESETS.proSet8, { opponentName: 'Lee' }), 'gp*7 p p p'), id: 'm1' });
    tap('Sam winner');
    expect(screen.getAllByText('Sam won 8-0').length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'Ace' })).toBeNull();
    expect(screen.getByRole('button', { name: /Undo/ })).toBeTruthy();
  });

  it('still asks which shot won the match on the last point, and saves it', async () => {
    await openChart({ ...play(newMatch(FORMAT_PRESETS.proSet8, { opponentName: 'Lee' }), 'gp*7 p p p'), id: 'm1' });
    tap('Sam winner'); // match point won
    expect(screen.getAllByText('Sam won 8-0').length).toBeGreaterThan(0);
    const strokes = screen.getByLabelText('Shot that ended the last point');
    expect(strokes.textContent).toContain("Sam's winner: which shot?");
    fireEvent.click(within(strokes).getByRole('button', { name: 'Forehand' }));
    expect(lastPoint()).toContain('Sam: forehand winner');
    await waitFor(async () => expect(pointsOf(await stored()).at(-1)).toMatchObject({ stroke: 'forehand' }));
  });

  it('asks nothing after a match that ended early', async () => {
    await openChart({ ...endMatchEarly(play(match, 'pU'), { kind: 'stopped' }), id: 'm1' });
    expect(screen.getByLabelText('Shot that ended the last point').textContent).toBe('');
  });

  it('shows a banner on break points, numbered within the game, alongside the second serve', async () => {
    await openChart({ ...play(match, 'o o'), id: 'm1' });
    expect(statusText()).toContain('1st serve · Sam serving');
    tap('Lee winner');
    expect(statusText()).toBe('Break point for Lee');
    tap('Sam winner');
    expect(statusText()).toBe('Break point #2 for Lee');
    tap('Fault');
    expect(statusText()).toBe('2ND SERVEBreak point #2 for Lee');
    tap('Lee unforced error'); // 30-40
    expect(statusText()).toBe('Break point #3 for Lee');
    tap('Sam winner'); // deuce
    expect(statusText()).toBe('Deuce1st serve');
  });

  it('numbers the deuces in a game with advantage scoring, also on a second serve', async () => {
    await openChart({ ...play(match, 'p p p o o'), id: 'm1' }); // 40-30
    expect(document.querySelector('.deuce-pill')).toBeNull();
    tap('Lee winner'); // deuce
    expect(statusText()).toBe('Deuce1st serve'); // the scoreboard's dot shows who serves
    expect(document.querySelector('.sb-player .sb-serve')!.getAttribute('aria-label')).toBe('serving');
    tap('Sam winner'); // advantage Sam
    expect(document.querySelector('.deuce-pill')).toBeNull();
    tap('Lee winner'); // back to deuce
    expect(document.querySelector('.deuce-pill')!.textContent).toBe('Deuce #2');
    tap('Fault');
    expect(statusText()).toBe('Deuce #22ND SERVE');
    tap('Sam winner'); // advantage Sam: the usual line again
    expect(statusText()).toBe('1st serve · Sam serving');
  });

  it('shows no deuce count with no-ad scoring', async () => {
    const noAd = newMatch({ ...FORMAT_PRESETS.bestOf3, noAd: true }, { opponentName: 'Lee' });
    await openChart({ ...play(noAd, 'p p p o o o'), id: 'm1' });
    expect(document.querySelector('.deuce-pill')).toBeNull();
  });

  it('shows set and match points, and none once the match is over', async () => {
    const late = newMatch(FORMAT_PRESETS.bestOf3, {
      opponentName: 'Lee',
      startingScore: { completedSets: [{ games: { player: 6, opponent: 3 } }], games: { player: 5, opponent: 4 } },
    });
    await openChart({ ...play(late, 'p p'), id: 'm1' });
    tap('Sam winner');
    expect(statusText()).toBe('Match point for Sam');
    tap('Lee winner');
    expect(statusText()).toBe('Match point #2 for Sam');
    tap('Sam winner');
    expect(screen.getAllByText('Sam won 6-3 6-4').length).toBeGreaterThan(0);
    expect(statusText()).not.toContain('point');
  });

  it('ends a match early from the menu', async () => {
    const view = await openChart();
    tap('Sam winner');
    tap('Match menu');
    tap('End match early…');
    tap('Lee retired');
    await waitFor(() => expect(view.path()).toBe('/match/m1'));
    await waitFor(async () => expect(await stored()).toMatchObject({ status: 'retired', retiredSide: 'opponent' }));
  });
});

describe('resume', () => {
  it('reopens the match being charted when the app launches', async () => {
    await seed(play(match, 'p p'));
    await db.settings.put({ key: 'activeMatchId', value: 'm1' });
    const view = renderAt('/');
    await waitFor(() => expect(view.path()).toBe('/match/m1/chart'));
    await screen.findByText(/Point 2/);
  });

  it('stays on the home screen when that match is finished or suspended', async () => {
    await seed({ ...match, status: 'suspended' });
    await db.settings.put({ key: 'activeMatchId', value: 'm1' });
    const view = renderAt('/');
    await screen.findByText('In progress');
    expect(view.path()).toBe('/');
  });
});

describe('Fast4', () => {
  it('scores the 4-4 tiebreak point as the decider, served by the player who received first', async () => {
    const fast4 = { ...play(newMatch(FORMAT_PRESETS.fast4, { opponentName: 'Lee' }), 'gp go gp go gp go p p p p o o o o'), id: 'm1' };
    await openChart(fast4);
    // One point for the set either way; the scoreboard shows Lee serving it.
    expect(statusText()).toBe('Set point #5 for SamSet point for Lee');
    expect(document.querySelector('.sb-opponent .sb-serve')!.getAttribute('aria-label')).toBe('serving');
    tap('Lee winner');
    await waitFor(async () => expect((await stored()).points).toHaveLength(fast4.points.length + 1));
    // Lee won the set 4-3 on the deciding point and serves first in set 2.
    expect(statusText()).toContain('1st serve · Lee serving');
    expect(statusText()).not.toContain('Tiebreak');
    expect(replay(await stored()).final.completedSets[0]).toMatchObject({
      games: { player: 3, opponent: 4 },
      tiebreak: { player: 4, opponent: 5 },
      winner: 'opponent',
    });
  });
});

describe('corrections from the match menu', () => {
  const sheet = (title: string) => within(screen.getByRole('dialog', { name: title }));

  it('changes who is serving this game, re-scoring points already charted in it', async () => {
    await openChart();
    tap('Ace'); // charted as Sam's ace, but Lee is actually serving
    tap('Match menu');
    tap('Change server…');
    fireEvent.click(sheet('Who is serving this game?').getByRole('button', { name: 'Lee' }));
    expect(statusText()).toContain('1st serve · Lee serving');
    expect(lastPoint()).toContain('Point 1 · Lee: ace');
    await waitFor(async () => expect((await stored()).points[0]).toMatchObject({ kind: 'server_changed', server: 'opponent' }));
    tap(/Undo/);
    expect(statusText()).toContain('Undid: Server changed: Lee serves');
    expect(statusText()).toContain('1st serve · Sam serving');
  });

  it('awards missed games, one tap each, then charting carries on', async () => {
    await openChart();
    tap('Match menu');
    tap('Award a game…');
    const award = sheet('Award a game');
    fireEvent.click(award.getByRole('button', { name: 'Game to Lee' }));
    fireEvent.click(award.getByRole('button', { name: 'Game to Sam' }));
    expect(award.getByText(/^1-1 \(Sam first\) · Sam serving next$/)).toBeTruthy();
    fireEvent.click(award.getByRole('button', { name: 'Done' }));
    expect(lastPoint()).toContain('✓ Game awarded to Sam');
    expect(screen.queryByRole('button', { name: 'Forehand' })).toBeNull();
    await waitFor(async () => expect(replay(await stored()).final.games).toEqual({ player: 1, opponent: 1 }));
    tap(/Undo/);
    expect(statusText()).toContain('Undid: Game awarded to Sam (not charted)');
    tap('Lee winner');
    await waitFor(async () => expect(replay(await stored()).final.games).toEqual({ player: 0, opponent: 1 }));
    expect(lastPoint()).toContain('Point 1 · Lee: winner');
  });
});

