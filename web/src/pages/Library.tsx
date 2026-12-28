import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { RefreshCw, Trash2 } from 'lucide-react';
import { useDeferredValue, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, plural, size, time, type LibraryAlbum, type LibraryDetail, type LibraryStats } from '../api';
import { Badge, Button, Confirm, Cover, Empty, Panel, Problem, Spinner, TileSkeletons, useAction, useMe } from '../ui';
import { LibraryTile } from './Discover';

export function DeleteAlbum({ id, title, count, onClose, onDone }: { id: number; title: string; count: number; onClose: () => void; onDone?: () => void }) {
  const del = useAction(() => api(`library/${id}`, 'DELETE').then((r) => { onDone?.(); return r; }), `Deleted ${title}`);
  return <Confirm title="Delete this album?" action="Delete album" busy={del.isPending} onClose={onClose} onYes={() => del.mutate(undefined, { onSuccess: onClose })}><p><strong>{title}</strong> and its {plural(count, 'song')} will be deleted from the music folder. Jellyfin will lose it too.</p></Confirm>;
}
export function DeleteTrack({ id, title, onClose, onDone }: { id: number; title: string; onClose: () => void; onDone?: (r: { albumLeft: boolean }) => void }) {
  const del = useAction(() => api<{ albumLeft: boolean }>(`tracks/${id}`, 'DELETE').then((r) => { onDone?.(r); return r; }), `Deleted ${title}`);
  return <Confirm title="Delete this song?" action="Delete song" busy={del.isPending} onClose={onClose} onYes={() => del.mutate(undefined, { onSuccess: onClose })}><p><strong>{title}</strong> will be deleted from the music folder. Jellyfin will lose it too.</p></Confirm>;
}

const SORTS = [['added', 'Recently added'], ['artist', 'Artist'], ['title', 'Album title'], ['year', 'Newest release']];
const PAGE = 60;

