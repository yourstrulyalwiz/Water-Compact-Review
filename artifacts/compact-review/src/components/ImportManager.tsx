import { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Download, FileUp, History, LockKeyhole, Upload } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

const api = '/api/compact-imports/';
const production = import.meta.env.PROD;
const environment = production ? 'production' : 'development';
const confirmation = production ? 'IMPORT LIVE' : 'APPLY';
type Access = {
  connected: boolean;
  dataset: string | null;
  writes: boolean;
  archive: boolean;
  operator: string | null;
};
type Country = {
  code: string;
  name: string;
  pages: number;
  screened: number;
  retained: number;
  yes: number;
  no: number;
  uncertain: number;
};
const approvalMessages = {
  missing: 'Set the production approval for this file before importing.',
  legacy: 'This deployment uses an older approval. Replace it once with the new value below.',
  format: 'Check the full production approval value for missing characters, quotes or extra spaces.',
  destination: 'The destination or import scope differs from the saved approval. Verify the database, dataset and scope before approving.',
  file: 'The saved approval covers a different file. Select the original file or review this one for approval.',
};
type Preview = {
  ticket?: string;
  approvalValue?: string;
  approvalIssue?: keyof typeof approvalMessages;
  state: 'ready' | 'offline' | 'blocked' | 'existing' | 'unchanged';
  problem?: string;
} & (
  | {
      countries: Country[];
      screened: number;
      retained: number;
      links: number;
      highlights: number;
      key: string;
      fingerprint: string;
      categories: { id: string; label: string }[];
      questions: { id: string; note: string }[];
    }
  | {
      changed: number;
      unchanged: number;
      scope: string;
      changes: {
        candidate_id: string;
        previous: string | null;
        next: string;
        date: string | null;
        source: string;
        changed_fields: string[];
      }[];
    }
);
type Event = {
  kind: string;
  label?: string;
  batch_id?: string;
  status: string;
  count?: string;
  at_time: string;
  operator?: string;
  reason?: string;
};
const fmt = (n: number) => n.toLocaleString('en-US');

