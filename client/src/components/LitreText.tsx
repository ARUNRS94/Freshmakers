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

/** One typed quantity box; the value is litres, e.g. "0.75", and empty while the text cannot be read */
export function LitreText({ value, onChange, label }: { value: string; onChange: (litres: string) => void; label: string }) {
  const [text, setText] = useState(() => show(value));
  const [typing, setTyping] = useState(false);
  useEffect(() => {
    if (!typing) setText((t) => (value || parseLitres(t) !== null ? show(value) : t));
  }, [value, typing]);
  const wrong = !typing && parseLitres(text) === null;
  return (
    <div className="litre-text">
      <input data-entry className="input" type="text" autoComplete="off" enterKeyHint="next" placeholder="e.g. 1.5 L" value={text} aria-label={`${label} quantity`} aria-invalid={wrong}
        onFocus={(e) => { setTyping(true); e.currentTarget.select(); }} onBlur={() => setTyping(false)} onKeyDown={focusNext}
        onChange={(e) => { setTyping(true); setText(e.target.value); const n = parseLitres(e.target.value); onChange(n ? String(n) : ''); }} />
      {wrong && <span className="field-hint text-red" role="alert">Type it like 1 L 500 ml</span>}
    </div>
  );
}
