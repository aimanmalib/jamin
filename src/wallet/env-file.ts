// Reads and writes KEY=value env files. The repository's own key files (`.env`, `.env.*` except `.env.example`) hold the
// mainnet wallet phrases, so reading them sits behind two switches checked before the file is opened (decision 0032):
// JAMIN_KERING (set by the test configs) refuses every read of them, and a live use (one that may broadcast on mainnet)
// needs JAMIN_HIDUP=1 from the caller. Nothing here prints a value.
import { chmodSync, existsSync, lstatSync, readFileSync, readlinkSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { repoRoot } from '../config.js';

/** What the caller does with the key: `live` may broadcast on mainnet, `dry` never does. */
export type KeyUse = 'live' | 'dry';
/** Set (to anything) in tests: the repository key files are not read at all. */
export const DRY_ENV = 'JAMIN_KERING';
/** Must be exactly `1` for a live use of the wallet key. */
export const LIVE_ENV = 'JAMIN_HIDUP';

/** Thrown before a wallet key is read or used when a switch forbids it. */
export class WalletKeyRefused extends Error {
  override name = 'WalletKeyRefused';
}

/** Reads KEY=value lines; ignores blanks and comments. */
export function parseEnv(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 1) continue;
    out.set(line.slice(0, eq).trim(), line.slice(eq + 1).trim().replace(/^(['"])(.*)\1$/, '$2'));
  }
  return out;
}

/** Real path of `p`; a missing file (or a link to one) resolves through its links and its real parent directory. */
function real(p: string, depth = 0): string {
  try {
    return realpathSync(p);
  } catch {
    const abs = resolve(p);
    let link = false;
    try { link = lstatSync(abs).isSymbolicLink(); } catch { /* missing */ }
    if (link && depth < 8) return real(resolve(dirname(abs), readlinkSync(abs)), depth + 1);
    return dirname(abs) === abs ? abs : join(real(dirname(abs), depth + 1), basename(abs));
  }
}

/** True when `file` is a key file of this repo: realpath under repoRoot and basename `.env` or `.env.*` except `.env.example`. */
export function isRepoKeyFile(file: string): boolean {
  const target = real(file);
  const rel = relative(real(repoRoot), target);
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return false;
  const name = basename(target);
  return name === '.env' || (name.startsWith('.env.') && name !== '.env.example');
}

/** Throws when the wallet must not be touched: DRY_ENV set (any use), or a live use without LIVE_ENV=1. */
export function assertLive(use: KeyUse, what: string): void {
  if (process.env[DRY_ENV]) throw new WalletKeyRefused(`${DRY_ENV} is set: ${what} does not read the wallet key`); // guard:dry
  if (use === 'live' && process.env[LIVE_ENV] !== '1') throw new WalletKeyRefused(`${what} broadcasts on mainnet: set ${LIVE_ENV}=1`); // guard:live
}

/** Throws unless LIVE_ENV=1. For a live run with a key file the caller names (a repo key file is still checked on read). */
export function requireLive(what: string): void {
  if (process.env[LIVE_ENV] !== '1') throw new WalletKeyRefused(`${what} broadcasts on mainnet: set ${LIVE_ENV}=1`);
}

/** The value of `key` in `file`, or undefined. A repo key file is checked against `use` before it is opened. */
export function readEnvValue(file: string, key: string, use: KeyUse): string | undefined {
  if (isRepoKeyFile(file)) assertLive(use, `reading ${key}`); // guard:read
  if (!existsSync(file)) return undefined;
  const value = parseEnv(readFileSync(file, 'utf8')).get(key);
  return value ? value : undefined;
}

/** The wallet phrase for `use`: checks first, then the process env, then the repo key file. */
export function walletPhrase(envFile: string, key: string, use: KeyUse, what: string): string | undefined {
  assertLive(use, what); // guard:phrase
  return process.env[key] ?? readEnvValue(envFile, key, use);
}

/**
 * Appends KEY=value to the env file with mode 0600. Refuses when the key already has a value,
 * so an existing wallet phrase is never replaced.
 */
export function writeEnvValueOnce(file: string, key: string, value: string): void {
  if (readEnvValue(file, key, 'dry') !== undefined) throw new Error(`${key} already set in ${file}; refusing to replace it`);
  const before = existsSync(file) ? readFileSync(file, 'utf8') : '';
  const kept = before
    .split(/\r?\n/)
    .filter((l) => l.trim() !== '' && !l.trim().startsWith(`${key}=`))
    .join('\n');
  writeFileSync(file, `${kept ? `${kept}\n` : ''}${key}=${value}\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
}
