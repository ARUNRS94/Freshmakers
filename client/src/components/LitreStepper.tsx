import { useEffect, useState } from 'react';
import { litres } from '../lib/format';
import { focusNext } from './QuickEntry';

/** "1 L 500 ml", "750 ml", "1.5 L" or just "1.5" (litres) to litres; null when it cannot be read */
export function parseLitres(text: string): number | null {
  const t = text.replace(/,/g, '').trim();
  if (!t) return 0;
  if (/^\d*\.?\d+$/.test(t)) return Math.round(Number(t) * 1000) / 1000;
  const m = t.match(/^(?:(\d*\.?\d+)\s*(?:l|lt|ltrs?|lit(?:re|er)s?))?\s*(?:(\d+)\s*(?:ml|mls))?$/i);
  return m ? Math.round(Number(m[1] ?? 0) * 1000 + Number(m[2] ?? 0)) / 1000 : null;
}

const show = (v: string) => (Number(v) > 0 ? litres(v) : '');

/** One quantity box with +250 ml and +1 L buttons; the value is litres, e.g. "0.75", and empty while the text cannot be read */
export function LitreStepper({ value, onChange, label }: { value: string; onChange: (litres: string) => void; label: string }) {
  const [text, setText] = useState(() => show(value));
  const [typing, setTyping] = useState(false);
  useEffect(() => {
    if (!typing) setText((t) => (value || parseLitres(t) !== null ? show(value) : t));
  }, [value, typing]);
  const wrong = !typing && parseLitres(text) === null;
  const add = (ml: number) => {
    const next = String(Math.round(Number(value || 0) * 1000 + ml) / 1000);
    setTyping(false);
    setText(show(next));
    onChange(next);
  };
  return (
    <div className="litre-stepper">
      <input data-entry className="input" type="text" autoComplete="off" enterKeyHint="next" placeholder="0 ml" value={text} aria-label={`${label} quantity`} aria-invalid={wrong}
        onFocus={(e) => { setTyping(true); e.currentTarget.select(); }} onBlur={() => setTyping(false)} onKeyDown={focusNext}
        onChange={(e) => { setTyping(true); setText(e.target.value); const n = parseLitres(e.target.value); onChange(n ? String(n) : ''); }} />
      <button type="button" className="btn btn-ghost" aria-label={`Add 250 ml of ${label}`} onClick={() => add(250)}>+250 ml</button>
      <button type="button" className="btn btn-ghost" aria-label={`Add 1 litre of ${label}`} onClick={() => add(1000)}>+1 L</button>
      {wrong && <span className="field-hint text-red" role="alert">Type it like 1 L 500 ml</span>}
    </div>
  );
}
