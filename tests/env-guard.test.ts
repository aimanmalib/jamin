// The two switches in front of the wallet key (decision 0032). `node:fs` is mocked for the repository key file only, so
// these tests never open the real `.env`, even when a guard line is deleted: that path answers with a canary line and
// every read of it is counted. Other paths go to the real file system.
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { repoRoot } from '../src/config.js';

const KEY = 'JAMIN_TEST_MNEMONIC';
const CANARY = 'canary-not-a-phrase';
const REPO_ENV = join(repoRoot, '.env');
const reads = vi.hoisted(() => ({ count: 0 }));

vi.mock('node:fs', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs')>();
  const { join: j } = await import('node:path');
  const { repoRoot: root } = await import('../src/config.js');
  const env = j(root, '.env');
  const line = ['JAMIN_TEST_MNEMONIC', 'canary-not-a-phrase'].join('=');
  return {
    ...real,
    existsSync: (p: string) => (p === env ? true : real.existsSync(p)),
    realpathSync: (p: string) => (p === env ? env : real.realpathSync(p)),
    readFileSync: (p: string, ...rest: unknown[]) => {
      if (p === env) { reads.count += 1; return `${line}\n`; }
      return (real.readFileSync as (...a: unknown[]) => unknown)(p, ...rest);
    },
  };
});

const m = await import('../src/wallet/env-file.js');

beforeEach(() => { reads.count = 0; });
afterEach(() => { vi.unstubAllEnvs(); });

describe('wallet key switches', () => {
  it('the test config sets JAMIN_KERING in this process', () => {
    expect(process.env.JAMIN_KERING).toBe('1');
    expect(m.DRY_ENV).toBe('JAMIN_KERING');
    expect(m.LIVE_ENV).toBe('JAMIN_HIDUP');
  });

  it('both vitest configs set JAMIN_KERING on a line of its own', async () => {
    const { readFileSync } = await vi.importActual<typeof import('node:fs')>('node:fs');
    for (const name of ['vitest.config.ts', 'vitest.solidhat.config.ts']) {
      const lines = readFileSync(join(repoRoot, name), 'utf8').split('\n').map((l) => l.trim());
      expect(lines, name).toContain("JAMIN_KERING: '1',");
    }
  });

  it('JAMIN_KERING refuses a live read even with JAMIN_HIDUP=1, before the file is read', () => {
    vi.stubEnv(m.LIVE_ENV, '1');
    expect(() => m.readEnvValue(REPO_ENV, KEY, 'live')).toThrow(m.WalletKeyRefused);
    expect(reads.count).toBe(0);
  });

  it('JAMIN_KERING refuses a dry read of the repo key file too', () => {
    expect(() => m.readEnvValue(REPO_ENV, KEY, 'dry')).toThrow(/JAMIN_KERING/);
    expect(reads.count).toBe(0);
  });

  it('without JAMIN_KERING a live read needs JAMIN_HIDUP=1', () => {
    vi.stubEnv(m.DRY_ENV, '');
    vi.stubEnv(m.LIVE_ENV, '');
    expect(() => m.readEnvValue(REPO_ENV, KEY, 'live')).toThrow(/set JAMIN_HIDUP=1/);
    vi.stubEnv(m.LIVE_ENV, 'true');
    expect(() => m.readEnvValue(REPO_ENV, KEY, 'live')).toThrow(m.WalletKeyRefused);
    expect(reads.count).toBe(0);
  });

  it('the switches are not a refuse-all: JAMIN_HIDUP=1 reads live, and a dry read needs no switch', () => {
    vi.stubEnv(m.DRY_ENV, '');
    vi.stubEnv(m.LIVE_ENV, '1');
    expect(m.readEnvValue(REPO_ENV, KEY, 'live')).toBe(CANARY);
    vi.stubEnv(m.LIVE_ENV, '');
    expect(m.readEnvValue(REPO_ENV, KEY, 'dry')).toBe(CANARY);
    expect(reads.count).toBe(2);
  });

  it('walletPhrase checks before the process env: a phrase there is refused without JAMIN_HIDUP', () => {
    vi.stubEnv(m.DRY_ENV, '');
    vi.stubEnv(m.LIVE_ENV, '');
    vi.stubEnv(KEY, 'process-env-canary');
    expect(() => m.walletPhrase(REPO_ENV, KEY, 'live', 'a test')).toThrow(/a test broadcasts on mainnet/);
    vi.stubEnv(m.LIVE_ENV, '1');
    expect(m.walletPhrase(REPO_ENV, KEY, 'live', 'a test')).toBe('process-env-canary');
    vi.stubEnv(m.DRY_ENV, '1');
    expect(() => m.walletPhrase(REPO_ENV, KEY, 'dry', 'a test')).toThrow(m.WalletKeyRefused);
    expect(reads.count).toBe(0);
  });

  it('requireLive checks JAMIN_HIDUP only', () => {
    vi.stubEnv(m.LIVE_ENV, '');
    expect(() => { m.requireLive('a sweep'); }).toThrow(/set JAMIN_HIDUP=1/);
    vi.stubEnv(m.LIVE_ENV, '1');
    expect(() => { m.requireLive('a sweep'); }).not.toThrow();
  });
});

describe('repo key files', () => {
  let dir = '';
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'jamin-guard-')); });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  it('a key file outside the repo is read as before under JAMIN_KERING', () => {
    const file = join(dir, '.env');
    writeFileSync(file, `${['OTHER_VALUE', 'outside'].join('=')}\n`);
    expect(m.isRepoKeyFile(file)).toBe(false);
    expect(m.readEnvValue(file, 'OTHER_VALUE', 'live')).toBe('outside');
  });

  it('.env and .env.* in the repo are key files, .env.example and other names are not', () => {
    expect(m.isRepoKeyFile(REPO_ENV)).toBe(true);
    expect(m.isRepoKeyFile(join(repoRoot, '.env.local'))).toBe(true);
    expect(m.isRepoKeyFile(join(repoRoot, '.env.example'))).toBe(false);
    expect(m.isRepoKeyFile(join(repoRoot, 'package.json'))).toBe(false);
    expect(m.isRepoKeyFile(repoRoot)).toBe(false);
  });

  it('a symlink to the repo key file is a key file', () => {
    const link = join(dir, 'keys');
    symlinkSync(REPO_ENV, link);
    expect(m.isRepoKeyFile(link)).toBe(true);
    expect(() => m.readEnvValue(link, KEY, 'dry')).toThrow(m.WalletKeyRefused);
  });
});
