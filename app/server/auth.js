// SSO login (OpenID Connect) and server-side sessions.
import crypto from 'node:crypto';
import { Issuer, generators } from 'openid-client';
import { config } from './config.js';
import { db, now } from './db.js';
import { getUser, provisionFromClaims } from './directory.js';
import { log } from './log.js';

const SESSION_COOKIE = 'mf_session';
const LOGIN_COOKIE = 'mf_login';
const SESSION_DAYS = 30;
let oidcClient = null;
let oidcError = null;

async function client() {
  if (oidcClient) return oidcClient;
  if (!config.oidc.issuer) throw new Error('SSO is not configured (OIDC_ISSUER is empty)');
  try {
    const issuer = await Issuer.discover(config.oidc.issuer);
    oidcClient = new issuer.Client({
      client_id: config.oidc.clientId,
      client_secret: config.oidc.clientSecret || undefined,
      redirect_uris: [`${config.webUrl}/auth/callback`],
      response_types: ['code'],
      token_endpoint_auth_method: config.oidc.clientSecret ? 'client_secret_basic' : 'none',
    });
    oidcError = null;
    return oidcClient;
  } catch (e) {
    oidcError = e.message;
    throw new Error(`Could not reach your SSO provider at ${config.oidc.issuer}: ${e.message}`);
  }
}
export const oidcStatus = () => ({ configured: !!config.oidc.issuer, ready: !!oidcClient, error: oidcError });

const sign = (v) => crypto.createHmac('sha256', config.sessionSecret || 'dev').update(v).digest('base64url');
function packCookie(obj) { const v = Buffer.from(JSON.stringify(obj)).toString('base64url'); return `${v}.${sign(v)}`; }
function unpackCookie(s) {
  if (!s || !s.includes('.')) return null;
  const [v, sig] = s.split('.');
  const expected = sign(v);
  if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  try { return JSON.parse(Buffer.from(v, 'base64url').toString()); } catch { return null; }
}

const cookieOpts = (maxAgeMs) => ({
  httpOnly: true, secure: config.webUrl.startsWith('https://'), sameSite: 'lax', path: '/', maxAge: maxAgeMs,
});

export async function loginRedirect(req, res) {
  try {
    const c = await client();
    const state = generators.state();
    const nonce = generators.nonce();
    const verifier = generators.codeVerifier();
    const back = typeof req.query.next === 'string' && req.query.next.startsWith('/') && !req.query.next.startsWith('//') ? req.query.next : '/';
    res.cookie(LOGIN_COOKIE, packCookie({ state, nonce, verifier, back, t: now() }), cookieOpts(10 * 60 * 1000));
    res.redirect(c.authorizationUrl({
      scope: config.oidc.scopes, state, nonce,
      code_challenge: generators.codeChallenge(verifier), code_challenge_method: 'S256',
    }));
  } catch (e) {
    log.error('login redirect failed', { err: e.message });
    res.status(502).send(errorPage('Single sign-on is unavailable', e.message));
  }
}

export async function loginCallback(req, res) {
  const pending = unpackCookie(req.cookies[LOGIN_COOKIE]);
  res.clearCookie(LOGIN_COOKIE, { path: '/' });
  if (!pending || now() - pending.t > 10 * 60 * 1000) return res.redirect('/auth/login');
  try {
    const c = await client();
    const params = c.callbackParams(req);
    const tokens = await c.callback(`${config.webUrl}/auth/callback`, params, {
      state: pending.state, nonce: pending.nonce, code_verifier: pending.verifier,
    });
    let claims = tokens.claims();
    try {
      const info = await c.userinfo(tokens);
      if (info.sub === claims.sub) claims = { ...claims, ...info };
    } catch { /* userinfo is optional */ }
    const user = provisionFromClaims(claims);
    const sid = crypto.randomBytes(32).toString('base64url');
    db.prepare('INSERT INTO sessions (id, user_id, id_token, created_at, expires_at) VALUES (?, ?, ?, ?, ?)')
      .run(sid, user.id, tokens.id_token || null, now(), now() + SESSION_DAYS * 86400e3);
    res.cookie(SESSION_COOKIE, sid, cookieOpts(SESSION_DAYS * 86400e3));
    log.info('login', { user: user.email });
    res.redirect(pending.back || '/');
  } catch (e) {
    log.warn('login callback failed', { err: e.message });
    res.status(e.status || 400).send(errorPage('Sign-in failed', e.message, true));
  }
}

export async function logout(req, res) {
  const sid = req.cookies[SESSION_COOKIE];
  let idToken = null;
  if (sid) {
    idToken = db.prepare('SELECT id_token FROM sessions WHERE id = ?').get(sid)?.id_token;
    db.prepare('DELETE FROM sessions WHERE id = ?').run(sid);
  }
  res.clearCookie(SESSION_COOKIE, { path: '/' });
  try {
    const c = await client();
    if (c.issuer.metadata.end_session_endpoint) {
      return res.json({ redirect: c.endSessionUrl({ id_token_hint: idToken || undefined, post_logout_redirect_uri: `${config.webUrl}/` }) });
    }
  } catch { /* ignore */ }
  res.json({ redirect: '/' });
}

/** The signed-in user for this request, or null (no response is sent). */
export function sessionUser(req) {
  const sid = req.cookies?.[SESSION_COOKIE];
  const row = sid && db.prepare('SELECT user_id, expires_at FROM sessions WHERE id = ?').get(sid);
  const user = row && row.expires_at > now() && getUser(row.user_id);
  return user && user.enabled ? user : null;
}

export function resetOidcClient() { oidcClient = null; }

/** Express middleware: attaches req.user or answers 401. */
export function requireUser(req, res, next) {
  const sid = req.cookies[SESSION_COOKIE];
  const row = sid && db.prepare('SELECT user_id, expires_at FROM sessions WHERE id = ?').get(sid);
  const user = row && row.expires_at > now() && getUser(row.user_id);
  if (!user || !user.enabled) return res.status(401).json({ error: 'Not signed in', login: '/auth/login' });
  // Basic CSRF defence on top of SameSite cookies: state-changing requests must come from our own JS.
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.get('x-mailflow') !== '1') {
    return res.status(403).json({ error: 'Missing request header' });
  }
  req.user = user;
  next();
}

export function requireAdmin(req, res, next) {
  if (!req.user?.is_admin) return res.status(403).json({ error: 'Administrators only' });
  next();
}

export function sweepSessions() { db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now()); }

export function errorPage(title, detail, retry = false) {
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${esc(title)}</title>
<style>body{font-family:system-ui,sans-serif;display:grid;place-items:center;min-height:90vh;background:#f4f6fb;color:#1f2937}
div{background:#fff;padding:32px 40px;border-radius:14px;box-shadow:0 8px 30px #0001;max-width:520px}a{color:#2563eb}</style>
<div><h2>${esc(title)}</h2><p>${esc(detail)}</p>${retry ? '<p><a href="/auth/login">Try again</a></p>' : ''}</div>`;
}
