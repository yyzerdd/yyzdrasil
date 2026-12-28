import { useQuery } from '@tanstack/react-query';
import { useParams } from 'react-router-dom';
import { api, plural, type AlbumCard, type Artist } from '../api';
import { AlbumTile, Empty, Panel, Problem, Spinner } from '../ui';

function groups(list: AlbumCard[]): [string, AlbumCard[]][] {
  const of = (a: AlbumCard) => (a.secondary?.includes('Live') ? 'Live' : a.secondary?.includes('Compilation') ? 'Compilations' : a.secondary?.length ? 'Remixes, soundtracks and more' : a.type === 'Album' ? 'Albums' : a.type === 'EP' ? 'EPs' : a.type === 'Single' ? 'Singles' : 'Other');
  const order = ['Albums', 'EPs', 'Singles', 'Live', 'Compilations', 'Remixes, soundtracks and more', 'Other'];
  return order.map((k) => [k, list.filter((a) => of(a) === k)] as [string, AlbumCard[]]).filter(([, l]) => l.length);
}

export function ArtistPage() {
  const { id = '' } = useParams();
  const q = useQuery({ queryKey: ['artist', id], queryFn: () => api<Artist>(`artists/${id}`) });
  if (q.error) return <div className="panel"><Problem error={q.error} retry={() => q.refetch()} /></div>;
  if (!q.data) return <div className="panel loading"><Spinner /><p className="dim">Asking MusicBrainz about this artist</p></div>;
  const a = q.data;
  const have = a.albums.filter((x) => x.status === 'available').length;
  return (
    <>
      <section className="hero artist">
        {a.albums[0] && <div className="hero-back" style={{ backgroundImage: `url(/api/covers/${a.albums.find((x) => x.type === 'Album')?.id ?? a.albums[0].id}?size=500)` }} aria-hidden="true" />}
        <span className="medal big" aria-hidden="true">{a.name.replace(/^the /i, '').slice(0, 1).toUpperCase()}</span>
        <div className="hero-text">
          <h1>{a.name}</h1>
          {a.about && <p className="hero-artist">{a.about}</p>}
          <p>{[a.years && `Active ${a.years}`, ...a.genres].filter(Boolean).join(', ')}</p>
          {have > 0 && <p>{plural(have, 'release')} in your library</p>}
        </div>
      </section>
      {groups(a.albums).map(([name, list]) => <Panel key={name} title={name} side={<span className="dim">{list.length}</span>}><div className="grid">{list.map((x) => <AlbumTile key={x.id} album={{ ...x, artist: x.year ?? 'Undated' }} />)}</div></Panel>)}
      {!a.albums.length && <Panel><Empty title="No releases listed">MusicBrainz has no official releases for this artist yet.</Empty></Panel>}
    </>
  );
}
