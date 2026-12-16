import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { context } from '../lib/log';
import { ErrorBox } from './ui';
import { Field, Modal } from './Form';

/** Lets anyone tell the admin what went wrong, with what the app was doing at the time attached */
export function ReportProblem({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [message, setMessage] = useState('');
  const [about, setAbout] = useState<ReturnType<typeof context> | null>(null);
  const [ref, setRef] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setAbout(context()); // as it was when they pressed the button
    setMessage('');
    setRef('');
    setErr('');
  }, [open]);

  const send = async () => {
    setErr('');
    if (message.trim().length < 5) return setErr('Please describe what went wrong');
    setBusy(true);
    try {
      setRef((await api<{ ref: string }>('/problems', { body: { message: message.trim(), ...about } })).ref);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="Report a problem"
      footer={ref ? <button className="btn" onClick={onClose}>Done</button> : <>
        <button className="btn btn-ghost" onClick={onClose}>Cancel</button>
        <button className="btn" disabled={busy} onClick={send}>{busy ? 'Sending…' : 'Send report'}</button>
      </>}>
      {ref ? (
        <div className="alert-box info">Thank you, your report was sent. Reference: <strong>{ref}</strong></div>
      ) : (
        <>
          <ErrorBox>{err}</ErrorBox>
          <Field label="What went wrong?" required hint="Say what you were doing and what you expected, with any indent or bill number.">
            <textarea className="input" rows={5} maxLength={2000} value={message} onChange={(e) => { setMessage(e.target.value); setErr(''); }} />
          </Field>
          <p className="muted small">The page you are on, your recent steps in the app and your device type are sent with it. Nothing you typed elsewhere is included.</p>
        </>
      )}
    </Modal>
  );
}
