/**
 * Point entry: the screen used live from the stands. Most points are one tap; second-serve points two.
 * Layout is fixed (nothing moves between taps) and fits one iPhone screen without scrolling. It reads
 * top to bottom in the order a point is charted: serve, how the point ended, then which shot.
 */
import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { Link, useLocation } from 'wouter';
import { nextBigPoints } from '../../domain/bigPoints';
import { bigPointLabel, describeEvent, describePoint, deuceLabel, resultLine, scoreLine, strokeChoices, strokeQuestion } from '../../domain/labels';
import {
  appendPoint,
  awardCurrentGame,
  canUndo,
  endMatchEarly,
  lastActionIndex,
  recordFault,
  resumeMatch,
  setServer,
  setStroke,
  suspendMatch,
  undo,
  type PointInput,
} from '../../domain/log';
import { replay, type ReplayedPoint } from '../../domain/replay';
import { deuceNumber, pointScoreLabel, serverOf, type ScoreState } from '../../domain/scoring';
import type { BySide, Ending, LogEvent, Side } from '../../domain/types';
import { SIDES, isPoint } from '../../domain/types';
import { db } from '../../storage/db';
import { setSetting } from '../../storage/repo';
import { Sheet, StrokeButtons } from '../components';
import { namesFor, useMatchEditor, usePlayers } from '../hooks';

/** Taps closer together than this are treated as one accidental double tap. */
const TAP_GUARD_MS = 300;

const RALLY_BUTTONS: [Ending, string][] = [
  ['winner', 'Winner'],
  ['unforced_error', 'Unforced error'],
  ['forced_error', 'Forced error'],
];

function flash(e: MouseEvent<HTMLElement>) {
  const el = e.currentTarget;
  if (typeof el.animate === 'function') {
    el.animate([{ filter: 'brightness(1.8)' }, { filter: 'brightness(1)' }], { duration: 280 });
  }
}

export function Scoreboard({ state, names, server }: { state: ScoreState; names: BySide<string>; server: Side | null }) {
  const [playerPts, oppPts] = pointScoreLabel(state, 'player').split('-');
  const points: BySide<string> = { player: playerPts ?? '', opponent: oppPts ?? '' };
  const inMatchTiebreak = state.tiebreak?.kind === 'match';
  return (
    <div className="scoreboard" aria-label="Score">
      {SIDES.map((side) => (
        <div key={side} className={`sb-row sb-${side}`}>
          <span className="sb-serve" aria-label={server === side ? 'serving' : undefined}>
            {server === side ? '●' : ''}
          </span>
          <span className="sb-name">{names[side]}</span>
          {state.completedSets.map((set, i) => (
            <span key={i} className="sb-set">
              {set.matchTiebreak ? (set.winner === side ? 1 : 0) : set.games[side]}
              {set.tiebreak && <sup>{set.tiebreak[side]}</sup>}
            </span>
          ))}
          {!state.winner && !inMatchTiebreak && <span className="sb-set sb-current">{state.games[side]}</span>}
          {!state.winner && (
            <span className="sb-points" key={`${side}-${points[side]}`}>
              {points[side]}
            </span>
          )}
        </div>
      ))}
    </div>
  );
}

/** What the last tap did, so it's obvious the point was logged (and which one to edit). */
function lastPointText(rp: ReplayedPoint, names: BySide<string>): string {
  let text = `✓ Point ${rp.index + 1} · ${describePoint(rp, names)}`;
  if (rp.endsMatch) text += ` · Match ${names[rp.winner]}`;
  else if (rp.endsSet) text += ` · Set ${names[rp.winner]}`;
  else if (rp.endsGame) text += ` · Game ${names[rp.winner]}`;
  return text;
}

