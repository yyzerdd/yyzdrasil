import { useQuery } from '@tanstack/react-query';
import { Download, ListFilter, Search } from 'lucide-react';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, time, type AlbumCard, type ArtistCard, type SongCard } from '../api';
import { AlbumTile, Button, Cover, Empty, Problem, Spinner, TileSkeletons, useMe, useRequest } from '../ui';
import { SourcePicker } from './SourcePicker';

const TYPES = [['albums', 'Albums'], ['artists', 'Artists'], ['songs', 'Songs']] as const;

export function SearchPage() {
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const type = (params.get('type') as 'albums' | 'artists' | 'songs') || 'albums';
  const r = useQuery({ queryKey: ['search', type, q], queryFn: () => api<unknown[]>(`search?${new URLSearchParams({ q, type })}`), enabled: !!q });
  if (!q) return <div className="panel"><Empty title="What do you want to hear?" icon={<Search size={34} strokeWidth={1.4} />}>Type an album, artist or song in the bar above. Mixing them works too, like "radiohead in rainbows".</Empty></div>;
  return (
    <section className="panel">
      <header className="panel-head">
        <h1>Results for {q}</h1>
        <div className="seg" role="group" aria-label="What to search for">{TYPES.map(([v, l]) => <button key={v} type="button" aria-pressed={type === v} onClick={() => setParams({ q, type: v }, { replace: true })}>{l}</button>)}</div>
      </header>
      {r.error ? <Problem error={r.error} retry={() => r.refetch()} />
        : r.isPending ? (type === 'albums' ? <div className="grid"><TileSkeletons n={12} /></div> : <Spinner />)
        : !r.data.length ? <Empty title={`No ${type} found`}>Check the spelling, or try fewer words.</Empty>
        : type === 'albums' ? <div className="grid">{(r.data as AlbumCard[]).map((a) => <AlbumTile key={a.id} album={a} />)}</div>
        : type === 'artists' ? <div className="people">{(r.data as ArtistCard[]).map((a) => (
            <Link key={a.id} to={`/artist/${a.id}`} className="person"><span className="medal" aria-hidden="true">{a.name.replace(/^the /i, '').slice(0, 1).toUpperCase()}</span><span><strong>{a.name}</strong><span className="dim">{a.about || [a.type, a.country].filter(Boolean).join(', ')}</span></span></Link>))}</div>
        : <div className="rows">{(r.data as SongCard[]).map((s) => <Song key={s.id} s={s} />)}</div>}
    </section>
  );
}

function Song({ s }: { s: SongCard }) {
  const me = useMe();
  const req = useRequest();
  const [picking, setPicking] = useState(false);
  return (
    <div className="row">
      <Cover src={`/api/covers/${s.albumId}`} alt="" />
      <div className="row-main"><strong>{s.title}</strong><span className="dim">{s.artistId ? <Link to={`/artist/${s.artistId}`}>{s.artist}</Link> : s.artist}, from <Link to={`/album/${s.albumId}`}>{s.album}</Link></span></div>
      <span className="dim num">{time((s.length ?? 0) / 1000)}</span>
      <div className="row-actions">
        <Button small icon={<ListFilter size={15} />} onClick={() => setPicking(true)} aria-label={`Choose a source for ${s.title}`} title="Choose a source" />
        <Button small look="primary" icon={<Download size={15} />} busy={req.isPending} disabled={req.isSuccess} onClick={() => req.mutate({ kind: 'track', albumId: s.albumId, recordingId: s.id })}>{req.isSuccess ? 'Sent' : me.autoApprove ? 'Download' : 'Request'}</Button>
      </div>
      {picking && <SourcePicker what={{ kind: 'track', albumId: s.albumId, recordingId: s.id }} title={s.title} onClose={() => setPicking(false)} />}
    </div>
  );
}
