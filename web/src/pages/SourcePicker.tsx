import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, Download, Search, TriangleAlert } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { api, plural, size, time, type Candidate, type SourceRun } from '../api';
import { Button, Empty, Modal, Problem, useMe, useRequest, useToast } from '../ui';

export interface What { kind: 'album' | 'track'; albumId: string; releaseId?: string; recordingId?: string }

/** Pick a download by hand, like interactive search in Radarr and Sonarr. */
export function SourcePicker({ what, title, onClose }: { what: What; title: string; onClose: () => void }) {
  const [id, setId] = useState<string | null>(null);
  const [err, setErr] = useState<Error | null>(null);
  const [query, setQuery] = useState('');
  const [format, setFormat] = useState('');
  const toast = useToast();
  const qc = useQueryClient();
  const start = (custom?: string) => {
    setId(null); setErr(null);
    api<{ id: string }>('sources', 'POST', { ...what, query: custom }).then((r) => setId(r.id), setErr);
  };
  // Keyed on nothing: a new picker is mounted for each album or song.
  useEffect(() => {
    let live = true;
    api<{ id: string }>('sources', 'POST', what).then((r) => live && setId(r.id), (e) => live && setErr(e));
    return () => { live = false; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const run = useQuery({ queryKey: ['source', id], queryFn: () => api<SourceRun>(`sources/${id}`), enabled: !!id, refetchInterval: (q) => (q.state.data && !q.state.data.running ? false : 700), staleTime: Infinity });
  const req = useRequest();
  const d = run.data;
  const list = useMemo(() => (d?.candidates ?? []).filter((c) => !format || c.quality === format), [d, format]);
  const formats = useMemo(() => [...new Map((d?.candidates ?? []).map((c) => [c.quality, c.detail.split(' ')[0]])).entries()], [d]);
  const good = list.filter((c) => !c.rejections.length);
  const rest = list.filter((c) => c.rejections.length);
  const searching = !err && (!d || d.running);
  const pick = (c: Candidate) => req.mutateAsync({ ...what, sourceId: id!, candidateId: c.id }).then(() => { void qc.invalidateQueries({ queryKey: ['jobs'] }); onClose(); }, () => {});
  const row = (c: Candidate) => <Source key={c.id} c={c} run={d!} onPick={() => pick(c)} busy={req.isPending && req.variables?.candidateId === c.id} />;
  return (
    <Modal title={`Sources for ${title}`} onClose={onClose} wide>
      <form className="source-bar" onSubmit={(e) => { e.preventDefault(); if (query.trim().length < 3) toast('Type at least 3 letters.', true); else start(query); }}>
        <input className="input" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={d?.query ? `Searched for "${d.query}"` : 'Search with your own words'} aria-label="Search Soulseek with your own words" />
        <Button type="submit" icon={<Search size={16} />} disabled={searching}>Search again</Button>
        {formats.length > 1 && <select className="input slim" aria-label="Quality" value={format} onChange={(e) => setFormat(e.target.value)}><option value="">All qualities</option>{formats.map(([q]) => <option key={q} value={q}>{QUALITY[q] ?? q}</option>)}</select>}
      </form>
      {err || run.error || d?.error ? <Problem error={err ?? run.error ?? new Error(d!.error!)} retry={() => start(query || undefined)} />
        : searching ? <div className="searching"><div className="progress busy" role="progressbar" aria-label="Searching"><i /></div><p>{d?.files ? `Asking around on Soulseek. ${plural(d.files, 'file')} so far.` : 'Asking around on Soulseek. This takes about 15 seconds.'}</p></div>
        : !list.length ? <Empty title="No one is sharing this right now">Soulseek only shows people who are online, so trying again later often works. You can also search with your own words above.</Empty>
        : <div className="sources">
            {good.map(row)}
            {rest.length > 0 && <p className="sources-split">{good.length ? 'These have a problem, so automatic downloads skip them' : 'Nothing is a clean match. These are the closest'}</p>}
            {rest.map(row)}
          </div>}
    </Modal>
  );
}

const QUALITY: Record<string, string> = { flac24: 'FLAC 24-bit', flac16: 'FLAC 16-bit', lossless: 'Other lossless', mp3_320: 'MP3 320', mp3_v0: 'MP3 V0 / 256', aac_ogg: 'AAC, OGG, Opus', mp3_192: 'MP3 160 to 224', low: 'Lower' };

function Source({ c, run, onPick, busy }: { c: Candidate; run: SourceRun; onPick: () => void; busy: boolean }) {
  const [open, setOpen] = useState(false);
  const me = useMe();
  const names = new Map(run.target.tracks.map((t) => [t.idx, t.title]));
  const folder = c.folder.split(/[\\/]/).filter(Boolean);
  const label = run.target.kind === 'track' ? c.files[0].name : folder.at(-1) ?? c.folder;
  return (
    <div className={`source ${c.rejections.length ? 'meh' : ''}`}>
      <button type="button" className="source-name" aria-expanded={open} onClick={() => setOpen(!open)}>
        <ChevronDown size={16} className={open ? 'up' : ''} aria-hidden="true" />
        <span><strong>{label}</strong><span className="dim">{c.username}</span></span>
      </button>
      <span className="source-q">{c.detail}</span>
      <span className="num">{run.target.kind === 'album' ? `${c.matched} of ${c.wanted} tracks` : time(c.files[0].length)}</span>
      <span className="num">{size(c.size)}</span>
      <span className={c.freeSlot ? 'free' : 'dim'}>{c.freeSlot ? 'Ready now' : `${c.queue} in line`}<span className="dim"> {c.speed ? `${(c.speed / 1e6).toFixed(1)} MB/s` : ''}</span></span>
      <Button small look={c.rejections.length ? 'plain' : 'primary'} icon={<Download size={15} />} busy={busy} onClick={onPick}>{me.autoApprove ? 'Download' : 'Request'}</Button>
      {c.rejections.length > 0 && <ul className="source-why">{c.rejections.map((r) => <li key={r}><TriangleAlert size={13} aria-hidden="true" />{r}</li>)}</ul>}
      {open && (
        <div className="source-files">
          <p className="dim">{folder.join(' / ')}</p>
          <ul>{c.files.map((f) => <li key={f.filename} className={f.trackIdx === null ? 'skip' : ''}><span>{f.name}</span><span className="dim">{f.trackIdx === null ? 'not needed, skipped' : names.get(f.trackIdx)}</span><span className="dim num">{time(f.length)}</span><span className="dim num">{size(f.size)}</span></li>)}</ul>
        </div>
      )}
    </div>
  );
}
