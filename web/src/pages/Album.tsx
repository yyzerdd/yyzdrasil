import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Check, Download, ListFilter, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { api, plural, time, type Album, type Edition, type Track } from '../api';
import { Badge, Button, Cover, Panel, Problem, Spinner, useMe, useRequest } from '../ui';
import { JobRow } from './Activity';
import { DeleteAlbum, DeleteTrack } from './Library';
import { SourcePicker, type What } from './SourcePicker';

const region = (c?: string) => {
  if (!c || c === 'XW') return c ? 'Worldwide' : '';
  if (c === 'XE') return 'Europe';
  try { return new Intl.DisplayNames(['en'], { type: 'region' }).of(c) ?? c; } catch { return c; }
};
const editionName = (e: Edition) => [e.date?.slice(0, 4) || 'Undated', region(e.country), e.format, plural(e.tracks, 'track')].filter(Boolean).join(', ') + (e.note ? ` (${e.note})` : '');

export function AlbumPage() {
  const { id = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const release = params.get('release') ?? '';
  const me = useMe();
  const q = useQuery({ queryKey: ['album', id, release], queryFn: () => api<Album>(`albums/${id}${release ? `?release=${release}` : ''}`), placeholderData: keepPreviousData });
  const req = useRequest();
  const [picking, setPicking] = useState<{ what: What; title: string } | null>(null);
  const [deleting, setDeleting] = useState<Track | 'album' | null>(null);
  if (q.error) return <div className="panel"><Problem error={q.error} retry={() => q.refetch()} /></div>;
  if (!q.data) return <div className="panel loading"><Spinner /><p className="dim">Asking MusicBrainz about this album</p></div>;
  const a = q.data;
  const what: What = { kind: 'album', albumId: a.id, releaseId: a.releaseId };
  const total = a.tracks.reduce((n, t) => n + (t.length ?? 0), 0) / 1000;
  const verb = me.autoApprove ? 'Download' : 'Request';
  const have = a.tracks.filter((t) => t.file).length;
  return (
    <>
      <section className="hero">
        <div className="hero-back" style={{ backgroundImage: `url(/api/covers/${a.id}?size=500)` }} aria-hidden="true" />
        <Cover src={`/api/covers/${a.id}?size=500`} alt={`Cover of ${a.title}`} big />
        <div className="hero-text">
          <Badge status={a.status} />
          <h1>{a.title}</h1>
          <p className="hero-artist">{a.artistId ? <Link to={`/artist/${a.artistId}`}>{a.artist}</Link> : a.artist}</p>
          <p>{[[...(a.secondary ?? []), a.type ?? 'Release'].join(' '), a.year, plural(a.tracks.length, 'track'), total ? `${Math.round(total / 60) || 1} min` : ''].filter(Boolean).join(', ')}</p>
          <div className="actions">
            {!a.job && <Button look={a.status === 'available' ? 'plain' : 'primary'} icon={<Download size={18} />} busy={req.isPending} onClick={() => req.mutate(what)}>{a.status === 'available' ? `${verb} again` : a.status === 'partial' ? `${verb} full album` : verb}</Button>}
            {!a.job && <Button icon={<ListFilter size={18} />} onClick={() => setPicking({ what, title: a.title })}>Choose a source</Button>}
            {a.libraryId && me.canDelete && <Button look="danger" icon={<Trash2 size={18} />} onClick={() => setDeleting('album')}>Delete</Button>}
          </div>
        </div>
      </section>
      {a.job && <Panel><JobRow job={a.job} bare /></Panel>}
      <div className="columns">
        <Panel title="Tracks" side={have > 0 && have < a.tracks.length ? <span className="dim">{have} of {a.tracks.length} in library</span> : undefined}>
          {Array.from({ length: a.discs }, (_, d) => (
            <div key={d}>
              {a.discs > 1 && <h3 className="disc">Disc {d + 1}</h3>}
              <ol className="tracks">
                {a.tracks.filter((t) => t.disc === d + 1).map((t) => (
                  <li key={t.idx}>
                    <span className="num dim">{t.pos}</span>
                    <span className="track-name">{t.title}{t.artist !== a.artist && <span className="dim">{t.artist}</span>}</span>
                    {t.file && <span className="have"><Check size={14} strokeWidth={3} aria-label="In library" />{t.file.format}</span>}
                    <span className="num dim">{time((t.length ?? 0) / 1000)}</span>
                    <span className="track-actions">
                      {t.busy ? <Spinner /> : t.file
                        ? me.canDelete && <Button small icon={<Trash2 size={15} />} aria-label={`Delete ${t.title}`} title="Delete song" onClick={() => setDeleting(t)} />
                        : !a.job && <>
                            <Button small icon={<ListFilter size={15} />} aria-label={`Choose a source for ${t.title}`} title="Choose a source" onClick={() => setPicking({ what: { ...what, kind: 'track', recordingId: t.recordingId }, title: t.title })} />
                            <Button small icon={<Download size={15} />} aria-label={`${verb} ${t.title}`} title={`${verb} just this song`} onClick={() => req.mutate({ ...what, kind: 'track', recordingId: t.recordingId })} />
                          </>}
                    </span>
                  </li>
                ))}
              </ol>
            </div>
          ))}
        </Panel>
        <Panel title="Details" className="facts">
          <dl>
            {a.genres.length > 0 && <><dt>Genres</dt><dd>{a.genres.join(', ')}</dd></>}
            {a.libraryId && <><dt>Library</dt><dd><Link to={`/library/${a.libraryId}`}>See the files</Link></dd></>}
            <dt>More info</dt><dd><a href={`https://musicbrainz.org/release-group/${a.id}`} target="_blank" rel="noreferrer">MusicBrainz page</a></dd>
          </dl>
          {a.editions.length > 1 && (
            <div className="field"><label htmlFor="edition">Edition</label>
              <select id="edition" className="input" value={a.releaseId} onChange={(e) => setParams({ release: e.target.value }, { replace: true })}>{a.editions.map((e) => <option key={e.id} value={e.id}>{editionName(e)}</option>)}</select>
              <p className="hint">Downloads are matched against this track list. Pick a deluxe edition here to get its bonus tracks.</p>
            </div>
          )}
        </Panel>
      </div>
      {picking && <SourcePicker {...picking} onClose={() => setPicking(null)} />}
      {deleting === 'album' && <DeleteAlbum id={a.libraryId!} title={a.title} count={have} onClose={() => setDeleting(null)} />}
      {deleting && deleting !== 'album' && <DeleteTrack id={deleting.file!.id} title={deleting.title} onClose={() => setDeleting(null)} />}
    </>
  );
}
