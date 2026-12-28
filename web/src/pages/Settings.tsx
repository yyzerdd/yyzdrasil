import { useQuery } from '@tanstack/react-query';
import { ArrowDown, ArrowUp } from 'lucide-react';
import { useState } from 'react';
import { NavLink, Navigate, useParams } from 'react-router-dom';
import { api, type Settings } from '../api';
import { Button, Fixed, Problem, Secret, Spinner, Text, Toggle, useAction } from '../ui';

const TABS = [['soulseek', 'Soulseek'], ['library', 'Library'], ['quality', 'Quality'], ['sign-in', 'Sign-in']];

export function SettingsPage() {
  const { tab } = useParams();
  const q = useQuery({ queryKey: ['settings'], queryFn: () => api<Settings>('settings') });
  if (!TABS.some(([t]) => t === tab)) return <Navigate to="/settings/soulseek" replace />;
  return (
    <section className="panel">
      <header className="panel-head"><h1>Settings</h1></header>
      <nav className="tabs" aria-label="Settings">{TABS.map(([v, l]) => <NavLink key={v} to={`/settings/${v}`} replace>{l}</NavLink>)}</nav>
      {q.error ? <Problem error={q.error} retry={() => q.refetch()} /> : !q.data ? <Spinner />
        : <div className="narrow">{tab === 'soulseek' ? <SlskdForm s={q.data} submit="Save" full /> : tab === 'library' ? <LibraryForm s={q.data} submit="Save" /> : tab === 'quality' ? <QualityForm s={q.data} /> : <SignInForm s={q.data} />}</div>}
    </section>
  );
}

const useSave = (after?: () => void) => useAction((b: object) => api<Settings>('settings', 'PUT', b), after ? () => after() : 'Settings saved');

function Result({ m }: { m: { error: Error | null; data?: string } }) {
  return m.error ? <p className="note bad">{m.error.message}</p> : m.data ? <p className="note good">{m.data}</p> : null;
}
function useTest(fn: () => Promise<string>) {
  const [r, set] = useState<{ error: Error | null; data?: string; busy: boolean }>({ error: null, busy: false });
  return { ...r, go: async () => { set({ error: null, busy: true }); try { set({ error: null, data: await fn(), busy: false }); return true; } catch (e) { set({ error: e as Error, busy: false }); return false; } } };
}

export function SlskdForm({ s, submit, onSaved, full }: { s: Settings; submit: string; onSaved?: () => void; full?: boolean }) {
  const [f, set] = useState({ ...s.slskd, apiKey: s.slskd.hasApiKey ? null : ('' as string | null) });
  const up = (p: Partial<typeof f>) => set({ ...f, ...p });
  const save = useSave();
  const test = useTest(async () => {
    const r = await api<{ version: string; loggedIn: boolean }>('settings/test/slskd', 'POST', { url: f.url, apiKey: f.apiKey ?? '' });
    if (!r.loggedIn) throw new Error(`Connected to slskd ${r.version}, but it isn't signed in to Soulseek. Open slskd and check its Soulseek username and password.`);
    return `Connected to slskd ${r.version}, and it is signed in to Soulseek.`;
  });
  const { fixed } = s;
  return (
    <form onSubmit={(e) => {
      e.preventDefault();
      save.mutate({ slskd: { ...f, apiKey: f.apiKey ?? '' } }, { onSuccess: async () => {
        up({ apiKey: null });
        // During setup, only move on once Soulseek really works.
        if (onSaved && (await test.go())) onSaved();
      } });
    }}>
      {fixed['slskd.url'] ? <Fixed label="slskd address" value={f.url} by={fixed['slskd.url']} />
        : <Text label="slskd address" value={f.url} onChange={(url) => up({ url })} placeholder="http://localhost:5030" required />}
      {fixed['slskd.apiKey'] ? <Fixed label="slskd API key" value="••••••••••••" by={fixed['slskd.apiKey']} />
        : <Secret label="slskd API key" saved={s.slskd.hasApiKey} value={f.apiKey} onChange={(apiKey) => up({ apiKey })} required hint="You make this up yourself, in slskd.yml under web, authentication, api_keys. Give it the readwrite role." />}
      <div className="actions"><Button busy={test.busy} onClick={() => test.go()}>Test connection</Button></div>
      <Result m={test} />
      {fixed['slskd.downloadsPath'] ? <Fixed label="Downloads folder" value={f.downloadsPath} by={fixed['slskd.downloadsPath']} />
        : <Text label="Downloads folder" value={f.downloadsPath} onChange={(downloadsPath) => up({ downloadsPath })} placeholder="/downloads" required hint="The folder slskd saves finished downloads to, as seen from the machine yyzdrasil runs on." />}
      {full && <>
        <Text label="Stop searching after this many quiet seconds" type="number" min={5} max={30} value={String(f.quietSeconds)} onChange={(v) => up({ quietSeconds: Number(v) })} hint="A search ends once no new results have come in for this long. Higher finds a little more." />
        <Text label="Give up on a slow source after (minutes)" type="number" min={1} max={1440} value={String(f.stallMinutes)} onChange={(v) => up({ stallMinutes: Number(v) })} hint="Automatic downloads move on to the next best source when nothing arrives for this long." />
      </>}
      <div className="actions"><Button type="submit" look="primary" busy={save.isPending}>{submit}</Button></div>
    </form>
  );
}

