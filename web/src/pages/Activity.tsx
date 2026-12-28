import { Check, ListFilter, RotateCcw, Trash2, X } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ago, api, size, type Job, type JobStatus } from '../api';
import { useJobs } from '../App';
import { Button, Cover, Empty, Problem, Spinner, useAction, useMe } from '../ui';
import { SourcePicker } from './SourcePicker';

const WORDS: Record<JobStatus, [string, string]> = {
  pending: ['Waiting for approval', 'wait'], searching: ['Searching', 'work'], downloading: ['Downloading', 'work'], importing: ['Adding to library', 'work'],
  done: ['In library', 'good'], failed: ['Needs attention', 'bad'], declined: ['Declined', 'bad'], cancelled: ['Cancelled', 'part'],
};

export function JobRow({ job: j, bare }: { job: Job; bare?: boolean }) {
  const me = useMe();
  const act = useAction((a: string) => (a === 'remove' ? api(`requests/${j.id}`, 'DELETE') : api(`requests/${j.id}/${a}`, 'POST')));
  const [picking, setPicking] = useState(false);
  const admin = me.role === 'admin';
  const pct = j.source?.size ? Math.min(100, (j.bytes / j.source.size) * 100) : 0;
  const [word, cls] = WORDS[j.status];
  const running = ['searching', 'downloading', 'importing'].includes(j.status);
  const over = ['done', 'failed', 'declined', 'cancelled'].includes(j.status);
  return (
    <div className={`row job ${bare ? 'bare' : ''}`}>
      {!bare && <Link to={`/album/${j.albumId}`} aria-label={`Open ${j.album}`}><Cover src={`/api/covers/${j.albumId}`} alt="" /></Link>}
      <div className="row-main">
        {!bare && <strong><Link to={`/album/${j.albumId}`}>{j.title}</Link></strong>}
        {!bare && <span className="dim">{j.artist}{j.kind === 'track' ? `, song from ${j.album}` : ''}{j.user ? `. Asked for by ${j.user} ${ago(j.createdAt)}` : ''}</span>}
        {running && (
          <div className="job-progress">
            <div className={`progress ${j.status === 'downloading' && pct ? '' : 'busy'}`} role="progressbar" aria-label={word} aria-valuenow={j.status === 'downloading' ? Math.round(pct) : undefined}><i style={j.status === 'downloading' && pct ? { width: `${pct}%` } : undefined} /></div>
            <span className="dim">{j.message}{j.status === 'downloading' && j.source ? `. ${j.filesDone} of ${j.source.files} done${j.speed ? `, ${(j.speed / 1e6).toFixed(1)} MB/s` : ''}` : ''}</span>
          </div>
        )}
        {j.status === 'failed' && <span className="job-why">{j.message}</span>}
        {j.status === 'done' && j.source && <span className="dim">{j.source.detail}, {size(j.source.size)}, from {j.source.username}</span>}
      </div>
      <span className={`chip ${cls}`}>{word}</span>
      <div className="row-actions">
        {j.status === 'pending' && admin && <Button small look="primary" icon={<Check size={15} />} disabled={act.isPending} onClick={() => act.mutate('approve')}>Approve</Button>}
        {j.status === 'pending' && admin && <Button small icon={<X size={15} />} disabled={act.isPending} onClick={() => act.mutate('decline')}>Decline</Button>}
        {(j.status === 'searching' || j.status === 'downloading' || (j.status === 'pending' && !admin)) && <Button small icon={<X size={15} />} busy={act.isPending} onClick={() => act.mutate('cancel')}>Cancel</Button>}
        {j.status === 'failed' && <Button small look="primary" icon={<ListFilter size={15} />} onClick={() => setPicking(true)}>Choose a source</Button>}
        {['failed', 'cancelled'].includes(j.status) && me.autoApprove && <Button small icon={<RotateCcw size={15} />} busy={act.isPending} onClick={() => act.mutate('retry')}>Retry</Button>}
        {over && <Button small icon={<Trash2 size={15} />} disabled={act.isPending} onClick={() => act.mutate('remove')} aria-label={`Remove ${j.title} from this list`} title="Remove from this list" />}
      </div>
      {picking && <SourcePicker what={{ kind: j.kind, albumId: j.albumId, releaseId: j.releaseId, recordingId: j.recordingId ?? undefined }} title={j.title} onClose={() => setPicking(false)} />}
    </div>
  );
}

const TABS: [string, string, JobStatus[] | null][] = [
  ['all', 'All', null], ['active', 'In progress', ['searching', 'downloading', 'importing']], ['pending', 'Waiting', ['pending']], ['failed', 'Needs attention', ['failed']], ['done', 'Finished', ['done', 'declined', 'cancelled']],
];

export function ActivityPage() {
  const jobs = useJobs();
  const [tab, setTab] = useState('all');
  const states = TABS.find((t) => t[0] === tab)![2];
  const list = (jobs.data ?? []).filter((j) => !states || states.includes(j.status));
  return (
    <section className="panel">
      <header className="panel-head"><h1>Activity</h1>
        <div className="seg" role="group" aria-label="Show">{TABS.map(([v, l, st]) => { const n = st && v !== 'done' ? jobs.data?.filter((j) => st.includes(j.status)).length : 0; return <button key={v} type="button" aria-pressed={tab === v} onClick={() => setTab(v)}>{l}{n ? ` ${n}` : ''}</button>; })}</div>
      </header>
      {jobs.isPending ? <Spinner /> : jobs.error ? <Problem error={jobs.error} retry={() => jobs.refetch()} />
        : list.length ? <div className="rows">{list.map((j) => <JobRow key={j.id} job={j} />)}</div>
        : <Empty title={tab === 'all' ? 'No downloads yet' : 'Nothing here'}>{tab === 'all' ? <>Find something on <Link to="/">Discover</Link> or search for it above.</> : undefined}</Empty>}
    </section>
  );
}
