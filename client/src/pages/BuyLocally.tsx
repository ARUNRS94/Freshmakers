import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../lib/api';
import { useSite, useUnsavedWarning } from '../lib/hooks';
import { Card, ErrorBox, PageHeader, useToast } from '../components/ui';
import { Field, Input } from '../components/Form';
import { validLines, type Line } from '../components/LineItems';
import { ItemSheet, SiteSelect } from '../components/QuickEntry';

/** A local indent: any product, no approval. Saving it opens its GRN, where the shop and the rates paid are entered. */
export default function BuyLocally() {
  const nav = useNavigate();
  const toast = useToast();
  const [siteOverride, setSiteOverride] = useState('');
  const [siteId, chooseSite] = useSite(siteOverride);
  const [lines, setLines] = useState<Line[]>([]);
  const [notes, setNotes] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const picked = validLines(lines);
  useUnsavedWarning(picked.length > 0 && !busy);

  // the buttons sit below a long list, so the box at the top may be out of view
  const fail = (m: string) => { setErr(m); toast(m, 'err'); };
  const save = async (receive: boolean) => {
    setErr('');
    if (!siteId) return fail('Choose a site');
    if (!picked.length) return fail('Enter a quantity for at least one item');
    setBusy(true);
    try {
      const r = await api<{ id: number; indent_no: string }>('/local-purchases/indents', { body: { site_id: Number(siteId), notes,
        lines: picked.map((l) => ({ item_id: Number(l.item_id), qty_requested: Number(l.qty) })) } });
      toast(`${r.indent_no} created`);
      nav(receive ? `/local-purchases/${r.id}/receive` : '/local-purchases');
    } catch (e: any) {
      fail(e.message);
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader title="Buy locally" subtitle="Choose what to buy from a local shop. No approval is needed; the GRN is next."
        actions={<Link className="btn btn-ghost" to="/local-purchases">Local purchases</Link>} />
      <Card>
        <div className="stack" style={{ gap: '.75rem' }}>
          <ErrorBox>{err}</ErrorBox>
          <div className="entry-head">
            <div className="site"><SiteSelect value={siteId} onChange={(v) => { setSiteOverride(v); chooseSite(v); }} /></div>
          </div>
          <ItemSheet lines={lines} onChange={setLines} leadCategory="STORE" />
          <Field label="Note (optional)"><Input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Why it is bought locally, event…" /></Field>
        </div>
      </Card>
      <div className="action-bar">
        <span className="small grow"><strong>{picked.length} {picked.length === 1 ? 'item' : 'items'}</strong></span>
        <button className="btn btn-ghost" disabled={busy} onClick={() => save(false)}>Save, GRN later</button>
        <button className="btn" disabled={busy} onClick={() => save(true)}>{busy ? 'Saving…' : 'Continue to GRN'}</button>
      </div>
    </>
  );
}
