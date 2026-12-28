import { useQuery } from '@tanstack/react-query';
import { useContext, useState } from 'react';
import { api, type Settings } from '../api';
import { Bar } from '../App';
import { Button, Problem, Session, Spinner, Text, Toggle, useAction } from '../ui';
import { JellyfinConnect, LibraryForm, SlskdForm } from './Settings';

function Frame({ children, wide }: { children: React.ReactNode; wide?: boolean }) {
  return (
    <div className="welcome">
      <div className={`window ${wide ? 'wide' : ''}`}>
        <Bar><span className="brand"><img src="/logo.svg" alt="" /><span>yyzdrasil</span></span></Bar>
        <div className="window-body"><div className="panel">{children}</div></div>
      </div>
    </div>
  );
}

function Pick({ value, onChange }: { value: 'jellyfin' | 'local'; onChange: (v: 'jellyfin' | 'local') => void }) {
  return (
    <div className="seg" role="group" aria-label="How to sign in">
      <button type="button" aria-pressed={value === 'jellyfin'} onClick={() => onChange('jellyfin')}>Jellyfin</button>
      <button type="button" aria-pressed={value === 'local'} onClick={() => onChange('local')}>yyzdrasil account</button>
    </div>
  );
}

export function Login() {
  const { status } = useContext(Session);
  const { local, jellyfin } = status.login;
  const [method, setMethod] = useState<'jellyfin' | 'local'>(jellyfin ? 'jellyfin' : 'local');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const go = useAction(() => api('auth/login', 'POST', { method, username, password }));
  return (
    <Frame>
      <h1>Sign in</h1>
      {local && jellyfin && <Pick value={method} onChange={setMethod} />}
      <form onSubmit={(e) => { e.preventDefault(); go.mutate(); }}>
        <Text label={method === 'jellyfin' ? 'Jellyfin username' : 'Username'} value={username} onChange={setUsername} autoComplete="username" autoCapitalize="none" autoFocus required />
        <Text label={method === 'jellyfin' ? 'Jellyfin password' : 'Password'} value={password} onChange={setPassword} type="password" autoComplete="current-password" required={method === 'local'} />
        <div className="actions"><Button type="submit" look="primary" busy={go.isPending}>Sign in</Button></div>
      </form>
    </Frame>
  );
}

const STEPS = ['Admin account', 'Jellyfin', 'Soulseek', 'Music folder'];

export function Setup() {
  const { status } = useContext(Session);
  const [step, setStep] = useState(1);
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api<Settings>('settings'), enabled: !status.needsAccount });
  // Nothing to ask about Jellyfin when the first sign-in already brought back a key.
  const at = status.needsAccount ? 0 : step === 1 && settings.data?.jellyfin.hasApiKey ? 2 : step;
  const finish = useAction(() => api('settings', 'PUT', { setupDone: true }));
  return (
    <Frame wide>
      <ol className="steps">{STEPS.map((s, i) => <li key={s} className={i === at ? 'now' : i < at ? 'was' : ''} aria-current={i === at ? 'step' : undefined}>{s}</li>)}</ol>
      {at === 0 && <FirstAccount />}
      {at > 0 && settings.error && <Problem error={settings.error} retry={() => settings.refetch()} />}
      {at > 0 && settings.isPending && <Spinner />}
      {at === 1 && settings.data && (
        <>
          <h1>Connect Jellyfin</h1>
          <JellyfinConnect s={settings.data} signIn onDone={() => setStep(2)} />
          <button type="button" className="textbtn" onClick={() => setStep(2)}>Skip, I can do this later in Settings</button>
        </>
      )}
      {at === 2 && settings.data && (
        <>
          <h1>Connect Soulseek</h1>
          <p className="dim">yyzdrasil searches and downloads through slskd, a Soulseek client that runs in the background.{" "}{settings.data.fixed['slskd.apiKey'] ? 'Your Docker setup already filled this in, so just press the button to check it.' : ''}</p>
          <SlskdForm s={settings.data} submit="Save and continue" onSaved={() => setStep(3)} />
          <button type="button" className="textbtn" onClick={() => setStep(3)}>Skip for now</button>
        </>
      )}
      {at === 3 && settings.data && (
        <>
          <h1>Where does your music live?</h1>
          <p className="dim">Finished downloads are tagged, renamed and moved here. Point it at the same folder as your Jellyfin music library.</p>
          <LibraryForm s={settings.data} simple submit="Finish setup" onSaved={() => finish.mutate()} />
          <button type="button" className="textbtn" onClick={() => finish.mutate()}>Skip for now</button>
        </>
      )}
    </Frame>
  );
}

function FirstAccount() {
  const [method, setMethod] = useState<'jellyfin' | 'local'>('jellyfin');
  const [url, setUrl] = useState('');
  const [createKey, setCreateKey] = useState(true);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const go = useAction(() => api('setup/account', 'POST', { method, url, username, password, createKey }));
  return (
    <>
      <h1>Create the admin account</h1>
      <Pick value={method} onChange={setMethod} />
      <p className="dim">{method === 'jellyfin' ? 'Sign in with your Jellyfin administrator account. Everyone on that server can then use their Jellyfin login here too, unless you turn it off.' : 'Make a username and password just for yyzdrasil. Jellyfin sign-in can be added later in Settings.'}</p>
      <form onSubmit={(e) => { e.preventDefault(); go.mutate(); }}>
        {method === 'jellyfin' && <Text label="Jellyfin address" value={url} onChange={setUrl} placeholder="http://192.168.1.10:8096" inputMode="url" required />}
        <Text label={method === 'jellyfin' ? 'Jellyfin username' : 'Username'} value={username} onChange={setUsername} autoComplete="username" autoCapitalize="none" required />
        <Text label={method === 'jellyfin' ? 'Jellyfin password' : 'Password'} hint={method === 'local' ? 'At least 8 characters.' : undefined} value={password} onChange={setPassword} type="password" autoComplete={method === 'local' ? 'new-password' : 'current-password'} />
        {method === 'jellyfin' && <Toggle label="Create a Jellyfin API key too" hint="Adds a key named yyzdrasil on your server. It is used to import users and to tell Jellyfin when new music arrives." on={createKey} onChange={setCreateKey} />}
        <div className="actions"><Button type="submit" look="primary" busy={go.isPending}>Continue</Button></div>
      </form>
    </>
  );
}
