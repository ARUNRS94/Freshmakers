import { useEffect, useState } from 'react';
import { apiBlob } from '../lib/api';
import { MAX_PHOTOS, shrinkPhoto } from '../lib/photo';
import { Icon } from './ui';
import { Modal } from './Form';

/** Take or choose photos while entering a GRN. The value is a list of JPEG data URLs. */
export function PhotoInput({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const add = async (input: HTMLInputElement) => {
    const files = [...(input.files ?? [])];
    input.value = ''; // so the same file can be chosen again after removing it
    if (!files.length) return;
    const room = MAX_PHOTOS - value.length;
    setErr(files.length > room ? `Only ${MAX_PHOTOS} photos can be added` : '');
    setBusy(true);
    const added: string[] = [];
    for (const f of files.slice(0, room)) {
      try {
        added.push(await shrinkPhoto(f));
      } catch (e: any) {
        setErr(e.message);
      }
    }
    onChange([...value, ...added]);
    setBusy(false);
  };

  const full = value.length >= MAX_PHOTOS || busy;
  return (
    <div className="field">
      <span className="field-label">Photos (bill or goods received)</span>
      <div className="photo-row">
        {value.map((src, i) => (
          <div key={i} className="photo-thumb">
            <img src={src} alt={`Photo ${i + 1}`} />
            <button type="button" className="photo-x" aria-label={`Remove photo ${i + 1}`} onClick={() => onChange(value.filter((_, k) => k !== i))}>×</button>
          </div>
        ))}
        <label className={`btn btn-ghost photo-camera ${full ? 'is-off' : ''}`}>
          <Icon name="camera" size={16} /> Take photo
          <input type="file" accept="image/*" capture="environment" disabled={full} onChange={(e) => add(e.currentTarget)} />
        </label>
        <label className={`btn btn-ghost ${full ? 'is-off' : ''}`}>
          <Icon name="upload" size={16} /> {busy ? 'Adding…' : 'Upload image'}
          <input type="file" accept="image/*" multiple disabled={full} onChange={(e) => add(e.currentTarget)} />
        </label>
      </div>
      {err ? <span className="field-hint text-red" role="alert">{err}</span> : <span className="field-hint">Optional, up to {MAX_PHOTOS}</span>}
    </div>
  );
}

/** Photos saved with a GRN; `base` is the document, e.g. /grns/12 */
export function PhotoButton({ base, ids }: { base: string; ids?: number[] | null }) {
  const [open, setOpen] = useState(false);
  if (!ids?.length) return null;
  return (
    <>
      <button type="button" className="btn btn-ghost btn-sm" onClick={() => setOpen(true)}><Icon name="camera" size={14} /> {ids.length} photo{ids.length > 1 ? 's' : ''}</button>
      <Modal open={open} onClose={() => setOpen(false)} title="GRN photos" wide>
        {open && ids.map((id) => <Photo key={id} path={`${base}/photos/${id}`} />)}
      </Modal>
    </>
  );
}

/** Loaded through the API, because an <img> cannot send the sign-in token */
function Photo({ path }: { path: string }) {
  const [src, setSrc] = useState('');
  const [err, setErr] = useState('');
  useEffect(() => {
    let url = '';
    let gone = false;
    apiBlob(path).then((b) => {
      if (gone) return;
      url = URL.createObjectURL(b);
      setSrc(url);
    }).catch((e) => !gone && setErr(e.message));
    return () => {
      gone = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [path]);
  if (err) return <p className="text-red small">{err}</p>;
  return src ? <a href={src} target="_blank" rel="noreferrer"><img className="photo-full" src={src} alt="GRN" /></a> : <p className="muted small">Loading photo…</p>;
}
