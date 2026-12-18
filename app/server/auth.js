// SSO login (OpenID Connect) and server-side sessions.
import crypto from 'node:crypto';
import { Issuer, generators } from 'openid-client';
import { config } from './config.js';
import { db, now } from './db.js';
import { getUser, provisionFromClaims } from './directory.js';
import { log } from './log.js';

const SESSION_COOKIE = 'mf_session';
const LOGIN_COOKIE = 'mf_login';
const SESSION_DAYS = 7; // shorter sessions = a disabled account loses webmail access sooner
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
      scope: scopesFor(c), state, nonce,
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
    // Keep the refresh token so we can notice when this account is disabled in the identity provider.
    if (tokens.refresh_token) db.prepare('UPDATE users SET oidc_refresh = ?, oidc_checked = ? WHERE id = ?').run(tokens.refresh_token, now(), user.id);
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

// Ask for offline_access when the provider supports it, so we get a refresh token (Authentik: add the
// "offline_access" scope mapping to the Mailflow provider).
function scopesFor(c) {
  const scopes = String(config.oidc.scopes).split(/\s+/).filter(Boolean);
  const supported = c.issuer.metadata.scopes_supported || [];
  if (!scopes.includes('offline_access') && supported.includes('offline_access')) scopes.push('offline_access');
  return scopes.join(' ');
}

/**
 * Opt-in (OIDC_CHECK_ACCOUNTS=true): disabling someone in Authentik should also stop their mail apps.
 * Every run uses each user's refresh token once. If the provider answers invalid_grant (account disabled,
 * deleted, or its tokens revoked) the account is *paused*: app passwords stop working and webmail sessions
 * end, but mail keeps being delivered. Signing in to webmail through SSO again un-pauses it.
 * Safety valve: if most accounts are rejected in one run (provider problem / config change), nothing happens.
 */
export async function checkSsoAccounts() {
  if (!config.oidc.checkAccounts) return;
  const users = db.prepare('SELECT id, email, oidc_refresh FROM users WHERE enabled = 1 AND sso_suspended = 0 AND oidc_refresh IS NOT NULL').all();
  if (!users.length) return;
  const c = await client();
  const rejected = [];
  let ok = 0;
  for (const u of users) {
    try {
      const t = await c.refresh(u.oidc_refresh);
      db.prepare('UPDATE users SET oidc_refresh = ?, oidc_checked = ? WHERE id = ?').run(t.refresh_token || u.oidc_refresh, now(), u.id);
      ok++;
    } catch (e) {
      if (e.error === 'invalid_grant') rejected.push(u);
      else log.debug('sso account check skipped', { email: u.email, err: e.message });
    }
  }
  if (rejected.length && rejected.length > Math.max(2, ok)) {
    log.error('sso account check: most refresh tokens were rejected at once - not pausing anyone (provider problem or config change?)', { rejected: rejected.length, ok });
    return;
  }
  for (const u of rejected) {
    db.prepare('UPDATE users SET sso_suspended = 1, oidc_refresh = NULL WHERE id = ?').run(u.id);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(u.id);
    log.warn('mail apps paused: the identity provider no longer accepts this account (sign in to webmail to resume)', { email: u.email });
  }
}
