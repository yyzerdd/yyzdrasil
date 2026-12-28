import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Check, CircleDashed, Clock, Download, Music2, TriangleAlert, X } from 'lucide-react';
import { createContext, useContext, useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { api, type AlbumCard, type AppStatus, type Job, type Status, type User } from './api';

// ---------- session ----------
export const Session = createContext<{ status: AppStatus; refresh: () => Promise<unknown> }>(null!);
export const useMe = (): User => useContext(Session).status.user!;

// ---------- toasts ----------
type Toast = { id: number; text: string; bad?: boolean };
const ToastCtx = createContext<(text: string, bad?: boolean) => void>(() => {});
export const useToast = () => useContext(ToastCtx);
export function Toasts({ children }: { children: ReactNode }) {
  const [list, setList] = useState<Toast[]>([]);
  const next = useRef(1);
  const add = useRef((text: string, bad?: boolean) => {
    const id = next.current++;
    setList((l) => [...l.slice(-3), { id, text, bad }]);
    setTimeout(() => setList((l) => l.filter((t) => t.id !== id)), bad ? 8000 : 4000);
  });
  return (
    <ToastCtx.Provider value={add.current}>
      {children}
      <div className="toasts" role="status">
        {list.map((t) => <div key={t.id} className={`toast ${t.bad ? 'bad' : ''}`}>{t.bad ? <TriangleAlert size={18} /> : <Check size={18} />}<span>{t.text}</span></div>)}
      </div>
    </ToastCtx.Provider>
  );
}

/** A server action with error toasts and a refresh of everything it may have changed. */
export function useAction<A = void, R = unknown>(fn: (a: A) => Promise<R>, done?: string | ((r: R, a: A) => void)) {
  const toast = useToast();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: (r, a) => {
      if (typeof done === 'string') toast(done);
      else done?.(r, a);
      void qc.invalidateQueries();
    },
    onError: (e) => toast(e.message, true),
  });
}

// ---------- controls ----------
type BtnProps = ButtonHTMLAttributes<HTMLButtonElement> & { look?: 'plain' | 'primary' | 'danger'; small?: boolean; busy?: boolean; icon?: ReactNode };
export function Button({ look = 'plain', small, busy, icon, children, className = '', disabled, ...rest }: BtnProps) {
  return (
    <button type="button" {...rest} disabled={disabled || busy} className={`btn ${look} ${small ? 'small' : ''} ${children ? '' : 'icon-only'} ${className}`}>
      {busy ? <Spinner /> : icon}{children && <span>{children}</span>}
    </button>
  );
}
export const Spinner = () => <span className="spinner" aria-label="Loading" />;

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: (id: string) => ReactNode }) {
  const id = useId();
  return <div className="field"><label htmlFor={id}>{label}</label>{children(id)}{hint && <p className="hint">{hint}</p>}</div>;
}
export function Text({ label, hint, value, onChange, ...rest }: { label: string; hint?: ReactNode; value: string; onChange: (v: string) => void } & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'onChange' | 'value'>) {
  return <Field label={label} hint={hint}>{(id) => <input id={id} className="input" value={value} onChange={(e) => onChange(e.target.value)} spellCheck={false} {...rest} />}</Field>;
}
/** A setting that comes from docker-compose. It is shown, not edited. */
export function Fixed({ label, value, by }: { label: string; value: string; by: string }) {
  return <div className="field"><span className="label">{label}</span><div className="kept"><span className="path">{value}</span></div><p className="hint">Set by {by} in your Docker setup. Change it there.</p></div>;
}

/** A key that is never shown again once saved. `value` is null while the saved one is kept. */
export function Secret({ label, hint, saved, value, onChange, required }: { label: string; hint?: ReactNode; saved: boolean; value: string | null; onChange: (v: string | null) => void; required?: boolean }) {
  if (saved && value === null) {
    return <div className="field"><span className="label">{label}</span><div className="kept"><span className="kept-ok"><Check size={16} strokeWidth={3} />Saved</span><Button small onClick={() => onChange('')}>Replace</Button></div></div>;
  }
  return (
    <>
      <Text label={label} hint={hint} value={value ?? ''} onChange={onChange} type="password" autoComplete="off" required={required || saved} autoFocus={saved} />
      {saved && <button type="button" className="textbtn" onClick={() => onChange(null)}>Keep the saved key</button>}
    </>
  );
}

export function Toggle({ label, hint, on, onChange, disabled }: { label: string; hint?: string; on: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <label className={`toggle ${disabled ? 'off' : ''}`}>
      <input type="checkbox" role="switch" checked={on} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span className="track" aria-hidden="true"><span className="knob" /></span>
      <span><span className="toggle-label">{label}</span>{hint && <span className="hint">{hint}</span>}</span>
    </label>
  );
}

