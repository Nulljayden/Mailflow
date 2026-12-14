import React, { useEffect, useRef, useState, createContext, useContext, useCallback } from 'react';
import { avatarColor, initials } from '../util.js';

export const AppCtx = createContext(null);
export const useApp = () => useContext(AppCtx);

export function useOutside(ref, onOutside, active = true) {
  useEffect(() => {
    if (!active) return undefined;
    const h = (e) => { if (ref.current && !ref.current.contains(e.target)) onOutside(); };
    const k = (e) => { if (e.key === 'Escape') onOutside(); };
    document.addEventListener('mousedown', h);
    document.addEventListener('keydown', k);
    return () => { document.removeEventListener('mousedown', h); document.removeEventListener('keydown', k); };
  }, [ref, onOutside, active]);
}

/** Dropdown menu. `button` is rendered as the trigger; children receive close() via render prop or are plain items. */
export function Menu({ button, children, align = 'right', up = false, title }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  const close = useCallback(() => setOpen(false), []);
  useOutside(ref, close, open);
  return (
    <div className="menu-wrap" ref={ref}>
      <span onClick={(e) => { e.stopPropagation(); setOpen((o) => !o); }} title={title}>{button}</span>
      {open && (
        <div className={`menu ${align === 'left' ? 'left' : ''} ${up ? 'up' : ''}`} onClick={(e) => e.stopPropagation()}>
          {typeof children === 'function' ? children(close) : children}
        </div>
      )}
    </div>
  );
}

export function MenuItem({ icon: Icon, children, onClick, danger, close }) {
  return (
    <div className={`menu-item ${danger ? 'danger' : ''}`} onClick={() => { close?.(); onClick?.(); }}>
      {Icon && <Icon size={16} />}<span>{children}</span>
    </div>
  );
}

export function Dialog({ title, children, onClose, wide, actions }) {
  useEffect(() => {
    const k = (e) => { if (e.key === 'Escape') onClose?.(); };
    document.addEventListener('keydown', k);
    return () => document.removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose?.(); }}>
      <div className={`dialog ${wide ? 'wide' : ''}`} role="dialog" aria-label={title}>
        {title && <h3>{title}</h3>}
        {children}
        {actions && <div className="actions">{actions}</div>}
      </div>
    </div>
  );
}

export function Switch({ checked, onChange, disabled }) {
  return (
    <label className="switch">
      <input type="checkbox" checked={!!checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span />
    </label>
  );
}

export function Avatar({ addr, small }) {
  const key = addr?.address || addr?.name || '';
  return <div className={`avatar ${small ? 'sm' : ''}`} style={{ background: avatarColor(key) }}>{initials(addr)}</div>;
}

export function Spinner() { return <div className="spinner" />; }

export function Toasts({ toasts, dismiss }) {
  return (
    <div className="toasts">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.kind === 'error' ? 'error' : ''}`}>
          <span className="grow">{t.text}</span>
          {t.action && <button onClick={() => { t.action.fn(); dismiss(t.id); }}>{t.action.label}</button>}
          <button onClick={() => dismiss(t.id)} aria-label="Dismiss" style={{ color: '#fff', opacity: 0.7 }}>✕</button>
        </div>
      ))}
    </div>
  );
}

export function Copyable({ text, children }) {
  const { toast } = useApp();
  return (
    <span className="copy" title="Click to copy" onClick={() => { navigator.clipboard?.writeText(text); toast('Copied to clipboard'); }}>
      {children ?? text}
    </span>
  );
}

/** Prompt dialog returning a promise; rendered through the app-level dialog slot. */
export function PromptDialog({ title, label, initial = '', confirmText = 'OK', onDone, type = 'text', children }) {
  const [v, setV] = useState(initial);
  return (
    <Dialog title={title} onClose={() => onDone(null)} actions={<>
      <button className="btn" onClick={() => onDone(null)}>Cancel</button>
      <button className="btn primary" onClick={() => onDone(v)}>{confirmText}</button>
    </>}>
      {children}
      {label !== undefined && (
        <label className="field"><span>{label}</span>
          <input className="input" type={type} autoFocus value={v} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') onDone(v); }} />
        </label>
      )}
    </Dialog>
  );
}
