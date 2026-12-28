import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDownToLine, Compass, LibraryBig, LogOut, Search as SearchIcon, Settings2, UserRound, Users as UsersIcon, X } from 'lucide-react';
import { Component, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, Navigate, NavLink, Route, Routes, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { api, type AppStatus, type Job } from './api';
import { AccountPage } from './pages/Account';
import { ActivityPage } from './pages/Activity';
import { AlbumPage } from './pages/Album';
import { ArtistPage } from './pages/Artist';
import { DiscoverPage } from './pages/Discover';
import { LibraryAlbumPage, LibraryPage } from './pages/Library';
import { SearchPage } from './pages/Search';
import { SettingsPage } from './pages/Settings';
import { Login, Setup } from './pages/Welcome';
import { UsersPage } from './pages/Users';
import { Empty, Problem, Session, Spinner, useAction } from './ui';

export function App() {
  const qc = useQueryClient();
  const status = useQuery({ queryKey: ['status'], queryFn: () => api<AppStatus>('status'), staleTime: 60000 });
  useEffect(() => {
    const out = () => void qc.invalidateQueries({ queryKey: ['status'] });
    window.addEventListener('signed-out', out);
    return () => window.removeEventListener('signed-out', out);
  }, [qc]);

  if (status.isPending) return <div className="center"><Spinner /></div>;
  if (!status.data) return <div className="center"><div className="panel"><Problem error={status.error!} retry={() => status.refetch()} /></div></div>;
  const s = status.data;
  const refresh = () => qc.invalidateQueries();
  return (
    <Session.Provider value={{ status: s, refresh }}>
      {s.needsAccount || (s.user?.role === 'admin' && !s.setupDone) ? <Setup /> : !s.user ? <Login /> : <Shell />}
    </Session.Provider>
  );
}

/** Keeps one broken page from blanking the whole app. */
class Guard extends Component<{ children: ReactNode }, { error?: Error }> {
  state: { error?: Error } = {};
  static getDerivedStateFromError(error: Error) { return { error }; }
  render() { return this.state.error ? <div className="panel"><Problem error={this.state.error} retry={() => this.setState({ error: undefined })} /></div> : this.props.children; }
}

function Shell() {
  const { pathname } = useLocation();
  useEffect(() => { window.scrollTo(0, 0); }, [pathname]);
  return (
    <Session.Consumer>
      {({ status }) => {
        const admin = status.user!.role === 'admin';
        return (
          <div className="shell">
            <TopBar />
            <Nav admin={admin} version={status.version} />
            <main className="content">
              <Guard key={pathname}><Routes>
                <Route path="/" element={<DiscoverPage />} />
                <Route path="/search" element={<SearchPage />} />
                <Route path="/album/:id" element={<AlbumPage />} />
                <Route path="/artist/:id" element={<ArtistPage />} />
                <Route path="/library" element={<LibraryPage />} />
                <Route path="/library/:id" element={<LibraryAlbumPage />} />
                <Route path="/activity" element={<ActivityPage />} />
                <Route path="/account" element={<AccountPage />} />
                {admin && <Route path="/users" element={<UsersPage />} />}
                {admin && <Route path="/settings" element={<Navigate to="/settings/soulseek" replace />} />}
                {admin && <Route path="/settings/:tab" element={<SettingsPage />} />}
                <Route path="*" element={<div className="panel"><Empty title="Nothing lives at this address"><Link to="/">Back to Discover</Link></Empty></div>} />
              </Routes></Guard>
            </main>
          </div>
        );
      }}
    </Session.Consumer>
  );
}

/** The metallic bar. Its glint sweeps across when the pointer enters, as on i4x.me. */
export function Bar({ children, className = '' }: { children: ReactNode; className?: string }) {
  const [sweep, setSweep] = useState(0);
  return (
    <header className={`bar ${className}`} onMouseEnter={() => setSweep((n) => n + 1)}>
      {children}
      <span className="shine" aria-hidden="true">{sweep > 0 && <i key={sweep} />}</span>
    </header>
  );
}

function TopBar() {
  const [params] = useSearchParams();
  const { pathname } = useLocation();
  const go = useNavigate();
  const onSearch = pathname === '/search';
  const [text, setText] = useState(onSearch ? params.get('q') ?? '' : '');
  const input = useRef<HTMLInputElement>(null);
  const timer = useRef<number>(undefined);
  useEffect(() => { if (onSearch) setText((t) => (t.trim() === (params.get('q') ?? '') ? t : params.get('q') ?? '')); else setText(''); }, [onSearch, params]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === '/' && !(e.target as HTMLElement).closest('input,textarea,select,dialog')) { e.preventDefault(); input.current?.focus(); }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);
  const submit = (value: string) => {
    window.clearTimeout(timer.current);
    const q = value.trim();
    if (!q) return;
    const type = onSearch ? params.get('type') : null;
    go(`/search?${new URLSearchParams({ q, ...(type ? { type } : {}) })}`, { replace: onSearch });
  };
  const change = (value: string) => {
    setText(value);
    window.clearTimeout(timer.current);
    if (value.trim().length > 2) timer.current = window.setTimeout(() => submit(value), 650);
  };
  return (
    <Bar className="topbar">
      <Link to="/" className="brand" aria-label="yyzdrasil, home"><img src="/logo.svg" alt="" /><span>yyzdrasil</span></Link>
      <form className="searchbox" role="search" onSubmit={(e) => { e.preventDefault(); submit(text); input.current?.blur(); }}>
        <SearchIcon size={18} aria-hidden="true" />
        <input ref={input} value={text} onChange={(e) => change(e.target.value)} placeholder="Search albums, artists and songs" aria-label="Search albums, artists and songs" autoComplete="off" enterKeyHint="search" />
        {text && <button type="button" aria-label="Clear search" onClick={() => { setText(''); input.current?.focus(); }}><X size={16} /></button>}
      </form>
      <UserMenu />
    </Bar>
  );
}

