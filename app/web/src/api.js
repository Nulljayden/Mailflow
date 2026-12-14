// Thin fetch wrapper. Every state-changing call sends X-Mailflow so the server can reject cross-site requests.
export class ApiError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}

// Setup wizard: the one-time code from the container log, sent with setup API calls.
let setupCode = sessionStorage.getItem('mf.setupCode') || '';
export function setSetupCode(code) { setupCode = code || ''; if (code) sessionStorage.setItem('mf.setupCode', code); else sessionStorage.removeItem('mf.setupCode'); }
export const hasSetupCode = () => !!setupCode;

async function request(method, url, body, { raw = false } = {}) {
  const opts = { method, headers: { 'X-Mailflow': '1' }, credentials: 'same-origin' };
  if (setupCode && url.startsWith('/api/setup/')) opts.headers['X-Setup-Code'] = setupCode;
  if (body instanceof FormData) opts.body = body;
  else if (body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
  const res = await fetch(url, opts);
  if (res.status === 401) {
    window.dispatchEvent(new CustomEvent('mailflow:unauthorized'));
    throw new ApiError('Signed out', 401);
  }
  if (raw) return res;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { const err = new ApiError(data.error || `Request failed (${res.status})`, res.status); err.data = data; throw err; }
  return data;
}

export const api = {
  get: (url) => request('GET', url),
  post: (url, body) => request('POST', url, body ?? {}),
  put: (url, body) => request('PUT', url, body ?? {}),
  patch: (url, body) => request('PATCH', url, body ?? {}),
  del: (url) => request('DELETE', url),
  raw: (method, url, body) => request(method, url, body, { raw: true }),
};

export const qs = (o) => new URLSearchParams(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== '')).toString();