function reportFile(name: string, contents: object) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(contents, null, 2)], { type: 'application/json' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function PackageSummary({ data }: { data: Extract<Preview, { countries: Country[] }> }) {
  const totals = data.countries.reduce(
    (s, c) => ({
      pages: s.pages + c.pages,
      yes: s.yes + c.yes,
      no: s.no + c.no,
      uncertain: s.uncertain + c.uncertain,
    }),
    { pages: 0, yes: 0, no: 0, uncertain: 0 },
  );
  return (
    <>
      <div className="flex items-center justify-between gap-2 flex-wrap text-slate-700">
        <span className="inline-flex items-center gap-1.5 text-emerald-800 font-medium">
          <CheckCircle2 size={15} /> Files verified · {data.key}
        </span>
        <span>
          {fmt(data.countries.length)} PDFs · {fmt(data.links)} evidence links · {fmt(data.highlights)}{' '}
          highlights
        </span>
      </div>
      <div className="overflow-x-auto rounded-md border bg-white">
        <table className="w-full text-right tabular-nums whitespace-nowrap">
          <caption className="sr-only">Candidates and target dates by country</caption>
          <thead className="bg-slate-100 text-slate-600">
            <tr>
              {['Country', 'Pages', 'Screened', 'Retained', 'Dated', 'No date', 'To confirm'].map((h) => (
                <th key={h} className="first:text-left px-3 py-2 font-medium">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.countries.map((c) => (
              <tr className="border-t hover:bg-slate-50" key={c.code}>
                <th scope="row" className="px-3 py-1 text-left font-medium">
                  {c.name}
                </th>
                {[c.pages, c.screened, c.retained, c.yes, c.no, c.uncertain].map((n, i) => (
                  <td key={i} className="px-3 py-1">
                    {fmt(n)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
          <tfoot className="bg-slate-100 font-semibold">
            <tr>
              <th className="px-3 py-2 text-left">Total</th>
              {[totals.pages, data.screened, data.retained, totals.yes, totals.no, totals.uncertain].map(
                (n, i) => (
                  <td key={i} className="px-3 py-2">
                    {fmt(n)}
                  </td>
                ),
              )}
            </tr>
          </tfoot>
        </table>
      </div>
      <p className="text-muted-foreground">
        Retained actions include those awaiting human review. All new decisions start pending.
      </p>
      {data.categories.length > 0 && (
        <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-amber-950 space-y-1">
          <p className="font-medium flex items-center gap-1.5">
            <AlertTriangle size={14} /> {data.categories.length} source categories to verify
          </p>
          {data.categories.map((c) => (
            <p key={c.id}>
              <span className="font-mono">{c.id}</span> · {c.label}
            </p>
          ))}
          <p className="text-amber-800">
            Each category must already exist in the destination registry before import.
          </p>
        </div>
      )}
      {data.questions.length > 0 && (
        <details className="rounded-md border bg-white p-3">
          <summary className="font-medium cursor-pointer">
            {data.questions.length} target dates to confirm
          </summary>
          {data.questions.map((q) => (
            <p key={q.id} className="mt-2 pt-2 border-t whitespace-pre-line">
              <strong>{q.id}</strong> · {q.note}
            </p>
          ))}
        </details>
      )}
    </>
  );
}

function ApprovalValue({ value }: { value: string }) {
  const [message, setMessage] = useState('');
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setMessage('Copied');
    } catch {
      setMessage('Select the value and use your keyboard to copy it.');
    }
  }
  return (
    <>
      <div className="flex items-center gap-2">
        <Input
          aria-label="Approval value for this file"
          readOnly
          onFocus={(e) => e.currentTarget.select()}
          className="min-w-0 font-mono text-xs"
          value={value}
        />
        <Button type="button" size="sm" variant="outline" onClick={copy}>Copy value</Button>
      </div>
      {message && <p role="status" className="mt-1 text-xs">{message}</p>}
    </>
  );
}

function Results({ data, archive }: { data: Preview; archive: boolean }) {
  const status = {
    blocked: data.problem?.startsWith('Unregistered taxonomy for ')
      ? 'The destination registry is missing categories for ' +
        data.problem.slice('Unregistered taxonomy for '.length) +
        '.'
      : (data.problem || 'The database check failed.').replace(/([^.!?])$/, '$1.'),
    existing: 'This batch is already in the dataset. No rows will be added.',
    offline:
      'The files passed validation. Connect the dataset to check for existing records and registered categories.',
    unchanged: 'The submitted dates match the current records.',
    ready:
      'Database checks passed.' +
      (data.ticket
        ? ''
        : 'countries' in data && !archive
          ? ' Private storage is required before import.'
          : data.approvalIssue
            ? ' ' + approvalMessages[data.approvalIssue]
            : ' This session is read-only.'),
  };
  const { ticket: _private, approvalValue: _approval, ...report } = data;
  return (
    <section className="space-y-3 border-t pt-3">
      <div className="flex justify-between items-center">
        <h3 className="font-semibold text-sm">Preview</h3>
        <button
          className="inline-flex gap-1 items-center text-slate-600 hover:underline"
          onClick={() => reportFile('compact-preview.json', report)}
        >
          <Download size={13} /> Save report
        </button>
      </div>
      <p role="status" className={data.state === 'blocked' ? 'text-amber-900 font-medium' : 'text-slate-700'}>
        {status[data.state]} No changes saved.
      </p>
      {production && data.approvalValue && !data.ticket && (
        <details className="rounded-md border bg-white p-3">
          <summary className="font-medium cursor-pointer">Production approval for this file</summary>
          <p className="my-2">
            After checking the report and backup, copy this value into the production secret{' '}
            <code>COMPACT_PRODUCTION_APPROVAL</code>. Republish and preview the same file again.
            This approval stays valid for this file and destination across republishes. Remove it after import.
          </p>
          <ApprovalValue value={data.approvalValue} />
        </details>
      )}
      {'countries' in data ? (
        <PackageSummary data={data} />
      ) : (
        <>
          <p>
            {data.scope === 'finalized' ? 'Final approvals' : 'Pending with unopposed Global approval'} ·{' '}
            {data.changed} changed · {data.unchanged} unchanged
          </p>
          <div className="max-h-64 overflow-auto divide-y bg-white rounded-md border">
            {data.changes.map((c) => (
              <article key={c.candidate_id} className="p-3 space-y-1">
                <p>
                  <strong>{c.candidate_id}</strong> · {c.previous || 'Unassessed'} → {c.next}
                  {c.date && ' · ' + c.date}
                </p>
                <p>{c.source}</p>
                <p className="text-muted-foreground">
                  Changes to {c.changed_fields.map((f) => f.replaceAll('_', ' ')).join(', ')}
                </p>
              </article>
            ))}
          </div>
        </>
      )}
    </section>
  );
}

function Manager({
  token,
  onApplied,
  setApplying,
}: {
  token?: string;
  onApplied: () => void;
  setApplying: (b: boolean) => void;
}) {
  const [key, setKey] = useState('');
  const [access, setAccess] = useState<Access>();
  const [tab, setTab] = useState('compact');
  const [scope, setScope] = useState('finalized');
  const [country, setCountry] = useState('');
  const [pending, setPending] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [file, setFile] = useState<File>();
  const [preview, setPreview] = useState<Preview>();
  const [reason, setReason] = useState('');
  const [confirm, setConfirm] = useState('');
  const [events, setEvents] = useState<Event[]>([]);
  const [recent, setRecent] = useState<Event[]>([]);
  const zip = tab === 'compact';

  // The production session is the one already issued by the reviewer picker.
  useEffect(() => {
    if (!production || !token) return;
    const controller = new AbortController();
    fetch(api + 'access', {
      headers: { Authorization: 'Bearer ' + token },
      cache: 'no-store',
      signal: controller.signal,
    })
      .then(async (r) => {
        if (!r.ok)
          throw Error(
            r.status === 401 || r.status === 403
              ? 'Select Billy again to refresh your reviewer session.'
              : 'Unable to check the live workspace.',
          );
        const data = await r.json();
        if (!controller.signal.aborted) setAccess(data);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    return () => controller.abort();
  }, [token]);

  function clearReport() {
    setPreview(undefined);
    setError('');
    setMessage('');
    setReason('');
    setConfirm('');
  }

  async function run(action: 'access' | 'template' | 'preview' | 'apply' | 'history') {
    if (pending) return;
    const upload = action === 'preview' || action === 'apply';
    if (upload && !file) return;
    const filters = '?' + new URLSearchParams({ scope, country });
    const command = upload
      ? action + '-' + tab + (zip ? '' : filters)
      : action === 'template'
        ? 'template' + filters
        : action;
    const auth: Record<string, string> = { Authorization: 'Bearer ' + (production ? token : key.trim()) };
    if (upload) auth['Content-Type'] = 'application/octet-stream';
    if (action === 'apply') {
      if (!preview?.ticket || confirm !== confirmation || !reason.trim()) return;
      auth['X-Compact-Preview'] = preview.ticket;
      auth['X-Compact-Reason'] = encodeURIComponent(reason.trim());
      auth['X-Compact-Confirm'] = confirm;
      setApplying(true);
    }
    clearReport();
    setPending(action);
    try {
      const response = await fetch(api + command, {
        method: action === 'access' ? 'GET' : 'POST',
        headers: auth,
        cache: 'no-store',
        body: upload ? file : undefined,
      });
      const result = await response.json().catch(() => null);
      if (!response.ok || !result) throw Error(result?.error || 'The import service is unavailable.');
      if (action === 'access') setAccess(result);
      if (action === 'history') setEvents(result.history);
      if (action === 'template') {
        if (result.rows.length)
          reportFile('target-dates-' + (country || 'all') + '-' + scope + '.json', result);
        setMessage(
          result.rows.length
            ? 'Downloaded ' + result.rows.length + ' eligible actions.'
            : 'No eligible actions for this selection.',
        );
      }
      if (action === 'preview') {
        setPreview(result);
        setRecent((previous) => [
          { kind: 'Preview', label: file!.name, status: result.state, at_time: new Date().toISOString() },
          ...previous,
        ]);
      }
      if (action === 'apply') {
        const updated = result.state === 'updated' || result.state === 'appended';
        setMessage((updated ? 'Saved in ' + environment : 'Already applied') + ' · ' + result.batch);
        if (updated) onApplied();
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Unable to complete the request.';
      setError(msg + (action === 'apply' ? ' Check history before retrying.' : ''));
      if (action === 'preview')
        setRecent((previous) => [
          { kind: 'Preview', label: file!.name, status: 'failed', at_time: new Date().toISOString() },
          ...previous,
        ]);
    } finally {
      setPending('');
      if (action === 'apply') setApplying(false);
    }
  }

  if (production && !access)
    return (
      <p className="text-sm" role={error ? 'alert' : 'status'}>
        {error || 'Checking the live workspace…'}
      </p>
    );
  if (!access)
    return (
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void run('access');
        }}
        className="space-y-3"
      >
        <label className="block text-xs font-medium">
          Administrator key
          <Input
            type="password"
            autoComplete="off"
            className="mt-1.5"
            value={key}
            onChange={(e) => setKey(e.target.value)}
            required
          />
        </label>
        <p className="text-xs text-muted-foreground">
          Use the key configured for this development workspace. Closing the window clears it.
        </p>
        {error && (
          <p role="alert" className="text-xs text-red-700">
            {error}
          </p>
        )}
        <Button size="sm" disabled={!!pending || !key.trim()}>
          <LockKeyhole />
          Open Import Manager
        </Button>
      </form>
    );

  return (
    <div className="min-w-0 space-y-4 text-xs leading-relaxed">
      <div className="flex flex-wrap justify-between items-center gap-2">
        <Tabs
          value={tab}
          onValueChange={(value) => {
            clearReport();
            setTab(value);
            setFile(undefined);
            if (value === 'history' && access.connected) {
              setEvents([]);
              void run('history');
            }
          }}
        >
          <TabsList className="max-w-full h-auto flex-wrap">
            <TabsTrigger disabled={!!pending} className="text-xs" value="compact">
              New compacts
            </TabsTrigger>
            <TabsTrigger disabled={!!pending} className="text-xs" value="dates">
              Target dates
            </TabsTrigger>
            <TabsTrigger disabled={!!pending} className="text-xs" value="history">
              History
            </TabsTrigger>
          </TabsList>
        </Tabs>
        <span className="text-muted-foreground break-all">
          {access.dataset || 'File checks only'} ·{' '}
          {production
            ? preview?.ticket
              ? 'Approved file'
              : 'Preview'
            : access.writes
              ? access.operator
              : 'Read-only'}
        </span>
      </div>
      {tab === 'history' ? (
        <>
          <div className="flex items-center gap-2">
            <History size={15} />
            <h3 className="font-medium">Previews in this window and recent saved batches</h3>
          </div>
          {!access.connected && <p>Connect the dataset to see saved batches.</p>}
          {!pending && !error && !events.length && !recent.length && <p>No checks or imports to display.</p>}
          {[...recent, ...events].map((row, i) => (
            <article key={i} className="border-b pb-2 break-words">
              <p className="font-medium">
                {row.kind} · {row.label || row.batch_id} · {row.status}
                {row.count && ' · ' + row.count + ' rows'}
              </p>
              <p className="text-muted-foreground">
                {new Date(row.at_time).toLocaleString()} {row.operator && ' · ' + row.operator}{' '}
                {row.reason && ' · ' + row.reason}
              </p>
            </article>
          ))}
        </>
      ) : (
        <>
          {zip ? (
            <p>
              Choose the v5.1 staging ZIP. The preview checks workbooks, PDFs, evidence and target dates
              before any import.
            </p>
          ) : (
            <div className="space-y-3">
              <p>
                Only the target date, status and source can change. Approved wording, reviewer comments and
                decisions stay intact.
              </p>
              {access.connected ? (
                <>
                  <div className="flex gap-2 flex-wrap items-end">
                    <label>
                      Eligible actions
                      <select
                        className="block bg-white border rounded-md h-9 px-2 mt-1"
                        value={scope}
                        onChange={(e) => {
                          clearReport();
                          setScope(e.target.value);
                        }}
                        disabled={!!pending}
                      >
                        <option value="finalized">Final approvals</option>
                        <option value="global-consensus">Unopposed Global votes (pending)</option>
                      </select>
                    </label>
                    <label>
                      Country code
                      <Input
                        className="mt-1 w-28"
                        placeholder="All"
                        maxLength={3}
                        value={country}
                        disabled={!!pending}
                        onChange={(e) => {
                          clearReport();
                          setCountry(e.target.value.toUpperCase().replace(/[^A-Z]/g, ''));
                        }}
                      />
                    </label>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={!!pending || (!!country && country.length !== 3)}
                      onClick={() => run('template')}
                    >
                      <Download />
                      Get template
                    </Button>
                  </div>
                  <p>
                    Keep only the actions you assessed. Enter Yes, No or Date to confirm and provide a source
                    or explanation. Include deadline text only for Yes. Use the same group and country when
                    uploading.
                  </p>
                </>
              ) : (
                <p>Connect the dataset to download or check a date template.</p>
              )}
            </div>
          )}
          {(zip || access.connected) && (
            <div className="flex items-center gap-3 flex-wrap p-3 border bg-white rounded-md">
              <label className="relative flex gap-2 flex-1 items-center min-w-40 cursor-pointer rounded focus-within:ring-2 focus-within:ring-blue-600 p-1">
                <FileUp className="shrink-0 text-slate-500" size={19} />
                <span className="truncate font-medium">
                  {file?.name || (zip ? 'Choose staging ZIP' : 'Choose completed JSON')}
                </span>
                <span className="shrink-0 text-muted-foreground">
                  {file
                    ? file.size < 1048576
                      ? Math.ceil(file.size / 1024) + ' KB'
                      : (file.size / 1048576).toFixed(1) + ' MB'
                    : zip
                      ? 'Up to 50 MB'
                      : 'Up to 5 MB'}
                </span>
                <input
                  key={tab}
                  aria-label={zip ? 'Choose staging ZIP' : 'Choose completed JSON'}
                  className="absolute inset-0 w-full opacity-0 cursor-pointer"
                  type="file"
                  accept={zip ? '.zip' : '.json'}
                  disabled={!!pending}
                  onChange={(e) => {
                    clearReport();
                    const selection = e.target.files?.[0];
                    if (
                      selection &&
                      (!selection.name.toLowerCase().endsWith(zip ? '.zip' : '.json') ||
                        !selection.size ||
                        selection.size > (zip ? 50 : 5) * 1048576)
                    ) {
                      setFile(undefined);
                      setError(
                        zip
                          ? 'Choose a nonempty ZIP up to 50 MB.'
                          : 'Choose a nonempty JSON file up to 5 MB.',
                      );
                    } else setFile(selection);
                  }}
                />
              </label>
              <Button
                size="sm"
                disabled={!!pending || !file || (!zip && !!country && country.length !== 3)}
                onClick={() => run('preview')}
              >
                {pending === 'preview' ? 'Checking…' : 'Preview'}
              </Button>
            </div>
          )}
          {preview && <Results data={preview} archive={access.archive} />}
          {preview?.ticket && (
            <section className="border-t pt-3 space-y-2">
              <p className="font-semibold">
                Confirm changes to {access.dataset} ·{' '}
                {production ? 'Live production data' : 'Development only'}
              </p>
              <label className="block">
                Reason for change
                <Input maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
              </label>
              <div className="flex items-end gap-2 flex-wrap">
                <label>
                  Type {confirmation} to confirm
                  <Input className="w-36" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
                </label>
                <Button
                  size="sm"
                  disabled={!!pending || confirm !== confirmation || !reason.trim()}
                  onClick={() => run('apply')}
                >
                  {(zip ? 'Append to ' : 'Update dates in ') + environment}
                </Button>
              </div>
            </section>
          )}
        </>
      )}
      {pending && (
        <p role="status">
          {pending === 'preview'
            ? 'Checking the file and its contents…'
            : pending === 'apply'
              ? 'Saving in ' + environment + '…'
              : 'Loading…'}
        </p>
      )}
      {message && (
        <p role="status" className="text-emerald-800">
          {message}
        </p>
      )}
      {error && (
        <p role="alert" className="text-red-700 break-words">
          {error}
        </p>
      )}
    </div>
  );
}

export default function ImportManager({ token, onApplied }: { token?: string; onApplied: () => void }) {
  const [available, setAvailable] = useState(production && !!token);
  const [open, setOpen] = useState(false);
  const [applying, setApplying] = useState(false);
  useEffect(() => {
    if (production) return;
    fetch(api + 'status', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((s) => setAvailable(s?.available === true))
      .catch(() => {});
  }, []);
  if (!available) return null;
  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (!applying) setOpen(value);
      }}
    >
      <DialogTrigger className="flex items-center gap-1.5 text-xs border rounded-md px-2.5 py-1.5 hover:bg-muted">
        <Upload size={14} />
        Imports
      </DialogTrigger>
      <DialogContent className="w-[94vw] max-w-3xl max-h-[90dvh] grid-cols-1 bg-slate-50 p-4 sm:p-6">
        <DialogHeader>
          <DialogTitle>Import Manager</DialogTitle>
          <DialogDescription className="text-xs">
            {production ? (
              <strong className="text-amber-800">Production · Billy</strong>
            ) : (
              'Development workspace'
            )}{' '}
            · Previewing a file leaves the database unchanged.
          </DialogDescription>
        </DialogHeader>
        {open && <Manager token={token} onApplied={onApplied} setApplying={setApplying} />}
      </DialogContent>
    </Dialog>
  );
}
