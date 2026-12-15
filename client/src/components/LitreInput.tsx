import { useEffect, useState } from 'react';
import { focusNext } from './QuickEntry';

const split = (v: string) => {
  const ml = Math.round(Number(v || 0) * 1000);
  return { l: ml >= 1000 ? String(Math.floor(ml / 1000)) : '', ml: ml % 1000 ? String(ml % 1000) : '' };
};
const join = (l: string, ml: string) => Math.round(Number(l || 0) * 1000 + Number(ml || 0)) / 1000;

/** Litres and millilitres side by side; the value is litres, e.g. "12.5" for 12 L 500 ml */
export function LitreInput({ value, onChange, label }: { value: string; onChange: (litres: string) => void; label: string }) {
  const [parts, setParts] = useState(() => split(value));
  // follow changes made outside, such as accepting a suggestion, without disturbing what is being typed
  useEffect(() => {
    setParts((p) => (join(p.l, p.ml) === Math.round(Number(value || 0) * 1000) / 1000 ? p : split(value)));
  }, [value]);
  const set = (next: typeof parts) => {
    setParts(next);
    const total = join(next.l, next.ml);
    onChange(total > 0 ? String(total) : '');
  };
  const box = (key: 'l' | 'ml', unit: string, name: string) => (
    <span className="litre-box">
      <input data-entry className="input" type="number" inputMode="decimal" enterKeyHint="next" min="0" step="any" placeholder="0" value={parts[key]} aria-label={`${label} ${name}`}
        onChange={(e) => set({ ...parts, [key]: e.target.value })} onKeyDown={focusNext} onWheel={(e) => e.currentTarget.blur()} />
      <span className="muted small">{unit}</span>
    </span>
  );
  return <div className="litre-input">{box('l', 'L', 'litres')}{box('ml', 'ml', 'millilitres')}</div>;
}