export function LibraryPage() {
  const me = useMe();
  const [text, setText] = useState('');
  const [sort, setSort] = useState('added');
  const q = useDeferredValue(text.trim());
  const stats = useQuery({ queryKey: ['library', 'stats'], queryFn: () => api<LibraryStats>('library/stats'), refetchInterval: (x) => (x.state.data?.scan.running ? 1000 : 30000) });
  const list = useInfiniteQuery({
    queryKey: ['library', 'list', q, sort], initialPageParam: 0,
    queryFn: ({ pageParam }) => api<{ total: number; albums: LibraryAlbum[] }>(`library?${new URLSearchParams({ q, sort, limit: String(PAGE), offset: String(pageParam) })}`),
    getNextPageParam: (last, pages) => { const n = pages.reduce((s, p) => s + p.albums.length, 0); return n < last.total && last.albums.length ? n : undefined; },
  });
  const scan = useAction(() => api('library/scan', 'POST'), 'Scan started');
  const s = stats.data;
  const albums = list.data?.pages.flatMap((p) => p.albums) ?? [];
  return (
    <section className="panel">
      <header className="panel-head">
        <div><h1>Library</h1>{s && <p className="dim">{s.scan.running ? `Scanning${s.scan.total ? `, ${s.scan.done} of ${s.scan.total} files` : ''}` : `${plural(s.albums, 'album')}, ${plural(s.songs, 'song')}${s.size ? `, ${size(s.size)}` : ''}`}</p>}</div>
        <div className="tools">
          <input className="input slim" type="search" placeholder="Filter by name" aria-label="Filter library" value={text} onChange={(e) => setText(e.target.value)} />
          <select className="input slim" aria-label="Sort by" value={sort} onChange={(e) => setSort(e.target.value)}>{SORTS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
          {me.role === 'admin' && <Button icon={<RefreshCw size={16} />} busy={scan.isPending || s?.scan.running} onClick={() => scan.mutate()}>Scan</Button>}
        </div>
      </header>
      {list.error ? <Problem error={list.error} retry={() => list.refetch()} />
        : list.isPending ? <div className="grid"><TileSkeletons n={12} /></div>
        : albums.length ? <div className="grid">{albums.map((a) => <LibraryTile key={a.id} a={a} />)}</div>
        : q ? <Empty title="No matches">Nothing in the library has "{q}" in its name.</Empty>
        : s && !s.configured ? <Empty title="No music folder yet">{me.role === 'admin' ? <Link to="/settings/library">Choose a music folder in Settings</Link> : 'An admin still has to choose one.'}</Empty>
        : <Empty title="No music yet">Albums you download show up here.{s?.scan.message && !s.scan.running && !/^\d/.test(s.scan.message) ? ` ${s.scan.message}` : ''}</Empty>}
      {list.hasNextPage && <div className="more"><Button busy={list.isFetchingNextPage} onClick={() => list.fetchNextPage()}>Show more</Button></div>}
    </section>
  );
}

export function LibraryAlbumPage() {
  const { id = '' } = useParams();
  const me = useMe();
  const go = useNavigate();
  const q = useQuery({ queryKey: ['library', 'album', id], queryFn: () => api<LibraryDetail>(`library/${id}`) });
  const [gone, setGone] = useState<{ id: number; title: string } | 'album' | null>(null);
  if (q.error) return <div className="panel"><Empty title="Not in the library"><p>{q.error.message}</p><Link to="/library">Back to the library</Link></Empty></div>;
  if (!q.data) return <div className="panel loading"><Spinner /></div>;
  const a = q.data;
  const total = a.tracks.reduce((n, t) => n + t.size, 0);
  const partial = !!a.expected && a.tracks.length < a.expected;
  const discs = new Set(a.tracks.map((t) => t.disc)).size;
  return (
    <>
      <section className="hero">
        <div className="hero-back" style={{ backgroundImage: `url(/api/library/${a.id}/cover)` }} aria-hidden="true" />
        <Cover src={`/api/library/${a.id}/cover`} alt={`Cover of ${a.title}`} big />
        <div className="hero-text">
          <Badge status={partial ? 'partial' : 'available'} />
          <h1>{a.title}</h1>
          <p className="hero-artist">{a.artist}</p>
          <p>{[a.year, partial ? `${a.tracks.length} of ${a.expected} tracks` : plural(a.tracks.length, 'track'), size(total)].filter(Boolean).join(', ')}</p>
          <div className="actions">
            {a.rg && <Link className="btn plain" to={`/album/${a.rg}`}><span>{partial ? 'Get the missing songs' : 'Album page'}</span></Link>}
            {!a.rg && <Link className="btn plain" to={`/search?${new URLSearchParams({ q: `${a.artist} ${a.title}` })}`}><span>Look it up</span></Link>}
            {me.canDelete && <Button look="danger" icon={<Trash2 size={18} />} onClick={() => setGone('album')}>Delete album</Button>}
          </div>
        </div>
      </section>
      <Panel title="Files" side={<span className="dim path">{a.folder}</span>}>
        <ol className="tracks">
          {a.tracks.map((t) => (
            <li key={t.id}>
              <span className="num dim">{discs > 1 ? `${t.disc}-` : ''}{t.track || ''}</span>
              <span className="track-name" title={t.file}>{t.title}{t.artist !== a.artist && <span className="dim">{t.artist}</span>}</span>
              <span className="dim quality">{t.format} {t.format === 'FLAC' && t.bitDepth ? `${t.bitDepth}-bit ${(t.sampleRate ?? 0) / 1000} kHz` : t.bitrate ? `${t.bitrate} kbps` : ''}</span>
              <span className="num dim">{size(t.size)}</span>
              <span className="num dim">{time(t.duration)}</span>
              {me.canDelete && <span className="track-actions"><Button small icon={<Trash2 size={15} />} aria-label={`Delete ${t.title}`} title="Delete song" onClick={() => setGone(t)} /></span>}
            </li>
          ))}
        </ol>
      </Panel>
      {gone === 'album' && <DeleteAlbum id={a.id} title={a.title} count={a.tracks.length} onClose={() => setGone(null)} onDone={() => go('/library', { replace: true })} />}
      {gone && gone !== 'album' && <DeleteTrack id={gone.id} title={gone.title} onClose={() => setGone(null)} onDone={(r) => { if (!r.albumLeft) go('/library', { replace: true }); }} />}
    </>
  );
}
