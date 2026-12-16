import { useState } from 'react';
import type { Option } from './SearchSelect';

/**
 * Pick several options from a long list, with search. Rows are buttons rather than nested labels,
 * so it works inside a form field's label.
 */
export function MultiSelect({ value, options, onChange, label, disabled, note }: {
  value: (string | number)[];
  options: Option[];
  onChange: (value: string[]) => void;
  label: string;
  disabled?: boolean;
  /** a short extra line under an option, e.g. where a site currently belongs */
  note?: (o: Option) => string | undefined;
}) {
  const [term, setTerm] = useState('');
  const [onlyPicked, setOnlyPicked] = useState(false);
  const picked = new Set((value ?? []).map(String));
  // what was chosen when this opened is listed first; ticking others does not move them
  const [first] = useState(picked);
  const words = term.toLowerCase().split(/\s+/).filter(Boolean);
  const ordered = [...options].sort((a, b) => Number(first.has(String(b.value))) - Number(first.has(String(a.value))));
  const shown = ordered.filter((o) => (!onlyPicked || picked.has(String(o.value))) && words.every((w) => o.label.toLowerCase().includes(w)));

  const toggle = (v: string) => {
    const next = new Set(picked);
    if (next.has(v)) next.delete(v); else next.add(v);
    onChange([...next]);
  };
  const setShown = (on: boolean) => {
    const next = new Set(picked);
    for (const o of shown) on ? next.add(String(o.value)) : next.delete(String(o.value));
    onChange([...next]);
  };

  return (
    <div className="multi">
      <div className="multi-head">
        <input className="input" placeholder={`Search ${label.toLowerCase()}…`} value={term} onChange={(e) => setTerm(e.target.value)} aria-label={`Search ${label}`} disabled={disabled} />
        <span className="muted small nowrap">{picked.size} selected</span>
      </div>
      {!disabled && (
        <div className="chips">
          <button type="button" className="chip" onClick={() => setShown(true)}>Select {words.length || onlyPicked ? 'shown' : 'all'}</button>
          <button type="button" className="chip" onClick={() => setShown(false)}>Clear {words.length || onlyPicked ? 'shown' : 'all'}</button>
          <button type="button" className={`chip ${onlyPicked ? 'active' : ''}`} onClick={() => setOnlyPicked(!onlyPicked)}>Only selected</button>
        </div>
      )}
      <div className="multi-list" role="group" aria-label={label}>
        {!shown.length && <div className="muted small" style={{ padding: '.5rem' }}>{options.length ? 'No matches' : picked.size ? 'Loading the list…' : 'Nothing to choose from yet'}</div>}
        {shown.map((o) => {
          const on = picked.has(String(o.value));
          const extra = note?.(o);
          return (
            <button key={o.value} type="button" role="checkbox" aria-checked={on} disabled={disabled} className={`multi-opt ${on ? 'on' : ''}`} onClick={() => toggle(String(o.value))}>
              <span className="multi-box" aria-hidden>{on ? '✓' : ''}</span>
              <span className="grow">{o.label}{extra && <span className="muted small"> · {extra}</span>}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
