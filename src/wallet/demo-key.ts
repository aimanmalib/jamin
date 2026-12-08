// Reads one demo key for the wallet sweep (decision 0033). The key file is a JSON file shaped like config/demo.json; the
// role `demo-<r>` names `keys.<r>` for every r in DEMO_ROLES. The keys are hex and public on purpose (decision 0020),
// yet nothing here puts a key, or the file's text, into an error message: a parse error says only that the file is
// not valid JSON.
import { existsSync, readFileSync } from 'node:fs';
import { binToHex } from '@bitauth/libauth';
import { DEMO_ROLES, demoKey, type DemoKey, type DemoRole, type Prefix } from '../demo/config.js';
import { lockOf } from '../lifecycle/context.js';

/** Prefix of the sweep roles that name a demo key. */
export const DEMO_ROLE_PREFIX = 'demo-';

/** Sweep role names of the demo keys, one per DEMO_ROLES entry. */
export const demoSweepRoles = (): string[] => DEMO_ROLES.map((r) => `${DEMO_ROLE_PREFIX}${r}`);

/** The demo role a sweep role names, or undefined when it names none. */
export function demoRoleOf(role: string): DemoRole | undefined {
  if (!role.startsWith(DEMO_ROLE_PREFIX)) return undefined;
  const r = role.slice(DEMO_ROLE_PREFIX.length);
  return (DEMO_ROLES as readonly string[]).includes(r) ? (r as DemoRole) : undefined;
}

/** Thrown when the demo key file cannot give the key; the message never carries the file's text or a key. */
export class DemoKeyRefused extends Error {
  override name = 'DemoKeyRefused';
}

/** The `keys` object of the demo key file. */
function readKeys(file: string): Record<string, unknown> {
  if (!existsSync(file)) throw new DemoKeyRefused('the demo key file does not exist');
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw new DemoKeyRefused('the demo key file is not valid JSON');
  }
  const keys = (parsed as { keys?: unknown } | null)?.keys;
  if (typeof keys !== 'object' || keys === null || Array.isArray(keys)) {
    throw new DemoKeyRefused('the demo key file has no keys object');
  }
  return keys as Record<string, unknown>;
}

/** One demo key, checked with demoKey; the error names the role, not the value. */
function checked(keys: Record<string, unknown>, r: DemoRole, prefix: Prefix = 'bitcoincash'): DemoKey {
  const hex = keys[r];
  if (typeof hex !== 'string') throw new DemoKeyRefused(`the demo key file has no keys.${r} value`);
  try {
    return demoKey(hex, prefix);
  } catch {
    throw new DemoKeyRefused(`keys.${r} in the demo key file is not a valid demo key`);
  }
}

export interface DemoSweepKey {
  privateKey: Uint8Array;
  address: string;
  /** Locks of every demo key in the file, so the spending gate credits coins paid back to any of them. */
  locks: Set<string>;
}

/** The mainnet key of demo role `r` in `file`, with the locks of all the file's demo keys. */
export function readDemoKey(file: string, r: DemoRole): DemoSweepKey {
  const keys = readKeys(file);
  const own = checked(keys, r);
  const locks = new Set(DEMO_ROLES.map((x) => binToHex(lockOf(checked(keys, x).address))));
  return { privateKey: own.privateKey, address: own.address, locks };
}

/** Every demo key in `file` (the escrow recovery signs with two of them, decision 0034), with the locks of all five. */
export function readDemoKeys(file: string, prefix: Prefix): { keys: Record<DemoRole, DemoKey>; locks: Set<string> } {
  const raw = readKeys(file);
  const keys = Object.fromEntries(DEMO_ROLES.map((r) => [r, checked(raw, r, prefix)])) as Record<DemoRole, DemoKey>;
  return { keys, locks: new Set(DEMO_ROLES.map((r) => binToHex(lockOf(keys[r].address)))) };
}