export function ChartScreen({ id }: { id: string }) {
  const { match, error, setError, apply } = useMatchEditor(id);
  const players = usePlayers();
  const [, navigate] = useLocation();
  const [menu, setMenu] = useState<'none' | 'main' | 'end' | 'server' | 'award'>('none');
  const [toast, setToast] = useState<string | null>(null);
  const lastTap = useRef(-Infinity);

  useEffect(() => {
    void setSetting(db, 'activeMatchId', id);
  }, [id]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 2500);
    return () => clearTimeout(t);
  }, [toast]);

  if (match === undefined) return <div className="screen" />;
  if (match === null) {
    return (
      <div className="screen">
        <p>That match no longer exists.</p>
        <Link href="/">Home</Link>
      </div>
    );
  }

  const names = namesFor(players, match);
  const r = replay(match);
  const state = r.final;
  const over = state.winner !== null;
  const ended = match.status === 'retired' || match.status === 'stopped';
  const server = over || ended ? null : serverOf(state);
  const last = r.points.at(-1);
  // A correction (awarded game, server change) at the end of the log is what the last tap did.
  const lastEntry = match.points.at(-1);
  const lastEvent = lastEntry && !isPoint(lastEntry) ? lastEntry : null;
  // The shot question stays for the match-winning point too (under the result), so it can be filled in.
  const chips = last && !lastEvent && !match.pendingFault && !ended ? strokeChoices(last) : [];
  // Break, set and match points riding on the next point, for the banner.
  const bigPoints = over || ended ? [] : nextBigPoints(r);
  // Which deuce of the game (advantage scoring): shown at the front of the status line.
  const deuce = over || ended ? null : deuceNumber(match.format, state);

  /** Ignore a second tap that lands too soon after the previous one. */
  const guarded = (e: MouseEvent<HTMLElement>, action: () => void) => {
    const now = performance.now();
    if (now - lastTap.current < TAP_GUARD_MS) return;
    lastTap.current = now;
    flash(e);
    action();
  };

  const log = (e: MouseEvent<HTMLElement>, input: PointInput) => guarded(e, () => apply((m) => appendPoint(m, input)));

  const doUndo = (e: MouseEvent<HTMLElement>) =>
    guarded(e, () => {
      if (match.pendingFault) {
        if (apply((m) => undo(m))) setToast('Undid the fault: back to 1st serve');
      } else {
        const entry = match.points[lastActionIndex(match)];
        if (!entry || !apply((m) => undo(m))) return;
        const rp = r.points.find((p) => p.point.id === entry.id);
        setToast(rp ? `Undid point ${rp.index + 1} (${describePoint(rp, names)})` : `Undid: ${describeEvent(entry as LogEvent, names)}`);
      }
    });

  let status: string;
  if (over) status = resultLine(match, r, names);
  else if (ended) status = `${resultLine(match, r, names)}. Reopen the match to keep charting.`;
  else {
    const where = state.tiebreak ? (state.tiebreak.kind === 'match' ? ' · Match tiebreak' : ' · Tiebreak') : '';
    status = `${match.pendingFault ? '2nd serve' : '1st serve'} · ${names[server!]} serving${where}`;
  }

  return (
    <div className="chart">
      <header className="topbar">
        <div className="topbar-side">
          <Link href="/" className="topbar-back">
            ‹ Home
          </Link>
        </div>
        <h1 className="topbar-title">vs {names.opponent}</h1>
        <div className="topbar-side topbar-right">
          <button type="button" className="icon-btn" aria-label="Match menu" onClick={() => setMenu('main')}>
            •••
          </button>
        </div>
      </header>

      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}

      <Scoreboard state={state} names={names} server={server} />

      {bigPoints.length > 0 ? (
        // Same place and height as the usual status line, so nothing below it moves.
        <div className="status status-big" role="status" aria-live="polite">
          {match.pendingFault && <span className="big-second">2ND SERVE</span>}
          {bigPoints.map((bp) => (
            <span key={`${bp.side}-${bp.kind}-${bp.number}`} className={`big-point big-${bp.side}`}>
              <span className="big-point-text">
                {bigPointLabel(bp)}{' '}
                {/* One for each side (a no-ad deciding point): no room for names, the colors say whose. */}
                <span className={bigPoints.length > 1 ? 'sr-only' : 'big-point-for'}>for {names[bp.side]}</span>
              </span>
            </span>
          ))}
        </div>
      ) : (
        <div
          className={`status${match.pendingFault ? ' status-second' : ''}${deuce !== null ? ' status-deuce' : ''}`}
          role="status"
          aria-live="polite"
        >
          {deuce !== null && <span className="deuce-pill">{deuceLabel(deuce)}</span>}
          <span className="status-text">
            {deuce !== null ? (
              // No room for the server's name next to the deuce; the scoreboard's dot shows who serves.
              match.pendingFault ? <strong>2ND SERVE</strong> : '1st serve'
            ) : match.pendingFault ? (
              <strong>2ND SERVE · {names[server!]} serving</strong>
            ) : (
              status
            )}
          </span>
        </div>
      )}

      {lastEvent ? (
        <button
          type="button"
          className="lastpoint"
          onClick={() => navigate(`/match/${id}/points`)}
          aria-label={`Last change: ${describeEvent(lastEvent, names)}. Tap to see the points.`}
        >
          <span key={lastEvent.id} className="lastpoint-text flash">
            ✓ {describeEvent(lastEvent, names, true)}
          </span>
          <span className="lastpoint-edit">Points</span>
        </button>
      ) : (
      <button
        type="button"
        className="lastpoint"
        disabled={!last}
        onClick={() => last && navigate(`/match/${id}/points/${last.point.id}`)}
        aria-label={last ? `Last point: ${lastPointText(last, names)}. Tap to edit.` : undefined}
      >
        {last ? (
          <>
            <span key={last.point.id + (last.point.stroke ?? '')} className="lastpoint-text flash">
              {lastPointText(last, names)}
            </span>
            <span className="lastpoint-edit">Edit</span>
          </>
        ) : (
          <span className="lastpoint-text muted">Ready for the first point</span>
        )}
      </button>
      )}

      {error && (
        <div className="error-box" role="alert" onClick={() => setError(null)}>
          {error}
        </div>
      )}

      {over || ended ? (
        <div className="finished">
          <p className="finished-result">{resultLine(match, r, names)}</p>
          {ended && (
            <button type="button" className="btn btn-primary" onClick={() => apply((m) => resumeMatch(m))}>
              Reopen and keep charting
            </button>
          )}
          <button type="button" className="btn" onClick={() => navigate(`/match/${id}`)}>
            Done
          </button>
        </div>
      ) : (
        <div className="entry">
          <div className="serve-row">
            <button type="button" className="entry-btn serve" onClick={(e) => log(e, { ending: 'ace' })}>
              Ace
            </button>
            <button type="button" className="entry-btn serve" onClick={(e) => log(e, { ending: 'unreturned' })}>
              Unreturned
            </button>
            {match.pendingFault ? (
              <button type="button" className="entry-btn double-fault" onClick={(e) => log(e, { ending: 'double_fault' })}>
                Double fault
              </button>
            ) : (
              <button type="button" className="entry-btn fault" onClick={(e) => guarded(e, () => apply((m) => recordFault(m)))}>
                Fault
              </button>
            )}
          </div>
          <div className="rally">
            {SIDES.map((side) => (
              <div key={side} className={`rally-col rally-${side}`}>
                <div className="rally-head">{names[side]}</div>
                {RALLY_BUTTONS.map(([ending, label]) => (
                  <button
                    key={ending}
                    type="button"
                    className="entry-btn"
                    aria-label={`${names[side]} ${label.toLowerCase()}`}
                    onClick={(e) => log(e, { ending, endedBy: side })}
                  >
                    {label}
                  </button>
                ))}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Last in the flow of a point (serve, how it ended, which shot), just above Undo. */}
      <div className="strokes" aria-label="Shot that ended the last point">
        {chips.length > 0 && last && (
          <>
            <p className="strokes-prompt">{strokeQuestion(last, names)}</p>
            <StrokeButtons choices={chips} value={last.point.stroke} onChange={(s) => apply((m) => setStroke(m, last.point.id, s))} />
          </>
        )}
      </div>

      <div className="bottombar">
        <button type="button" className="btn btn-undo" disabled={!canUndo(match)} onClick={doUndo}>
          ↶ Undo
        </button>
        <Link href={`/match/${id}/points`} className="btn">
          Points
        </Link>
      </div>

      {menu === 'main' && (
        <Sheet title={`vs ${names.opponent}`} onClose={() => setMenu('none')}>
          <Link href={`/match/${id}/points`} className="btn">
            Points (edit any point)
          </Link>
          <Link href={`/match/${id}/edit`} className="btn">
            Match details
          </Link>
          {!over && !ended && (
            <>
              <button type="button" className="btn" onClick={() => setMenu('server')}>
                Change server…
              </button>
              <button type="button" className="btn" onClick={() => setMenu('award')}>
                Award a game…
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  if (apply((m) => suspendMatch(m))) navigate('/');
                }}
              >
                Suspend: finish another day
              </button>
              <button type="button" className="btn" onClick={() => setMenu('end')}>
                End match early…
              </button>
            </>
          )}
        </Sheet>
      )}

      {menu === 'server' && server && (
        <Sheet title="Who is serving this game?" onClose={() => setMenu('none')}>
          <p className="muted">
            Fixes the server from the start of this game, including points already charted in it. Earlier games stay as
            they were, and the rotation carries on from here.
          </p>
          {SIDES.map((side) => (
            <button
              key={side}
              type="button"
              className={side === server ? 'btn btn-primary' : 'btn'}
              aria-pressed={side === server}
              onClick={() => {
                if (apply((m) => setServer(m, side))) {
                  setToast(`${names[side]} serving`);
                  setMenu('none');
                }
              }}
            >
              {names[side]}
            </button>
          ))}
        </Sheet>
      )}

      {menu === 'award' && (
        <Sheet title="Award a game" closeLabel="Done" onClose={() => setMenu('none')}>
          <p className="muted">
            For games you missed: tap once per game. Points already charted in the current game stay in the stats; the
            awarded game itself doesn&apos;t count in hold or break %.
          </p>
          <p className="award-score">
            {over ? resultLine(match, r, names) : `${scoreLine(state, 'player') || '0-0'} (${names.player} first) · ${names[server!]} serving next`}
          </p>
          {SIDES.map((side) => (
            <button
              key={side}
              type="button"
              className="btn"
              disabled={over || ended}
              onClick={() => {
                if (apply((m) => awardCurrentGame(m, side))) setToast(`Game awarded to ${names[side]}`);
              }}
            >
              Game to {names[side]}
            </button>
          ))}
        </Sheet>
      )}

      {menu === 'end' && (
        <Sheet title="End match early" onClose={() => setMenu('none')}>
          {(['opponent', 'player'] as Side[]).map((side) => (
            <button
              key={side}
              type="button"
              className="btn"
              onClick={() => {
                if (apply((m) => endMatchEarly(m, { kind: 'retired', retiredSide: side }))) navigate(`/match/${id}`);
              }}
            >
              {names[side]} retired
            </button>
          ))}
          <button
            type="button"
            className="btn"
            onClick={() => {
              if (apply((m) => endMatchEarly(m, { kind: 'stopped' }))) navigate(`/match/${id}`);
            }}
          >
            Stopped: no result (e.g. dual match decided)
          </button>
        </Sheet>
      )}
    </div>
  );
}

