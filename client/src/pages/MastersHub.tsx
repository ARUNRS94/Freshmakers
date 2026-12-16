import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useApi } from '../lib/hooks';
import { Card, ErrorBox, Icon, PageHeader } from '../components/ui';
import { DataTable } from '../components/DataTable';
import { ImportDialog, useMasterDownload, type Master } from '../components/ImportExport';

export default function MastersHub() {
  const { data, error, loading, reload } = useApi<Master[]>('/master-data');
  const [importing, setImporting] = useState<Master | null>(null);
  const { download, downloading } = useMasterDownload();

  return (
    <>
      <PageHeader title="Masters" subtitle="All master data in one place, with bulk import and export" />
      <div className="alert-box info" style={{ marginBottom: '1rem' }}>
        Download a <strong>template</strong> (or an <strong>export</strong> of current data), fill it in Excel, save as CSV and <strong>import</strong> it.
        Existing records are matched and updated; blank cells keep the current value. Template rows starting with # are notes and examples; they are never imported. You see a preview first, and nothing is saved if any row has a problem.
      </div>
      <ErrorBox>{error}</ErrorBox>
      <Card pad={false}>
        <DataTable loading={loading} rows={data} search={false} rowKey={(m) => m.key} pageSize={20}
          columns={[
            { key: 'label', label: 'Master', primary: true, render: (m: Master) => (
              <span>{m.label}{m.needs.length > 0 && <><br /><span className="muted small">Needs {m.needs.join(', ')} first</span></>}{m.note && <><br /><span className="muted small">{m.note}</span></>}</span>
            ) },
            { key: 'count', label: 'Records', align: 'right', render: (m: Master) => m.count.toLocaleString('en-IN') },
            { key: 'actions', label: 'Actions', value: () => '', render: (m: Master) => (
              <div className="row gap">
                <button className="btn btn-ghost btn-sm" disabled={!!downloading} onClick={() => download(m, 'template')}><Icon name="file" size={15} /> {downloading === `${m.key}:template` ? 'Preparing…' : 'Template'}</button>
                <button className="btn btn-ghost btn-sm" disabled={!!downloading} onClick={() => download(m, 'export')}><Icon name="download" size={15} /> {downloading === `${m.key}:export` ? 'Preparing…' : 'Export'}</button>
                {m.can_import && <button className="btn btn-sm" onClick={() => setImporting(m)}><Icon name="plus" size={15} /> Import</button>}
                <Link className="btn btn-ghost btn-sm" to={m.manage}>Manage</Link>
              </div>
            ) },
          ]} />
      </Card>
      {importing && <ImportDialog key={importing.key} master={importing} onClose={() => setImporting(null)} onImported={reload} />}
    </>
  );
}
