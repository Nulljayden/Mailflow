export function formatDate(iso, { full = false } = {}) {
  if (!iso) return '';
  const d = new Date(iso);
  const now = new Date();
  if (full) return d.toLocaleString(undefined, { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  if (d.getFullYear() === now.getFullYear()) return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

export function formatSize(n) {
  if (n == null) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${(n / 1024).toFixed(0)} KB`;
  if (n < 1073741824) return `${(n / 1048576).toFixed(1)} MB`;
  return `${(n / 1073741824).toFixed(1)} GB`;
}

export const addrLabel = (a) => (a ? a.name || a.address : '');
export const addrFull = (a) => (a ? (a.name ? `${a.name} <${a.address}>` : a.address) : '');

const COLORS = ['#e8453c', '#f09300', '#0f9d58', '#1a73e8', '#a142f4', '#e52592', '#12b5cb', '#7cb342', '#795548', '#5c6bc0'];
export function avatarColor(s = '') {
  let h = 0;
  for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return COLORS[h % COLORS.length];
}
export function initials(a) {
  const s = (a?.name || a?.address || '?').replace(/["']/g, '').trim();
  const parts = s.split(/[\s.@_-]+/).filter(Boolean);
  return ((parts[0]?.[0] || '?') + (parts.length > 1 && a?.name ? parts[1][0] : '')).toUpperCase();
}

export function folderLabel(m) {
  const su = (m.specialUse || '').toLowerCase();
  const names = { '\\sent': 'Sent', '\\drafts': 'Drafts', '\\trash': 'Trash', '\\junk': 'Spam', '\\archive': 'Archive' };
  if (m.path === 'INBOX') return 'Inbox';
  return names[su] || m.name;
}

export const escapeHtml = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export function snoozeOptions() {
  const d = new Date();
  const at = (days, hour) => { const x = new Date(d); x.setDate(x.getDate() + days); x.setHours(hour, 0, 0, 0); return x.getTime(); };
  const laterToday = new Date(d.getTime() + 3 * 3600e3); laterToday.setMinutes(0, 0, 0);
  const daysToMon = ((8 - d.getDay()) % 7) || 7;
  const daysToSat = ((6 - d.getDay() + 7) % 7) || 7;
  const opts = [];
  if (laterToday.getDate() === d.getDate() && laterToday.getHours() < 21) opts.push({ label: 'Later today', time: laterToday.getTime() });
  opts.push({ label: 'Tomorrow', time: at(1, 8) });
  if (daysToSat > 1) opts.push({ label: 'This weekend', time: at(daysToSat, 8) });
  opts.push({ label: 'Next week', time: at(daysToMon, 8) });
  return opts;
}
