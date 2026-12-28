import { installId, settings, trimUrl } from './settings.ts';
import { log, errText, sha, UserError, VERSION } from './util.ts';

// Jellyfin 12 turned off the old X-Emby-* headers, so only the standard
// Authorization header is used. It works on 10.x as well.
function header(tokenValue?: string, device = '') {
  const id = sha(installId() + device).slice(0, 32);
  const base = `MediaBrowser Client="yyzdrasil", Device="yyzdrasil", DeviceId="${id}", Version="${VERSION}"`;
  return tokenValue ? `${base}, Token="${tokenValue}"` : base;
}

async function call(url: string, init: RequestInit & { token?: string; device?: string } = {}) {
  let res: Response;
  try {
    res = await fetch(url, {
      ...init,
      headers: { Authorization: header(init.token, init.device), Accept: 'application/json', 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(15000),
    });
  } catch (e) {
    throw new UserError(`Can't reach Jellyfin (${errText((e as Error).cause ?? e)}). Check the server address.`, 502);
  }
  return res;
}

export async function jellyfinInfo(url: string) {
  const res = await call(`${trimUrl(url)}/System/Info/Public`);
  const info = res.ok ? ((await res.json().catch(() => null)) as { ServerName?: string; Version?: string } | null) : null;
  if (!info?.Version) throw new UserError('That address answered, but it is not a Jellyfin server.', 502);
  return { name: info.ServerName ?? 'Jellyfin', version: info.Version };
}

const KEY_NAME = 'yyzdrasil';

/** Makes an API key the way the Jellyfin dashboard does, or reuses the one made earlier. */
async function makeKey(base: string, adminToken: string, device: string): Promise<string> {
  const list = async () => {
    const res = await call(`${base}/Auth/Keys`, { token: adminToken, device });
    if (!res.ok) throw new UserError(`Jellyfin refused to list its API keys (error ${res.status}).`, 502);
    const { Items = [] } = (await res.json()) as { Items?: { AccessToken: string; AppName: string }[] };
    return Items.filter((k) => k.AppName === KEY_NAME && k.AccessToken).at(-1)?.AccessToken;
  };
  const existing = await list();
  if (existing) return existing;
  const made = await call(`${base}/Auth/Keys?app=${KEY_NAME}`, { method: 'POST', token: adminToken, device });
  const key = made.ok ? await list() : undefined;
  if (!key) throw new UserError('Jellyfin would not create an API key. You can make one yourself and paste it instead.', 502);
  return key;
}

/** Throws unless the key works. */
export async function checkKey(url: string, apiKey: string) {
  const res = await call(`${trimUrl(url)}/Users`, { token: apiKey });
  if (res.status === 401 || res.status === 403) throw new UserError('Jellyfin did not accept that API key.');
  if (!res.ok) throw new UserError(`Jellyfin answered with error ${res.status}.`, 502);
  return res;
}

/** With `wantKey`, an administrator's sign-in is also used to set up an API key. */
export async function jellyfinLogin(username: string, password: string, url = settings().jellyfin.url, wantKey = false) {
  if (!url) throw new UserError('No Jellyfin server is set up yet.');
  const base = trimUrl(url);
  const res = await call(`${base}/Users/AuthenticateByName`, {
    method: 'POST',
    body: JSON.stringify({ Username: username, Pw: password }),
    device: username.toLowerCase(),
  });
  if (res.status === 401 || res.status === 400 || res.status === 403) return null;
  if (!res.ok) throw new UserError(`Jellyfin answered with error ${res.status}.`, 502);
  const body = (await res.json()) as {
    AccessToken: string;
    User: { Id: string; Name: string; Policy?: { IsAdministrator?: boolean; IsDisabled?: boolean } };
  };
  const admin = !!body.User.Policy?.IsAdministrator;
  let apiKey: string | undefined;
  let keyError: string | undefined;
  if (wantKey && admin) {
    try {
      apiKey = await makeKey(base, body.AccessToken, username.toLowerCase());
    } catch (e) {
      keyError = errText(e);
    }
  }
  // The Jellyfin session is not needed any more, so it is closed right away.
  call(`${base}/Sessions/Logout`, { method: 'POST', token: body.AccessToken, device: username.toLowerCase() }).catch(() => {});
  if (body.User.Policy?.IsDisabled) return null;
  return { id: body.User.Id.replace(/-/g, '').toLowerCase(), name: body.User.Name, admin, apiKey, keyError };
}

export async function jellyfinUsers() {
  const { url, apiKey } = settings().jellyfin;
  if (!url) throw new UserError('Add your Jellyfin address first.');
  if (!apiKey) throw new UserError('Add a Jellyfin API key first.');
  const res = await checkKey(url, apiKey);
  const list = (await res.json()) as { Id: string; Name: string }[];
  return list.map((u) => ({ id: u.Id.replace(/-/g, '').toLowerCase(), name: u.Name }));
}

let timer: NodeJS.Timeout | undefined;
/** Asks Jellyfin to look for new files, at most once per burst of changes. */
export function refreshJellyfin() {
  const { url, apiKey, refreshLibrary } = settings().jellyfin;
  if (!url || !apiKey || !refreshLibrary) return;
  clearTimeout(timer);
  timer = setTimeout(() => {
    call(`${trimUrl(url)}/Library/Refresh`, { method: 'POST', token: apiKey })
      .then((r) => log(r.ok ? 'Asked Jellyfin to scan its library' : `Jellyfin library scan request failed: ${r.status}`))
      .catch((e) => log('Jellyfin library scan request failed:', errText(e)));
  }, 8000);
}
