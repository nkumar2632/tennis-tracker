/** The Excel export as plain rows: a point-by-point sheet and a stats sheet (match and each set). */
import { ENDING_LABELS, STROKE_LABELS, describeEvent, gameNumberInSet, scoreLine } from './labels';
import type { GameSummary, Replay, ReplayedEvent, ReplayedPoint } from './replay';
import type { Report } from './report';
import { pointScoreLabel } from './scoring';
import { missedReturnsTable, statTables, strokeTable } from './statRows';
import { chartedSetNumbers, computeStats } from './stats';
import type { BySide } from './types';

export type XCell = string | number | null | { value: string | number; bold?: boolean };

export interface XSheet {
  name: string;
  rows: XCell[][];
  /** Column widths in characters. */
  widths: number[];
}

const bold = (value: string | number): XCell => ({ value, bold: true });

export function pointsSheet(r: Replay, names: BySide<string>): XSheet {
  const header = [
    '#',
    'Set',
    'Game',
    'Server',
    'Serve',
    'Score before (server first)',
    'How it ended',
    'Ended by',
    'Stroke',
    'Point won by',
    `Games after (${names.player} first)`,
    `Points after (${names.player} first)`,
    'Break point',
    'Pressure point',
  ].map(bold);
  const gameLabel = (game: GameSummary) =>
    game.kind === 'match_tiebreak' ? 'Match tiebreak' : game.kind === 'tiebreak' ? 'Tiebreak' : gameNumberInSet(game);
  // Corrections (an awarded game, a server change) get a row in sequence, with no point number.
  const eventRow = (re: ReplayedEvent, game: GameSummary): XCell[] => [
    null,
    game.setNumber,
    gameLabel(game),
    null,
    null,
    null,
    describeEvent(re.event, names),
    null,
    null,
    null,
    scoreLine(re.after, 'player'),
    null,
    null,
    null,
  ];
  const rows: XCell[][] = r.games.flatMap((game) =>
    game.items.map((item) => (item.kind === 'event' ? eventRow(r.events[item.index]!, game) : pointRow(r.points[item.index]!, game))),
  );
  function pointRow(rp: ReplayedPoint, game: GameSummary): XCell[] {
    return [
      rp.index + 1,
      rp.setNumber,
      gameLabel(game),
      names[rp.server],
      rp.point.serve === 1 ? '1st' : '2nd',
      pointScoreLabel(rp.before, rp.server),
      ENDING_LABELS[rp.point.ending],
      names[rp.endedBy],
      // On an unreturned serve the stroke is the returner's missed return.
      rp.point.stroke ? `${rp.point.ending === 'unreturned' ? `${names[rp.receiver]}'s ` : ''}${STROKE_LABELS[rp.point.stroke]}` : null,
      names[rp.winner],
      scoreLine(rp.after, 'player'),
      // Blank once the game (or the match tiebreak, already in the games column) is over.
      rp.endsGame || rp.after.tiebreak?.kind === 'match' ? null : pointScoreLabel(rp.after, 'player'),
      rp.isBreakPoint ? 'Yes' : null,
      rp.isPressure ? 'Yes' : null,
    ];
  }
  return { name: 'Points', rows: [header, ...rows], widths: [5, 5, 14, 14, 6, 12, 16, 14, 10, 14, 16, 12, 8, 9] };
}

export function statsSheet(report: Report, r: Replay): XSheet {
  const { names } = report;
  const scopes = [
    { label: 'Match', stats: computeStats(r) },
    ...chartedSetNumbers(r).map((n) => ({ label: `Set ${n}`, stats: computeStats(r, { setNumber: n }) })),
  ];
  const tablesByScope = scopes.map((s) => statTables(s.stats));
  const rows: XCell[][] = [
    [bold(report.title)],
    [report.result],
    ...report.info.map((line) => [line]),
    [],
    [bold('Stat'), ...scopes.flatMap((s) => [bold(`${names.player} (${s.label})`), bold(`${names.opponent} (${s.label})`)])],
  ];
  tablesByScope[0]!.forEach((table, t) => {
    rows.push([bold(table.title)]);
    table.rows.forEach((row, i) => {
      rows.push([row.label, ...tablesByScope.flatMap((tables) => [tables[t]!.rows[i]!.text.player, tables[t]!.rows[i]!.text.opponent])]);
    });
  });
  const strokes = strokeTable(scopes[0]!.stats);
  if (strokes) {
    rows.push([], [bold('Strokes (match)'), bold(`${names.player} winners`), bold(`${names.player} UEs`), bold(`${names.opponent} winners`), bold(`${names.opponent} UEs`)]);
    for (const s of strokes) rows.push([s.label, s.winners.player, s.unforcedErrors.player, s.winners.opponent, s.unforcedErrors.opponent]);
  }
  const missed = missedReturnsTable(scopes[0]!.stats);
  if (missed) {
    rows.push([], [bold('Missed returns by side (match)'), bold(names.player), bold(names.opponent)]);
    for (const row of missed) rows.push([row.label, row.values.player, row.values.opponent]);
  }
  if (report.notes) rows.push([], [bold('Notes')], [report.notes]);
  return { name: 'Stats', rows, widths: [34, ...scopes.flatMap(() => [16, 16])] };
}