const KEY_USE = 'It lets yyzdrasil import your users and tell Jellyfin when new music arrives.';

/** Asks only for what is missing to use Jellyfin's API: normally just the key. */
export function JellyfinConnect({ s, onDone, signIn }: { s: Settings; onDone?: () => void; signIn?: boolean }) {
  const [how, setHow] = useState<'make' | 'paste'>('make');
  const [f, set] = useState({ url: s.jellyfin.url, username: '', password: '', apiKey: '' });
  const [allow, setAllow] = useState(true);
  const up = (p: Partial<typeof f>) => set({ ...f, ...p });
  const save = useAction(async () => {
    if (how === 'make') await api('settings/jellyfin-key', 'POST', { url: f.url, username: f.username, password: f.password });
    else await api('settings', 'PUT', { jellyfin: { url: f.url, apiKey: f.apiKey } });
    if (signIn && allow && !s.auth.jellyfin) await api('settings', 'PUT', { auth: { jellyfin: true } });
  }, () => onDone?.());
  const base = f.url.trim().replace(/\/+$/, '');
  return (
    <form onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
      {s.jellyfin.url ? <p>Your server is <strong className="path">{s.jellyfin.url}</strong>. The only thing missing is an API key. {KEY_USE}</p> : <p>An API key lets yyzdrasil import your users and tell Jellyfin when new music arrives.</p>}
      {!s.jellyfin.url && <Text label="Jellyfin address" value={f.url} onChange={(url) => up({ url })} placeholder="http://192.168.1.10:8096" inputMode="url" required />}
      <div className="field"><div className="seg" role="group" aria-label="How to add the API key">
        <button type="button" aria-pressed={how === 'make'} onClick={() => setHow('make')}>Create a key for me</button>
        <button type="button" aria-pressed={how === 'paste'} onClick={() => setHow('paste')}>Paste a key</button>
      </div></div>
      {how === 'make' ? <>
        <Text label="Jellyfin admin username" value={f.username} onChange={(username) => up({ username })} autoCapitalize="none" autoComplete="off" required />
        <Text label="Jellyfin admin password" type="password" value={f.password} onChange={(password) => up({ password })} autoComplete="off" hint="Used once to create a key named yyzdrasil in Jellyfin. It is not stored." />
      </> : (
        <Text label="Jellyfin API key" value={f.apiKey} onChange={(apiKey) => up({ apiKey })} type="password" autoComplete="off" required
          hint={<>In Jellyfin, open {/^https?:\/\/./.test(base) ? <a href={`${base}/web/#/dashboard/keys`} target="_blank" rel="noreferrer">Dashboard, API Keys</a> : 'Dashboard, API Keys'} and press the plus button.</>} />
      )}
      {signIn && !s.auth.jellyfin && <Toggle label="Let people sign in with Jellyfin" hint="Everyone on your Jellyfin server can then use that login here." on={allow} onChange={setAllow} />}
      <div className="actions"><Button type="submit" look="primary" busy={save.isPending}>{how === 'make' ? 'Create key' : 'Save key'}</Button></div>
    </form>
  );
}

export function LibraryForm({ s, submit, onSaved, simple }: { s: Settings; submit: string; onSaved?: () => void; simple?: boolean }) {
  const [f, set] = useState(s.library);
  const up = (p: Partial<typeof f>) => set({ ...f, ...p });
  const save = useSave(onSaved);
  const fill = (t: string) => t.replace('{artist}', 'Boards of Canada').replace('{album}', 'Geogaddi').replace('{year}', '2002').replace('{disc}', '').replace('{track}', '03').replace('{title}', 'Beware the Friendly Stranger').replace('{trackartist}', 'Boards of Canada');
  return (
    <form onSubmit={(e) => { e.preventDefault(); save.mutate({ library: f }); }}>
      {s.fixed['library.musicPath'] ? <Fixed label="Music folder" value={f.musicPath} by={s.fixed['library.musicPath']} />
        : <Text label="Music folder" value={f.musicPath} onChange={(musicPath) => up({ musicPath })} placeholder="/music" required hint="Full path, as seen from the machine yyzdrasil runs on. Music already in it is added to the library." />}
      {!simple && <>
        <Text label="Album folder" value={f.albumFolder} onChange={(albumFolder) => up({ albumFolder })} required hint="Placeholders: {artist} {album} {year}" />
        <Text label="File name" value={f.fileName} onChange={(fileName) => up({ fileName })} required hint="Placeholders: {disc} {track} {title} {artist} {trackartist} {album} {year}. {disc} only appears on albums with several discs." />
        <p className="note path">{fill(`${f.albumFolder}/${f.fileName}`)}.flac</p>
        <Toggle label="Write tags and cover art" hint="Fills in title, artist, album, track number, cover and MusicBrainz IDs, so Jellyfin files everything correctly." on={f.writeTags} onChange={(writeTags) => up({ writeTags })} />
        <Text label="Recycle folder" value={f.recyclePath} onChange={(recyclePath) => up({ recyclePath })} placeholder="Off, deleted music is gone for good" hint="Deleted songs and albums are moved here instead. It has to be outside the music folder." />
        <Text label="Scan for changes every (hours)" type="number" min={0} max={720} value={String(f.scanHours)} onChange={(v) => up({ scanHours: Number(v) })} hint="0 turns it off. yyzdrasil also scans when it starts." />
      </>}
      <div className="actions"><Button type="submit" look="primary" busy={save.isPending}>{submit}</Button></div>
    </form>
  );
}