export function Panel({ title, side, children, className = '' }: { title?: ReactNode; side?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`panel ${className}`}>
      {(title || side) && <header className="panel-head"><h2>{title}</h2>{side}</header>}
      {children}
    </section>
  );
}

export function Empty({ title, children, icon }: { title: string; children?: ReactNode; icon?: ReactNode }) {
  return <div className="empty">{icon ?? <Music2 size={34} strokeWidth={1.4} />}<h3>{title}</h3>{children && <div className="dim">{children}</div>}</div>;
}
export function Problem({ error, retry }: { error: Error; retry?: () => void }) {
  return <Empty title="That didn't load" icon={<TriangleAlert size={34} strokeWidth={1.4} />}><p>{error.message}</p>{retry && <Button onClick={retry}>Try again</Button>}</Empty>;
}

export function Modal({ title, onClose, children, wide, footer }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean; footer?: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    if (!d.open) d.showModal();
    return () => d.close();
  }, []);
  return (
    <dialog ref={ref} className={`modal ${wide ? 'wide' : ''}`} aria-label={title} onCancel={(e) => { e.preventDefault(); onClose(); }} onMouseDown={(e) => { if (e.target === ref.current) onClose(); }}>
      <div className="modal-box">
        <header className="modal-head"><h2>{title}</h2><button type="button" className="modal-x" onClick={onClose} aria-label="Close"><X size={18} /></button></header>
        <div className="modal-body">{children}</div>
        {footer && <footer className="modal-foot">{footer}</footer>}
      </div>
    </dialog>
  );
}
export function Confirm({ title, children, action, onYes, onClose, busy }: { title: string; children: ReactNode; action: string; onYes: () => void; onClose: () => void; busy?: boolean }) {
  return <Modal title={title} onClose={onClose} footer={<><Button onClick={onClose}>Keep</Button><Button look="danger" busy={busy} onClick={onYes}>{action}</Button></>}>{children}</Modal>;
}

// ---------- music ----------
export function Cover({ src, alt, big }: { src: string | null; alt: string; big?: boolean }) {
  const [bad, setBad] = useState(false);
  useEffect(() => setBad(false), [src]);
  return (
    <span className={`case ${big ? 'big' : ''}`}>
      {src && !bad ? <img src={src} alt={alt} loading="lazy" onError={() => setBad(true)} /> : <span className="case-blank" role="img" aria-label={alt}><Music2 strokeWidth={1.2} /></span>}
    </span>
  );
}

const BADGES = {
  available: { icon: Check, text: 'In library', cls: 'good' },
  partial: { icon: CircleDashed, text: 'Partly in library', cls: 'part' },
  pending: { icon: Clock, text: 'Waiting for approval', cls: 'wait' },
  working: { icon: Download, text: 'On its way', cls: 'work' },
} as const;
export function Badge({ status, dot }: { status: Status; dot?: boolean }) {
  if (!status) return null;
  const { icon: Icon, text, cls } = BADGES[status];
  return dot ? <span className={`dot ${cls}`} title={text} role="img" aria-label={text}><Icon size={14} strokeWidth={3} /></span> : <span className={`chip ${cls}`}><Icon size={14} strokeWidth={2.6} />{text}</span>;
}

export function useRequest() {
  const me = useMe();
  return useAction(
    (b: { kind: 'album' | 'track'; albumId: string; releaseId?: string; recordingId?: string; sourceId?: string; candidateId?: string }) => api<Job>('requests', 'POST', b),
    me.autoApprove ? 'Download started' : 'Request sent. An admin will take a look.',
  );
}

export function AlbumTile({ album }: { album: AlbumCard }) {
  const me = useMe();
  const req = useRequest();
  const status = req.isSuccess && !album.status ? (me.autoApprove ? 'working' : 'pending') : album.status;
  return (
    <div className="tile">
      <Link to={`/album/${album.id}`} className="tile-link" title={`${album.title} by ${album.artist}`}>
        <Cover src={`/api/covers/${album.id}`} alt="" />
        <strong>{album.title}</strong>
        <span className="dim">{album.artist}</span>
      </Link>
      <Badge status={status} dot />
      {!status && (
        <Button className="tile-get" look="primary" small busy={req.isPending} icon={<Download size={15} />} onClick={() => req.mutate({ kind: 'album', albumId: album.id })} aria-label={`${me.autoApprove ? 'Download' : 'Request'} ${album.title}`}>
          {me.autoApprove ? 'Download' : 'Request'}
        </Button>
      )}
    </div>
  );
}
export const TileSkeletons = ({ n = 8 }: { n?: number }) => <>{Array.from({ length: n }, (_, i) => <div className="tile ghost" key={i}><span className="case" /><strong /><span /></div>)}</>;
