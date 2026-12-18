import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pencil, Search, Settings as SettingsIcon, Shield, Menu as MenuIcon, LogOut, Users, X, SlidersHorizontal, HelpCircle } from 'lucide-react';
import { api } from './api.js';
import { AppCtx, Toasts, Menu, MenuItem, Avatar, Dialog, PromptDialog, Spinner } from './components/ui.jsx';
import Sidebar from './components/Sidebar.jsx';
import MailView from './components/MailView.jsx';
import Composer from './components/Composer.jsx';
import Settings from './components/Settings.jsx';
import Contacts from './components/Contacts.jsx';
import Admin from './components/Admin.jsx';
import SetupWizard from './components/SetupWizard.jsx';
import { BellRing, Share } from 'lucide-react';
import * as push from './push.js';

// ---------- hash routing: #/mail/INBOX?q=...&open=INBOX&uid=12 ----------
export function parseRoute() {
  const raw = window.location.hash.replace(/^#\/?/, '');
  const [path, query = ''] = raw.split('?');
  const parts = path.split('/').map(decodeURIComponent);
  const p = new URLSearchParams(query);
  const view = parts[0] || 'mail';
  return {
    view,
    folder: view === 'mail' ? parts[1] || 'INBOX' : null,
    tab: view !== 'mail' ? parts[1] || null : null,
    q: p.get('q') || '',
    open: p.get('open') && p.get('uid') ? { mailbox: p.get('open'), uid: parseInt(p.get('uid'), 10) } : null,
    page: parseInt(p.get('page') || '0', 10),
  };
}
export function routeHash(r) {
  const p = new URLSearchParams();
  if (r.q) p.set('q', r.q);
  if (r.page) p.set('page', r.page);
  if (r.open) { p.set('open', r.open.mailbox); p.set('uid', r.open.uid); }
  const base = r.view === 'mail' ? `#/mail/${encodeURIComponent(r.folder || 'INBOX')}` : `#/${r.view}${r.tab ? `/${encodeURIComponent(r.tab)}` : ''}`;
  const qs = p.toString();
  return qs ? `${base}?${qs}` : base;
}

function useRoute() {
  const [route, setRoute] = useState(parseRoute);
  useEffect(() => {
    const h = () => setRoute(parseRoute());
    window.addEventListener('hashchange', h);
    return () => window.removeEventListener('hashchange', h);
  }, []);
  const navigate = useCallback((r, { replace = false } = {}) => {
    const next = routeHash(typeof r === 'function' ? r(parseRoute()) : r);
    if (replace) { window.history.replaceState(null, '', next); setRoute(parseRoute()); } else window.location.hash = next;
  }, []);
  return [route, navigate];
}

function Login({ error }) {
  return (
    <div className="login">
      <div className="box">
        <img src="/favicon.svg" alt="" />
        <h2 style={{ margin: '16px 0 6px' }}>Welcome to Mail</h2>
        <p className="muted" style={{ marginTop: 0 }}>Sign in with your organisation account.</p>
        {error && <p style={{ color: 'var(--danger)' }}>{error}</p>}
        <a className="btn primary" style={{ height: 44, padding: '0 28px', textDecoration: 'none' }} href={`/auth/login?next=${encodeURIComponent('/' + window.location.hash)}`}>Sign in with SSO</a>
        <p style={{ margin: '22px 0 0' }}><a className="small muted" href="#/setup">Server setup</a></p>
      </div>
    </div>
  );
}

// Asks once (politely) to turn on new-mail notifications for this device.
function NotifyPrompt({ onDone, toast }) {
  const [busy, setBusy] = useState(false);
  const later = () => { localStorage.setItem('mf.notifyPrompt', String(Date.now())); onDone(); };
  if (push.needsHomeScreen()) {
    return (
      <div className="notify-card" role="dialog" aria-label="Notifications">
        <BellRing size={22} className="nc-icon" />
        <div className="grow">
          <div className="nc-title">Get notified about new mail</div>
          <div className="nc-text">On iPhone and iPad: tap <Share size={14} style={{ verticalAlign: -2 }} /> <b>Share</b> → <b>Add to Home Screen</b>, then open Mail from your Home Screen and turn notifications on.</div>
          <div className="nc-actions"><button className="btn sm" onClick={later}>Got it</button></div>
        </div>
      </div>
    );
  }
  const turnOn = async () => {
    setBusy(true);
    try { await push.enablePush(); toast('Notifications are on for this device'); onDone(); }
    catch (e) {
      if (e.message === 'denied') { toast(`Notifications are blocked. ${push.unblockHelp()}`, { kind: 'error', timeout: 12000 }); onDone(); }
      else if (e.message === 'dismissed') later();
      else { toast(`Couldn't turn on notifications: ${e.message}`, { kind: 'error' }); later(); }
    }
    setBusy(false);
  };
  return (
    <div className="notify-card" role="dialog" aria-label="Notifications">
      <BellRing size={22} className="nc-icon" />
      <div className="grow">
        <div className="nc-title">Get notified about new mail?</div>
        <div className="nc-text">See new messages as they arrive, even when Mail is closed. Your browser will ask for permission.</div>
        <div className="nc-actions">
          <button className="btn primary sm" onClick={turnOn} disabled={busy}>Turn on notifications</button>
          <button className="btn ghost sm" onClick={later}>Not now</button>
        </div>
      </div>
    </div>
  );
}

const SHORTCUTS = [
  ['c', 'Compose'], ['/', 'Search'], ['j / k', 'Next / previous message'], ['Enter / o', 'Open message'], ['u', 'Back to list'],
  ['r', 'Reply'], ['a', 'Reply all'], ['f', 'Forward'], ['e', 'Archive'], ['#', 'Delete'], ['!', 'Report spam'],
  ['s', 'Star / unstar'], ['Shift+i / Shift+u', 'Mark read / unread'], ['x', 'Select message'], ['g then i', 'Go to Inbox'], ['?', 'This help'],
];

export default function App() {
  const [setup, setSetup] = useState(null);
  useEffect(() => { api.get('/api/setup/status').then(setSetup, () => setSetup({ needsSetup: false })); }, []);
  const [hashView, setHashView] = useState(() => parseRoute().view);
  useEffect(() => { const h = () => setHashView(parseRoute().view); window.addEventListener('hashchange', h); return () => window.removeEventListener('hashchange', h); }, []);
  if (!setup) return <div className="login"><Spinner /></div>;
  if (setup.needsSetup) return <SetupWizard />;
  return <MailApp setupFinished={setup.finished} setupView={hashView === 'setup'} />;
}

function MailApp({ setupFinished, setupView }) {
  const [me, setMe] = useState(null);
  const [authState, setAuthState] = useState('loading');
  const [boxes, setBoxes] = useState(null);
  const [toasts, setToasts] = useState([]);
  const [composers, setComposers] = useState([]);
  const [dialog, setDialog] = useState(null);
  const [navOpen, setNavOpen] = useState(false);
  const [navCollapsed, setNavCollapsed] = useState(() => localStorage.getItem('mf.nav') === 'collapsed');
  const [route, navigate] = useRoute();
  const [searchText, setSearchText] = useState(route.q);
  const [showHelp, setShowHelp] = useState(false);
  const searchRef = useRef(null);
  const lastUidNext = useRef(null);
  const [pushOn, setPushOn] = useState(false);
  const [askNotify, setAskNotify] = useState(false);

  const toast = useCallback((text, opts = {}) => {
    const id = Math.random().toString(36).slice(2);
    setToasts((t) => [...t.slice(-3), { id, text, ...opts }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), opts.timeout || (opts.action ? 8000 : 4000));
    return id;
  }, []);
  const dismissToast = useCallback((id) => setToasts((t) => t.filter((x) => x.id !== id)), []);

  const loadMe = useCallback(async () => {
    try { setMe(await api.get('/api/me')); setAuthState('in'); } catch (e) { setAuthState(e.status === 401 ? 'out' : 'error'); }
  }, []);
  const refreshBoxes = useCallback(async () => {
    try { setBoxes(await api.get('/api/mailboxes')); } catch (e) { if (e.status !== 401) toast(e.message, { kind: 'error' }); }
  }, [toast]);

  useEffect(() => { loadMe(); }, [loadMe]);
  useEffect(() => { if (authState === 'in') refreshBoxes(); }, [authState, refreshBoxes]);
  useEffect(() => {
    if (authState === 'in' && me?.user.isAdmin && !setupFinished && !sessionStorage.getItem('mf.checklistShown') && route.view === 'mail' && !route.q && !route.open) {
      sessionStorage.setItem('mf.checklistShown', '1');
      navigate({ view: 'admin', tab: 'setup' }, { replace: true });
    }
  }, [authState, me, setupFinished]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const h = () => setAuthState('out');
    window.addEventListener('mailflow:unauthorized', h);
    return () => window.removeEventListener('mailflow:unauthorized', h);
  }, []);
  useEffect(() => { setSearchText(route.q); }, [route.q]);

  // Theme + density
  const settings = me?.settings;
  useEffect(() => {
    const apply = () => {
      const t = settings?.theme || 'system';
      const dark = t === 'dark' || (t === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
      document.documentElement.dataset.theme = dark ? 'dark' : 'light';
      document.documentElement.dataset.density = settings?.density || 'comfortable';
    };
    apply();
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, [settings?.theme, settings?.density]);

  // Unread count in the tab title
  const inbox = boxes?.mailboxes.find((m) => m.path === 'INBOX');
  useEffect(() => { document.title = inbox?.unread ? `(${inbox.unread}) Mail` : 'Mail'; }, [inbox?.unread]);

  // Push notifications: register the service worker, keep this device subscribed, and ask once.
  useEffect(() => {
    if (authState !== 'in' || !push.pushSupported()) return;
    let cancelled = false;
    (async () => {
      await push.registerServiceWorker();
      let sub = await push.currentSubscription();
      const optedOut = localStorage.getItem('mf.push') === 'off';
      if (push.permission() === 'granted' && !optedOut) {
        try { sub = await push.subscribe(); } catch { /* push service unreachable */ }
      }
      if (cancelled) return;
      setPushOn(!!sub && push.permission() === 'granted');
      const snoozed = Date.now() - Number(localStorage.getItem('mf.notifyPrompt') || 0) < 14 * 86400e3;
      setAskNotify(push.permission() === 'default' && !optedOut && !snoozed);
    })();
    return () => { cancelled = true; };
  }, [authState]);
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return undefined;
    const h = (e) => {
      if (e.data?.type === 'mailflow:newmail') { refreshBoxes(); window.dispatchEvent(new CustomEvent('mailflow:newmail')); }
      if (e.data?.type === 'mailflow:open') { const u = new URL(e.data.url); if (u.origin === window.location.origin) window.location.hash = u.hash; }
    };
    navigator.serviceWorker.addEventListener('message', h);
    return () => navigator.serviceWorker.removeEventListener('message', h);
  }, [refreshBoxes]);
  useEffect(() => {
    const h = (e) => setPushOn(!!e.detail);
    window.addEventListener('mailflow:push', h);
    return () => window.removeEventListener('mailflow:push', h);
  }, []);

  // Poll for new mail
  useEffect(() => {
    if (authState !== 'in') return undefined;
    const tick = async () => {
      try {
        const r = await api.get('/api/poll');
        if (lastUidNext.current !== null && r.inbox.uidNext > lastUidNext.current) {
          refreshBoxes();
          window.dispatchEvent(new CustomEvent('mailflow:newmail'));
          // Fallback for browsers without push: notify from the open tab.
          if (!pushOn && settings?.desktopNotifications && document.hidden && 'Notification' in window && Notification.permission === 'granted') {
            new Notification('New mail', { body: `You have ${r.inbox.unread} unread message${r.inbox.unread === 1 ? '' : 's'}`, icon: '/favicon.svg' });
          }
        }
        lastUidNext.current = r.inbox.uidNext;
      } catch { /* offline */ }
    };
    tick();
    const t = setInterval(tick, 30000);
    return () => clearInterval(t);
  }, [authState, refreshBoxes, settings?.desktopNotifications, pushOn]);

  const saveSettings = useCallback(async (patch) => {
    const r = await api.put('/api/settings', patch);
    setMe((m) => ({ ...m, settings: r.settings }));
    return r.settings;
  }, []);

  const openCompose = useCallback((init = {}) => {
    setComposers((list) => {
      if (init.draftRef && list.find((c) => c.init.draftRef?.uid === init.draftRef.uid)) return list;
      const id = Math.random().toString(36).slice(2);
      const next = list.map((c) => ({ ...c, min: true }));
      return [...next.slice(-2), { id, init, min: false }];
    });
  }, []);
  const closeCompose = useCallback((id) => setComposers((l) => l.filter((c) => c.id !== id)), []);
  const setComposerMin = useCallback((id, min) => setComposers((l) => l.map((c) => (c.id === id ? { ...c, min } : c))), []);

  const prompt = useCallback((opts) => new Promise((resolve) => {
    setDialog(<PromptDialog {...opts} onDone={(v) => { setDialog(null); resolve(v); }} />);
  }), []);
  const confirm = useCallback((text, { title = 'Are you sure?', confirmText = 'OK', danger } = {}) => new Promise((resolve) => {
    const done = (v) => { setDialog(null); resolve(v); };
    setDialog(<Dialog title={title} onClose={() => done(false)} actions={<>
      <button className="btn" onClick={() => done(false)}>Cancel</button>
      <button className={`btn ${danger ? 'danger solid' : 'primary'}`} onClick={() => done(true)} autoFocus>{confirmText}</button>
    </>}><p style={{ margin: 0 }}>{text}</p></Dialog>);
  }), []);

  // Global shortcuts
  useEffect(() => {
    if (!settings?.shortcuts) return undefined;
    let gPending = false;
    const h = (e) => {
      if (e.target.closest('input, textarea, select, [contenteditable="true"]') || e.metaKey || e.ctrlKey || e.altKey) return;
      if (gPending) { gPending = false; if (e.key === 'i') navigate({ view: 'mail', folder: 'INBOX' }); return; }
      if (e.key === 'c') { e.preventDefault(); openCompose(); }
      else if (e.key === '/') { e.preventDefault(); searchRef.current?.focus(); }
      else if (e.key === 'g') gPending = true;
      else if (e.key === '?') setShowHelp(true);
    };
    document.addEventListener('keydown', h);
    return () => document.removeEventListener('keydown', h);
  }, [settings?.shortcuts, navigate, openCompose]);

  const logout = async () => {
    await push.disablePush().catch(() => {}); // a signed-out device must stop showing this person's mail
    try { const r = await api.post('/auth/logout'); window.location.href = r.redirect || '/'; } catch { window.location.href = '/'; }
  };

  const ctx = useMemo(() => ({
    me, settings, boxes, refreshBoxes, toast, openCompose, navigate, route, saveSettings, prompt, confirm, reloadMe: loadMe,
  }), [me, settings, boxes, refreshBoxes, toast, openCompose, navigate, route, saveSettings, prompt, confirm, loadMe]);

  if (authState === 'loading') return <div className="login"><Spinner /></div>;
  // Server settings wizard: admins, or anyone holding the setup code (recovery if SSO is broken).
  if (setupView && (authState === 'out' || me?.user.isAdmin)) {
    return <SetupWizard reconfigure onExit={() => { window.location.hash = authState === 'in' ? '#/admin/setup' : '#/'; }} />;
  }
  if (authState === 'out') return <Login />;
  if (authState === 'error' || !me) return <Login error="The mail server is not responding. Try again in a moment." />;

  const doSearch = (e) => {
    e.preventDefault();
    const q = searchText.trim();
    navigate({ view: 'mail', folder: q ? '$all' : 'INBOX', q });
    searchRef.current?.blur();
  };

  return (
    <AppCtx.Provider value={ctx}>
      <div className="app">
        <header className="topbar">
          <button className="icon-btn" onClick={() => { if (window.innerWidth <= 900) setNavOpen((o) => !o); else { const n = !navCollapsed; setNavCollapsed(n); localStorage.setItem('mf.nav', n ? 'collapsed' : ''); } }} aria-label="Menu"><MenuIcon size={20} /></button>
          <div className="brand"><img src="/favicon.svg" alt="" /><span>Mail</span></div>
          <form className="search" onSubmit={doSearch}>
            <Search size={18} className="s-icon" />
            <input ref={searchRef} placeholder="Search mail  (from: to: subject: is:unread has:attachment before: after:)" value={searchText} onChange={(e) => setSearchText(e.target.value)} />
            <div className="s-right">
              {searchText ? <button type="button" className="icon-btn" onClick={() => { setSearchText(''); if (route.q) navigate({ view: 'mail', folder: 'INBOX' }); }} aria-label="Clear"><X size={18} /></button>
                : <Menu button={<span className="icon-btn" title="Search options"><SlidersHorizontal size={18} /></span>}>
                  {(close) => <SearchHelp close={close} onPick={(t) => { setSearchText((s) => `${s} ${t}`.trim()); searchRef.current?.focus(); }} />}
                </Menu>}
            </div>
          </form>
          <div className="top-actions">
            <button className="icon-btn hide-mobile" onClick={() => setShowHelp(true)} title="Keyboard shortcuts"><HelpCircle size={20} /></button>
            <button className="icon-btn hide-mobile" onClick={() => navigate({ view: 'contacts' })} title="Contacts & directory"><Users size={20} /></button>
            {me.user.isAdmin && <button className="icon-btn" onClick={() => navigate({ view: 'admin' })} title="Admin"><Shield size={20} /></button>}
            <button className="icon-btn" onClick={() => navigate({ view: 'settings' })} title="Settings"><SettingsIcon size={20} /></button>
            <Menu button={<span style={{ cursor: 'pointer', display: 'inline-flex', padding: 4 }}><Avatar small addr={{ name: me.settings.displayName, address: me.user.email }} /></span>}>
              {(close) => <>
                <div style={{ padding: '8px 10px 10px' }}><div style={{ fontWeight: 600 }}>{me.settings.displayName}</div><div className="muted small">{me.user.email}</div></div>
                <div className="menu-sep" />
                <MenuItem icon={Users} close={close} onClick={() => navigate({ view: 'contacts' })}>Contacts</MenuItem>
                <MenuItem icon={SettingsIcon} close={close} onClick={() => navigate({ view: 'settings' })}>Settings</MenuItem>
                <MenuItem icon={LogOut} close={close} onClick={logout}>Sign out</MenuItem>
              </>}
            </Menu>
          </div>
        </header>
        <div className={`body ${navCollapsed ? 'nav-collapsed' : ''}`}>
          <Sidebar open={navOpen} onClose={() => setNavOpen(false)} />
          {navOpen && <div className="only-mobile" style={{ position: 'fixed', inset: 0, zIndex: 55, background: 'rgba(0,0,0,.3)' }} onClick={() => setNavOpen(false)} />}
          <main className="main">
            {route.view === 'mail' && <MailView key={`${route.folder}|${route.q}`} />}
            {route.view === 'settings' && <Settings tab={route.tab || 'general'} />}
            {route.view === 'contacts' && <Contacts tab={route.tab || 'contacts'} />}
            {route.view === 'admin' && me.user.isAdmin && <Admin tab={route.tab || 'overview'} />}
          </main>
        </div>
        {route.view === 'mail' && !route.open && <button className="fab only-mobile" onClick={() => openCompose()} aria-label="Compose"><Pencil size={22} /></button>}
        <div className="composers">
          {composers.map((c) => (
            <Composer key={c.id} init={c.init} min={c.min} onMin={(m) => setComposerMin(c.id, m)} onClose={() => closeCompose(c.id)} />
          ))}
        </div>
        {askNotify && <NotifyPrompt toast={toast} onDone={() => { setAskNotify(false); push.currentSubscription().then((sb) => setPushOn(!!sb)); }} />}
        <Toasts toasts={toasts} dismiss={dismissToast} />
        {dialog}
        {showHelp && (
          <Dialog title="Keyboard shortcuts" onClose={() => setShowHelp(false)} actions={<button className="btn" onClick={() => setShowHelp(false)}>Close</button>}>
            {!settings.shortcuts && <p className="muted">Shortcuts are off. Turn them on in Settings → General.</p>}
            <table className="tbl"><tbody>{SHORTCUTS.map(([k, d]) => <tr key={k}><td><kbd>{k}</kbd></td><td>{d}</td></tr>)}</tbody></table>
          </Dialog>
        )}
      </div>
    </AppCtx.Provider>
  );
}

function SearchHelp({ onPick, close }) {
  const items = [['from:', 'Sender'], ['to:', 'Recipient'], ['subject:', 'Subject'], ['is:unread', 'Unread'], ['is:starred', 'Starred'], ['has:attachment', 'Has attachment'], ['after:2026-01-01', 'After date'], ['before:2026-12-31', 'Before date'], ['larger:5M', 'Bigger than']];
  return <>
    <div className="menu-label">Search operators</div>
    {items.map(([t, d]) => <div key={t} className="menu-item" onClick={() => { onPick(t); close(); }}><span className="mono" style={{ width: 130 }}>{t}</span><span className="muted">{d}</span></div>)}
  </>;
}
