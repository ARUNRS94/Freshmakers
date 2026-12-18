import { focusNext } from './QuickEntry';

/** Milk is counted in whole litres: one box. Anything else typed (such as 2.5) is kept as typed and flagged, never changed into another number. */
export function LitreInput({ value, onChange, label }: { value: string; onChange: (litres: string) => void; label: string }) {
  const wrong = value !== '' && !/^\d+$/.test(value.trim());
  return (
    <span className="litre-box">
      <input data-entry className="input" type="text" inputMode="numeric" enterKeyHint="next" autoComplete="off" placeholder="0" value={value} aria-label={`${label} litres`} aria-invalid={wrong}
        onChange={(e) => onChange(e.target.value.replace(/\s/g, '').slice(0, 7))} onKeyDown={focusNext} />
      <span className="muted small">L</span>
      {wrong && <span className="field-hint text-red" role="alert">Whole litres only</span>}
    </span>
  );
}