function UserMenu() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const out = useAction(() => api('auth/logout', 'POST'));
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => { if (e instanceof KeyboardEvent ? e.key === 'Escape' : !ref.current?.contains(e.target as Node)) setOpen(false); };
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', close);
    return () => { window.removeEventListener('mousedown', close); window.removeEventListener('keydown', close); };
  }, [open]);
  return (
    <Session.Consumer>
      {({ status }) => (
        <div className="usermenu" ref={ref}>
          <button type="button" className="avatar" aria-expanded={open} aria-label={`Account menu for ${status.user!.username}`} onClick={() => setOpen(!open)}>{status.user!.username.slice(0, 1).toUpperCase()}</button>
          {open && (
            <div className="menu">
              <p>{status.user!.username}</p>
              <Link to="/account" onClick={() => setOpen(false)}><UserRound size={16} />Account</Link>
              <button type="button" onClick={() => out.mutate()}><LogOut size={16} />Sign out</button>
            </div>
          )}
        </div>
      )}
    </Session.Consumer>
  );
}

export const useJobs = () => useQuery({
  queryKey: ['jobs'], queryFn: () => api<Job[]>('requests'), staleTime: 0,
  refetchInterval: (q) => (q.state.data?.some((j) => ['searching', 'downloading', 'importing'].includes(j.status)) ? 1500 : 10000),
});

function Nav({ admin, version }: { admin: boolean; version: string }) {
  const jobs = useJobs().data ?? [];
  const qc = useQueryClient();
  // When something finishes, badges and library lists elsewhere need to catch up.
  const active = jobs.filter((j) => ['searching', 'downloading', 'importing'].includes(j.status)).length;
  const waiting = admin ? jobs.filter((j) => j.status === 'pending').length : 0;
  const key = jobs.map((j) => j.id + j.status).join();
  const last = useRef(key);
  useEffect(() => {
    if (last.current !== key) { last.current = key; void qc.invalidateQueries({ predicate: (q) => !['jobs', 'status', 'source'].includes(q.queryKey[0] as string) }); }
  }, [key, qc]);
  const n = active + waiting;
  return (
    <nav className="nav" aria-label="Main">
      <NavLink to="/" end><Compass size={20} /><span>Discover</span></NavLink>
      <NavLink to="/library"><LibraryBig size={20} /><span>Library</span></NavLink>
      <NavLink to="/activity"><ArrowDownToLine size={20} /><span>Activity</span>{n > 0 && <b aria-label={`${n} in progress or waiting`}>{n}</b>}</NavLink>
      {admin && <NavLink to="/users"><UsersIcon size={20} /><span>Users</span></NavLink>}
      {admin && <NavLink to="/settings"><Settings2 size={20} /><span>Settings</span></NavLink>}
      <small>v{version}</small>
    </nav>
  );
}
