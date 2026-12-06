import type { ReactNode } from 'react';
import { Link } from 'wouter';
import { STROKE_BUTTONS, STROKE_BUTTON_LABELS, STROKE_LABELS } from '../domain/labels';
import type { Stroke } from '../domain/types';

export function TopBar({ back, backLabel = 'Back', title, right }: { back?: string; backLabel?: string; title: ReactNode; right?: ReactNode }) {
  return (
    <header className="topbar">
      <div className="topbar-side">
        {back && (
          <Link href={back} className="topbar-back">
            ‹ {backLabel}
          </Link>
        )}
      </div>
      <h1 className="topbar-title">{title}</h1>
      <div className="topbar-side topbar-right">{right}</div>
    </header>
  );
}

/** A panel that slides up from the bottom; tapping outside closes it. */
export function Sheet({
  title,
  onClose,
  closeLabel = 'Cancel',
  children,
}: {
  title: string;
  onClose: () => void;
  closeLabel?: string;
  children: ReactNode;
}) {
  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet" role="dialog" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <h2 className="sheet-title">{title}</h2>
        {children}
        <button type="button" className="btn btn-plain" onClick={onClose}>
          {closeLabel}
        </button>
      </div>
    </div>
  );
}

/** A row of mutually exclusive choices. Tapping the selected one again clears it when `allowClear`. */
export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
  allowClear = false,
}: {
  label: string;
  value: T | undefined;
  options: readonly (readonly [T, string])[];
  onChange: (value: T | undefined) => void;
  allowClear?: boolean;
}) {
  return (
    <div className="field">
      <span className="field-label">{label}</span>
      <div className="segmented" role="radiogroup" aria-label={label}>
        {options.map(([v, text]) => (
          <button
            key={v}
            type="button"
            role="radio"
            aria-checked={value === v}
            className={value === v ? 'seg on' : 'seg'}
            onClick={() => onChange(value === v && allowClear ? undefined : v)}
          >
            {text}
          </button>
        ))}
      </div>
    </div>
  );
}

export function ErrorBox({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <div className="error-box" role="alert">
      {message}
    </div>
  );
}

/**
 * The shot buttons: always all of them, in the same order and places (returns last), so nothing
 * moves between points. The ones that don't apply to this point are greyed out.
 */
export function StrokeButtons({
  choices,
  value,
  onChange,
}: {
  choices: readonly Stroke[];
  value: Stroke | undefined;
  onChange: (stroke: Stroke | undefined) => void;
}) {
  return (
    <div className="strokes-grid">
      {STROKE_BUTTONS.map((s) => (
        <button
          key={s}
          type="button"
          className={value === s ? 'chip on' : 'chip'}
          aria-pressed={value === s}
          aria-label={STROKE_LABELS[s][0]!.toUpperCase() + STROKE_LABELS[s].slice(1)}
          disabled={!choices.includes(s)}
          onClick={() => onChange(value === s ? undefined : s)}
        >
          {STROKE_BUTTON_LABELS[s]}
        </button>
      ))}
    </div>
  );
}
