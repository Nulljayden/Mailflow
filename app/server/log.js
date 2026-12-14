// Tiny structured logger -> container stdout.
const levels = { debug: 10, info: 20, warn: 30, error: 40 };
const min = levels[(process.env.LOG_LEVEL || 'info').toLowerCase()] || 20;
function out(level, msg, extra) {
  if (levels[level] < min) return;
  const tail = extra && Object.keys(extra).length ? ' ' + JSON.stringify(extra) : '';
  (level === 'error' || level === 'warn' ? console.error : console.log)(`mailflow ${level.toUpperCase()} ${msg}${tail}`);
}
export const log = {
  debug: (m, e) => out('debug', m, e),
  info: (m, e) => out('info', m, e),
  warn: (m, e) => out('warn', m, e),
  error: (m, e) => out('error', m, e),
};