function QualityForm({ s }: { s: Settings }) {
  const [list, set] = useState(s.quality);
  const save = useSave();
  const move = (i: number, d: number) => { const n = [...list]; [n[i], n[i + d]] = [n[i + d], n[i]]; set(n); };
  return (
    <form onSubmit={(e) => { e.preventDefault(); save.mutate({ quality: list }); }}>
      <p>Automatic downloads take the highest one on this list that someone is sharing. Anything turned off is only used when you choose the source yourself.</p>
      <ol className="quality-list">
        {list.map((q, i) => (
          <li key={q.id} className={q.enabled ? '' : 'off'}>
            <Toggle label={s.qualityNames[q.id]} on={q.enabled} onChange={(enabled) => set(list.map((x) => (x.id === q.id ? { ...x, enabled } : x)))} />
            <span className="row-actions">
              <Button small icon={<ArrowUp size={15} />} aria-label={`Move ${s.qualityNames[q.id]} up`} disabled={i === 0} onClick={() => move(i, -1)} />
              <Button small icon={<ArrowDown size={15} />} aria-label={`Move ${s.qualityNames[q.id]} down`} disabled={i === list.length - 1} onClick={() => move(i, 1)} />
            </span>
          </li>
        ))}
      </ol>
      <div className="actions"><Button type="submit" look="primary" busy={save.isPending}>Save</Button></div>
    </form>
  );
}

function SignInForm({ s }: { s: Settings }) {
  const [a, setA] = useState(s.auth);
  const [j, setJ] = useState({ ...s.jellyfin, apiKey: s.jellyfin.hasApiKey ? null : ('' as string | null) });
  const save = useSave();
  const test = useTest(async () => { const r = await api<{ name: string; version: string; key: boolean }>('settings/test/jellyfin', 'POST', { url: j.url, apiKey: j.apiKey ?? '' }); return `Found ${r.name}, running Jellyfin ${r.version}.${r.key ? ' The API key works.' : ' There is no API key yet.'}`; });
  return (
    <form onSubmit={(e) => { e.preventDefault(); save.mutate({ auth: a, jellyfin: { ...j, apiKey: j.apiKey ?? '' } }, { onSuccess: () => { if (j.apiKey) setJ({ ...j, apiKey: null }); } }); }}>
      <Toggle label="yyzdrasil accounts" hint="Usernames and passwords you create on the Users page." on={a.local} onChange={(local) => setA({ ...a, local })} />
      <Toggle label="Jellyfin sign-in" hint="People use the same login as on your Jellyfin server." on={a.jellyfin} onChange={(jellyfin) => setA({ ...a, jellyfin })} />
      <Toggle label="Let anyone on the Jellyfin server in" hint="When off, only people you import on the Users page can sign in." on={a.jellyfinNewUsers} disabled={!a.jellyfin} onChange={(jellyfinNewUsers) => setA({ ...a, jellyfinNewUsers })} />
      <Toggle label="New Jellyfin users can download without approval" hint="When off, their requests wait for an admin. You can change it per person." on={a.newUserAutoApprove} disabled={!a.jellyfin} onChange={(newUserAutoApprove) => setA({ ...a, newUserAutoApprove })} />
      <h3>Jellyfin server</h3>
      {s.fixed['jellyfin.url'] ? <Fixed label="Jellyfin address" value={j.url} by={s.fixed['jellyfin.url']} />
        : <Text label="Jellyfin address" value={j.url} onChange={(url) => setJ({ ...j, url })} placeholder="http://192.168.1.10:8096" required={a.jellyfin} />}
      {s.fixed['jellyfin.apiKey'] ? <Fixed label="Jellyfin API key" value="••••••••••••" by={s.fixed['jellyfin.apiKey']} />
        : <Secret label="Jellyfin API key (optional)" saved={s.jellyfin.hasApiKey} value={j.apiKey} onChange={(apiKey) => setJ({ ...j, apiKey })} hint={`${KEY_USE} Make one in Jellyfin under Dashboard, API Keys.`} />}
      <div className="actions"><Button busy={test.busy} disabled={!j.url} onClick={() => test.go()}>Test connection</Button></div>
      <Result m={test} />
      <Toggle label="Scan the Jellyfin library after changes" on={j.refreshLibrary} onChange={(refreshLibrary) => setJ({ ...j, refreshLibrary })} />
      <div className="actions"><Button type="submit" look="primary" busy={save.isPending}>Save</Button></div>
    </form>
  );
}
