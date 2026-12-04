// The two switches in front of the wallet key (decision 0032). The repository root is mocked to a temporary folder
// holding a canary key file, so these tests never name the real `.env`: with a mock or a guard line deleted they turn
// red, and the most they can read is the canary. `node:fs` is wrapped only to count reads of the canary file.
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const KEY = 'JAMIN_TEST_MNEMONIC';
const CANARY = 'canary-not-a-phrase';
const REAL_ROOT = fileURLToPath(new URL('..', import.meta.url));
const box = await vi.hoisted(async () => {
  const fs = await vi.importActual<typeof import('node:fs')>('node:fs');
  const { join: j } = await import('node:path');
  const { tmpdir: t } = await import('node:os');
  const root = fs.mkdtempSync(j(t(), 'jamin-guard-root-'));
  const env = j(root, '.env');
  fs.writeFileSync(env, `${['JAMIN_TEST_MNEMONIC', 'canary-not-a-phrase'].join('=')}\n`);
  return { root, env, reads: 0 };
});
const ROOT = box.root;
const ENV = box.env;

vi.mock('../src/config.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/config.js')>()),
  repoRoot: box.root,
}));

vi.mock('node:fs', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs')>();
  return {
    ...real,
    readFileSync: (p: string, ...rest: unknown[]) => {
      if (p === box.env) box.reads += 1;
      return (real.readFileSync as (...a: unknown[]) => unknown)(p, ...rest);
    },
  };
});

const m = await import('../src/wallet/env-file.js');
const reads = { get count() { return box.reads; } };

beforeAll(() => {
  // Stop before any switch is cleared unless the module under test sees the temporary root.
  if (!m.isRepoKeyFile(ENV) || m.isRepoKeyFile(join(REAL_ROOT, '.env'))) {
    throw new Error('the repository root is not mocked: refusing to run the switch tests');
  }
});
afterAll(() => { rmSync(ROOT, { recursive: true, force: true }); });
beforeEach(() => { box.reads = 0; });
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
      const lines = readFileSync(join(REAL_ROOT, name), 'utf8').split('\n').map((l) => l.trim());
      expect(lines, name).toContain("JAMIN_KERING: '1',");
    }
  });

  it('JAMIN_KERING refuses a live read even with JAMIN_HIDUP=1, before the file is read', () => {
    vi.stubEnv(m.LIVE_ENV, '1');
    expect(() => m.readEnvValue(ENV, KEY, 'live')).toThrow(m.WalletKeyRefused);
    expect(reads.count).toBe(0);
  });

  it('JAMIN_KERING refuses a dry read of the repo key file too', () => {
    expect(() => m.readEnvValue(ENV, KEY, 'dry')).toThrow(/JAMIN_KERING/);
    expect(reads.count).toBe(0);
  });

  it('without JAMIN_KERING a live read needs JAMIN_HIDUP=1', () => {
    vi.stubEnv(m.DRY_ENV, '');
    vi.stubEnv(m.LIVE_ENV, '');
    expect(() => m.readEnvValue(ENV, KEY, 'live')).toThrow(/set JAMIN_HIDUP=1/);
    vi.stubEnv(m.LIVE_ENV, 'true');
    expect(() => m.readEnvValue(ENV, KEY, 'live')).toThrow(m.WalletKeyRefused);
    expect(reads.count).toBe(0);
  });

  it('the switches are not a refuse-all: JAMIN_HIDUP=1 reads live, and a dry read needs no switch', () => {
    vi.stubEnv(m.DRY_ENV, '');
    vi.stubEnv(m.LIVE_ENV, '1');
    expect(m.readEnvValue(ENV, KEY, 'live') === CANARY).toBe(true);
    vi.stubEnv(m.LIVE_ENV, '');
    expect(m.readEnvValue(ENV, KEY, 'dry') === CANARY).toBe(true);
    expect(reads.count).toBe(2);
  });

  it('walletPhrase checks before the process env: a phrase there is refused without JAMIN_HIDUP', () => {
    vi.stubEnv(m.DRY_ENV, '');
    vi.stubEnv(m.LIVE_ENV, '');
    vi.stubEnv(KEY, 'process-env-canary');
    expect(() => m.walletPhrase(ENV, KEY, 'live', 'a test')).toThrow(/a test broadcasts on mainnet/);
    vi.stubEnv(m.LIVE_ENV, '1');
    expect(m.walletPhrase(ENV, KEY, 'live', 'a test') === 'process-env-canary').toBe(true);
    vi.stubEnv(m.DRY_ENV, '1');
    expect(() => m.walletPhrase(ENV, KEY, 'dry', 'a test')).toThrow(m.WalletKeyRefused);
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
    expect(m.readEnvValue(file, 'OTHER_VALUE', 'live') === 'outside').toBe(true);
  });

  it('.env and .env.* in the repo are key files, .env.example and other names are not', () => {
    expect(m.isRepoKeyFile(ENV)).toBe(true);
    expect(m.isRepoKeyFile(join(ROOT, '.env.local'))).toBe(true);
    expect(m.isRepoKeyFile(join(ROOT, '.env.example'))).toBe(false);
    expect(m.isRepoKeyFile(join(ROOT, 'package.json'))).toBe(false);
    expect(m.isRepoKeyFile(ROOT)).toBe(false);
  });

  it('a symlink to the repo key file is a key file', () => {
    const link = join(dir, 'keys');
    symlinkSync(ENV, link);
    expect(m.isRepoKeyFile(link)).toBe(true);
    expect(() => m.readEnvValue(link, KEY, 'dry')).toThrow(m.WalletKeyRefused);
  });
});
