import { useQuery } from '@tanstack/react-query';
import { Download, Pencil, Plus } from 'lucide-react';
import { useState } from 'react';
import { ago, api, plural, type Settings, type User } from '../api';
import { Button, Confirm, Modal, Problem, Spinner, Text, Toggle, useAction, useMe, useToast } from '../ui';
import { JellyfinConnect } from './Settings';

export function UsersPage() {
  const me = useMe();
  const q = useQuery({ queryKey: ['users'], queryFn: () => api<User[]>('users') });
  const [edit, setEdit] = useState<User | 'new' | 'import' | null>(null);
  return (
    <section className="panel">
      <header className="panel-head"><h1>Users</h1><div className="tools"><Button icon={<Download size={16} />} onClick={() => setEdit('import')}>Import from Jellyfin</Button><Button look="primary" icon={<Plus size={16} />} onClick={() => setEdit('new')}>Add user</Button></div></header>
      {q.error ? <Problem error={q.error} retry={() => q.refetch()} /> : !q.data ? <Spinner /> : (
        <div className="rows">
          {q.data.map((u) => (
            <div className={`row user ${u.enabled ? '' : 'off'}`} key={u.id}>
              <span className="medal" aria-hidden="true">{u.username.slice(0, 1).toUpperCase()}</span>
              <div className="row-main"><strong>{u.username}{u.id === me.id ? ' (you)' : ''}</strong><span className="dim">{[u.hasJellyfin && 'Jellyfin', u.hasPassword && 'Password'].filter(Boolean).join(' and ')} sign-in, {plural(u.requests ?? 0, 'request')}, {u.lastLogin ? `last here ${ago(u.lastLogin)}` : 'never signed in'}</span></div>
              <span className="chips">
                {!u.enabled && <span className="chip bad">Turned off</span>}
                {u.role === 'admin' ? <span className="chip work">Admin</span> : <><span className={`chip ${u.autoApprove ? 'good' : 'wait'}`}>{u.autoApprove ? 'Downloads freely' : 'Needs approval'}</span>{u.canDelete && <span className="chip part">Can delete</span>}</>}
              </span>
              <div className="row-actions"><Button small icon={<Pencil size={15} />} onClick={() => setEdit(u)}>Edit</Button></div>
            </div>
          ))}
        </div>
      )}
      {edit === 'import' ? <Import onClose={() => setEdit(null)} /> : edit && <Editor user={edit === 'new' ? null : edit} self={edit !== 'new' && edit.id === me.id} onClose={() => setEdit(null)} />}
    </section>
  );
}

function Editor({ user, self, onClose }: { user: User | null; self: boolean; onClose: () => void }) {
  const [f, set] = useState({ username: '', password: '', role: user?.role ?? 'user', autoApprove: user?.autoApprove ?? true, canDelete: user?.canDelete ?? false, enabled: user?.enabled ?? true });
  const up = (p: Partial<typeof f>) => set({ ...f, ...p });
  const [removing, setRemoving] = useState(false);
  const save = useAction(() => (user ? api(`users/${user.id}`, 'PATCH', f) : api('users', 'POST', f)), user ? 'User saved' : 'User added');
  const del = useAction(() => api(`users/${user!.id}`, 'DELETE'), 'User removed');
  if (removing) return <Confirm title={`Remove ${user!.username}?`} action="Remove user" busy={del.isPending} onClose={() => setRemoving(false)} onYes={() => del.mutate(undefined, { onSuccess: onClose })}><p>They are signed out right away. Music they downloaded stays in the library.{user!.hasJellyfin ? ' They could still come back with their Jellyfin login. To keep them out, turn the account off instead.' : ''}</p></Confirm>;
  return (
    <Modal title={user ? `Edit ${user.username}` : 'Add user'} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); save.mutate(undefined, { onSuccess: onClose }); }}>
        {!user && <Text label="Username" value={f.username} onChange={(username) => up({ username })} autoCapitalize="none" autoComplete="off" required />}
        <Text label={user ? (user.hasPassword ? 'New password' : 'Add a password') : 'Password'} value={f.password} onChange={(password) => up({ password })} type="password" autoComplete="new-password" required={!user} minLength={8} placeholder={user ? 'Leave empty to keep things as they are' : ''} hint="At least 8 characters." />
        <Toggle label="Admin" hint="Can change settings, manage users and approve requests." on={f.role === 'admin'} disabled={self} onChange={(v) => up({ role: v ? 'admin' : 'user' })} />
        <Toggle label="Download without approval" on={f.role === 'admin' || f.autoApprove} disabled={f.role === 'admin'} onChange={(autoApprove) => up({ autoApprove })} />
        <Toggle label="Delete music" hint="Can delete songs and albums from the library." on={f.role === 'admin' || f.canDelete} disabled={f.role === 'admin'} onChange={(canDelete) => up({ canDelete })} />
        {user && <Toggle label="Account is on" on={f.enabled} disabled={self} onChange={(enabled) => up({ enabled })} />}
        <div className="actions"><Button type="submit" look="primary" busy={save.isPending}>{user ? 'Save' : 'Add user'}</Button>{user && !self && <Button look="danger" onClick={() => setRemoving(true)}>Remove user</Button>}</div>
      </form>
    </Modal>
  );
}

function Import({ onClose }: { onClose: () => void }) {
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api<Settings>('settings') });
  if (settings.data?.jellyfin.hasApiKey) return <ImportList onClose={onClose} />;
  return <Modal title={settings.data?.jellyfin.url ? 'Add a Jellyfin API key' : 'Import from Jellyfin'} onClose={onClose}>{settings.error ? <Problem error={settings.error} retry={() => settings.refetch()} /> : settings.data ? <JellyfinConnect s={settings.data} /> : <Spinner />}</Modal>;
}

function ImportList({ onClose }: { onClose: () => void }) {
  const toast = useToast();
  const q = useQuery({ queryKey: ['jellyfin-users'], queryFn: () => api<{ id: string; name: string; added: boolean }[]>('users/jellyfin') });
  const [picked, setPicked] = useState<string[]>([]);
  const go = useAction(() => api<{ added: number; skipped: string[] }>('users/jellyfin', 'POST', { ids: picked }), (r) => {
    if (r.added) toast(`Added ${plural(r.added, 'user')}`);
    if (r.skipped.length) toast(`Skipped ${r.skipped.join(', ')}: that name is already taken here.`, true);
    onClose();
  });
  const fresh = q.data?.filter((u) => !u.added) ?? [];
  return (
    <Modal title="Import from Jellyfin" onClose={onClose} footer={fresh.length > 0 && <Button look="primary" busy={go.isPending} disabled={!picked.length} onClick={() => go.mutate()}>Import {picked.length || ''}</Button>}>
      {q.error ? <Problem error={q.error} retry={() => q.refetch()} /> : !q.data ? <Spinner /> : !fresh.length ? <p>Everyone on your Jellyfin server is already here.</p>
        : fresh.map((u) => <Toggle key={u.id} label={u.name} on={picked.includes(u.id)} onChange={(v) => setPicked(v ? [...picked, u.id] : picked.filter((x) => x !== u.id))} />)}
    </Modal>
  );
}
