import { useContext, useState } from 'react';
import { api } from '../api';
import { Button, Panel, Session, Text, useAction, useMe } from '../ui';

export function AccountPage() {
  const me = useMe();
  const { status } = useContext(Session);
  const [cur, setCur] = useState('');
  const [next, setNext] = useState('');
  const [jf, setJf] = useState({ username: '', password: '' });
  const pass = useAction(() => api('me/password', 'PATCH', { current: cur, next }).then((r) => { setCur(''); setNext(''); return r; }), 'Password saved. Other devices were signed out.');
  const link = useAction(() => api('me/jellyfin', 'POST', jf), 'Jellyfin account linked');
  return (
    <>
      <Panel title={<>{me.username}</>}>
        <p>{me.role === 'admin' ? 'You are an admin.' : [me.autoApprove ? 'Your downloads start right away.' : 'Your requests wait for an admin to approve them.', me.canDelete ? 'You can delete music.' : ''].join(' ')}</p>
      </Panel>
      {status.login.local && (
        <Panel title={me.hasPassword ? 'Change password' : 'Add a password'}>
          <form className="narrow" onSubmit={(e) => { e.preventDefault(); pass.mutate(); }}>
            <input type="text" autoComplete="username" value={me.username} readOnly hidden />
            {me.hasPassword && <Text label="Current password" type="password" autoComplete="current-password" value={cur} onChange={setCur} required />}
            <Text label="New password" type="password" autoComplete="new-password" value={next} onChange={setNext} minLength={8} required hint="At least 8 characters." />
            <div className="actions"><Button type="submit" look="primary" busy={pass.isPending}>Save password</Button></div>
          </form>
        </Panel>
      )}
      {status.login.jellyfin && !me.hasJellyfin && (
        <Panel title="Link your Jellyfin account">
          <form className="narrow" onSubmit={(e) => { e.preventDefault(); link.mutate(); }}>
            <p className="dim">After this you can sign in here with your Jellyfin login.</p>
            <Text label="Jellyfin username" value={jf.username} onChange={(username) => setJf({ ...jf, username })} autoCapitalize="none" autoComplete="off" required />
            <Text label="Jellyfin password" type="password" value={jf.password} onChange={(password) => setJf({ ...jf, password })} autoComplete="off" />
            <div className="actions"><Button type="submit" look="primary" busy={link.isPending}>Link account</Button></div>
          </form>
        </Panel>
      )}
    </>
  );
}
