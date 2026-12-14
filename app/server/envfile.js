// Prints shell `export` lines for settings saved by the setup wizard, for the root config scripts.
// Only known keys are printed and every value is single-quoted, so nothing in the file can run as code.
import { SETTING_KEYS, readSaved } from './settings-store.js';

const q = (v) => `'${String(v).replace(/'/g, "'\\''")}'`;
const saved = readSaved();
const lines = [];
for (const k of SETTING_KEYS) {
  const fromEnv = process.env[k];
  if ((fromEnv === undefined || fromEnv === '') && saved[k] !== undefined) lines.push(`export ${k}=${q(saved[k])}`);
}
process.stdout.write(lines.join('\n') + (lines.length ? '\n' : ''));
