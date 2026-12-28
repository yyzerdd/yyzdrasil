import { useQuery } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { api, type AlbumCard, type LibraryAlbum } from '../api';
import { useJobs } from '../App';
import { AlbumTile, Badge, Button, Cover, Panel, Problem, TileSkeletons } from '../ui';
import { JobRow } from './Activity';

function Slider({ title, side, children }: { title: string; side?: ReactNode; children: ReactNode }) {
  const rail = useRef<HTMLDivElement>(null);
  const move = (d: number) => rail.current?.scrollBy({ left: d * rail.current.clientWidth * 0.85, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  return (
    <Panel title={title} side={<div className="slider-side">{side}<span className="arrows"><Button small aria-label="Back" icon={<ChevronLeft size={18} />} onClick={() => move(-1)} /><Button small aria-label="Forward" icon={<ChevronRight size={18} />} onClick={() => move(1)} /></span></div>}>
      <div className="rail" ref={rail}>{children}</div>
    </Panel>
  );
}

const RANGES = [['week', 'This week'], ['month', 'This month'], ['year', 'This year'], ['all_time', 'All time']];

export function DiscoverPage() {
  const [range, setRange] = useState('month');
  const fresh = useQuery({ queryKey: ['fresh'], queryFn: () => api<AlbumCard[]>('discover/fresh') });
  const trending = useQuery({ queryKey: ['trending', range], queryFn: () => api<AlbumCard[]>(`discover/trending?range=${range}`) });
  const added = useQuery({ queryKey: ['library', 'recent'], queryFn: () => api<{ albums: LibraryAlbum[] }>('library?sort=added&limit=20') });
  const jobs = (useJobs().data ?? []).filter((j) => !['done', 'cancelled', 'declined'].includes(j.status)).slice(0, 4);
  const cards = (q: typeof fresh) => (q.isPending ? <TileSkeletons /> : q.error ? <Problem error={q.error} retry={() => q.refetch()} /> : q.data.length ? q.data.map((a) => <AlbumTile key={a.id} album={a} />) : <p className="dim">Nothing to show right now.</p>);
  return (
    <>
      <h1 className="sr">Discover</h1>
      {jobs.length > 0 && <Panel title="On its way" side={<Link to="/activity">All activity</Link>}><div className="rows">{jobs.map((j) => <JobRow key={j.id} job={j} />)}</div></Panel>}
      <Slider title="Popular right now" side={<select className="input slim" aria-label="Time range" value={range} onChange={(e) => setRange(e.target.value)}>{RANGES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>}>{cards(trending)}</Slider>
      <Slider title="New releases">{cards(fresh)}</Slider>
      {!!added.data?.albums.length && (
        <Slider title="Recently added" side={<Link to="/library">Library</Link>}>
          {added.data.albums.map((a) => <LibraryTile key={a.id} a={a} />)}
        </Slider>
      )}
    </>
  );
}

export function LibraryTile({ a }: { a: LibraryAlbum }) {
  return (
    <div className="tile">
      <Link to={`/library/${a.id}`} className="tile-link">
        <Cover src={`/api/library/${a.id}/cover`} alt="" />
        <strong>{a.title}</strong>
        <span className="dim">{a.artist}</span>
      </Link>
      {a.status === 'partial' && <Badge status="partial" dot />}
    </div>
  );
}
