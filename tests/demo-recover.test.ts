// Recovery of the demo escrows (decision 0034) on the SolidCash mock network: three escrows staged with demo keys made
// for this run (written to a temporary JSON key file), one small (its net is negative), one large and one already
// released. Broadcasts go through the spending gate and a temporary ledger; nothing touches the network.
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { binToHex, encodePrivateKeyWif, hexToBin, secp256k1 } from '@bitauth/libauth';
import type { Artifact, NetworkProvider } from '@solidcash/solidcash';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { main, parseRecoverArgs, recordedDemoEscrows } from '../scripts/demo-recover.js';
import { mockNet, type Net } from '../scripts/demo-nets.js';
import { readLedger } from '../src/budget/ledger.js';
import { loadConfig, type JaminConfig } from '../src/config.js';
import { DEMO_ROLES, bchTradeFee, demoKeys, type DemoConfig, type DemoRole } from '../src/demo/config.js';
import { attachDemo, demoStatus, releaseDemo, type DemoParties } from '../src/demo/escrow.js';
import { stageDemo, type StageTerms } from '../src/demo/stage.js';
import { EXIT } from '../src/wallet/sweep.js';

const cfg = loadConfig();
const artifact = JSON.parse(readFileSync('artifacts/solidcash/JaminEscrow.json', 'utf8')) as Artifact;
const base = JSON.parse(readFileSync('config/demo.json', 'utf8')) as DemoConfig;
const UNTIL = '2030-01-01T00:00:00Z';
const AFTER = new Date('2030-01-01T00:00:01Z');
const BEFORE = new Date('2029-12-31T23:59:59Z');
const TXID = /^[0-9a-f]{64}$/;
const SMALL = 5_000;
const LARGE = 60_000;

function newKeyHex(): string {
  for (;;) {
    const k = randomBytes(32);
    if (secp256k1.validatePrivateKey(k)) return binToHex(k);
  }
}

let dir = '';
let keyFile = '';
let ledgerFile = '';
let net: Net;
let parties: DemoParties;
let hex = {} as Record<DemoRole, string>;
const escrow = { small: '', large: '', released: '' };
/** Every line any run printed, checked at the end for keys. */
const printed: string[] = [];

interface Run { rc: number; out: string[]; err: string[]; connects: number; sent: number }

async function recoverOn(argv: string[], opts: { now?: Date; cfg?: JaminConfig } = {}): Promise<Run> {
  const mock = net.provider as NetworkProvider & Record<string, unknown>;
  const sends = (['sendRawTransaction', 'sendPreparedTransaction'] as const)
    .filter((m) => typeof mock[m] === 'function').map((m) => vi.spyOn(mock, m as 'sendRawTransaction'));
  const run: Run = { rc: -1, out: [], err: [], connects: 0, sent: 0 };
  run.rc = await main(argv, {
    cfg: opts.cfg ?? cfg, artifact, restageUntil: UNTIL, prefix: 'bchtest', ledgerFile,
    known: () => [escrow.small, escrow.large, escrow.released], now: () => opts.now ?? AFTER,
    out: (l) => run.out.push(l), err: (l) => run.err.push(l),
    connect: () => { run.connects += 1; return Promise.resolve({ provider: net.provider, close: () => Promise.resolve() }); },
  });
  run.sent = sends.reduce((a, s) => a + s.mock.calls.length, 0);
  for (const s of sends) s.mockRestore();
  printed.push(...run.out, ...run.err);
  return run;
}

const status = async (a: string): Promise<string> => demoStatus(await attachDemo(net.provider, artifact, parties, a));
const sellerSats = async (): Promise<bigint> => (await net.provider.getUtxos(parties.keys.seller.address))
  .filter((u) => !u.token).reduce((a, u) => a + u.satoshis, 0n);
const args = (...more: string[]): string[] => ['--key-file', keyFile, ...more];

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'jamin-demo-recover-'));
  hex = Object.fromEntries(DEMO_ROLES.map((r) => [r, newKeyHex()])) as Record<DemoRole, string>;
  keyFile = join(dir, 'demo.json');
  writeFileSync(keyFile, JSON.stringify({ label: 'test', keys: hex }), { mode: 0o600 });
  ledgerFile = join(dir, 'ledger.json');
  net = await mockNet();
  const demo: DemoConfig = { ...base, keys: hex, maxSats: 1_000_000 };
  parties = { keys: demoKeys(demo, net.prefix), feeRecipientPkh: hexToBin(cfg.walletTrade.feeRecipientPkh) };
  const e = cfg.escrow;
  const terms: StageTerms = { feeBps: BigInt(e.feeBps), disputeFee: BigInt(e.disputeFeeSats),
    waitSeconds: BigInt(e.sellerWaitingTimeSeconds), reserve: BigInt(e.containerReserveSats), feeRate: 1 };
  const stage = async (sats: number): Promise<string> => (await stageDemo(net.provider, artifact,
    { ...demo, escrowSats: sats, sellerCoinSats: demo.sellerCoinSats + sats }, parties, terms, net.pay, net.returnAddress)).address;
  escrow.small = await stage(SMALL);
  escrow.large = await stage(LARGE);
  escrow.released = await stage(SMALL);
  await releaseDemo(net.provider, artifact, parties, escrow.released, false);
  // A cancel of this contract costs about 7,800 sat at 1 sat/byte; the seller's leftover fee coins are fewer.
  await net.pay(parties.keys.seller.address, [10_000n, 10_000n, 10_000n]);
}, 600_000);
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

describe('demo escrow recovery on the mock network', { timeout: 300_000 }, () => {
  it('dry run: reports every escrow, sends nothing, leaves them paid and the ledger untouched', async () => {
    vi.stubEnv('JAMIN_HIDUP', '');
    const r = await recoverOn(args('--cuba'));
    expect(r.rc, r.err.join('\n')).toBe(EXIT.ok);
    expect(r.sent).toBe(0);
    const text = r.out.join('\n');
    for (const a of [escrow.small, escrow.large]) expect(text).toMatch(new RegExp(`escrow ${a} paid: buyerCancel \\d+ bytes`));
    expect(text).toContain(`escrow ${escrow.released} released: done, skipped`);
    expect(text).toMatch(/net -\d+ sat; a live run refuses it without --accept-loss/);
    expect(text).toMatch(/locked [1-9]\d* sat \(data NFT and reserve; -?\d+ sat of it added by the cancel\)/);
    expect(r.out.at(-1)).toBe('dry run: no broadcast, ledger untouched');
    expect(r.out.some((l) => TXID.test(l))).toBe(false);
    expect(await status(escrow.small)).toBe('paid');
    expect(await status(escrow.large)).toBe('paid');
    expect(existsSync(ledgerFile)).toBe(false);
  });

  it('live without JAMIN_HIDUP=1: refused before the key file is read or the network opens', async () => {
    vi.stubEnv('JAMIN_HIDUP', '');
    const r = await recoverOn(['--key-file', join(dir, 'missing.json')]);
    expect(r.rc, r.err.join('\n')).toBe(EXIT.refused);
    expect(r.err.join('\n')).toMatch(/set JAMIN_HIDUP=1/);
    expect(r.connects).toBe(0);
  });

  it('live before pool.restageUntil: refused before the network opens', async () => {
    vi.stubEnv('JAMIN_HIDUP', '1');
    const r = await recoverOn(args(), { now: BEFORE });
    expect(r.rc, r.err.join('\n')).toBe(EXIT.refused);
    expect(r.err.join('\n')).toContain(`the demo runs until ${UNTIL}`);
    expect(r.connects).toBe(0);
  });

  it('live with a server outside mainnet.broadcastHosts, or a malformed escrow: refused', async () => {
    vi.stubEnv('JAMIN_HIDUP', '1');
    const host = await recoverOn(args(), { cfg: { ...cfg, mainnet: { ...cfg.mainnet, broadcastHosts: [] } } });
    expect(host.rc).toBe(EXIT.refused);
    expect(host.err.join('\n')).toMatch(/is not in mainnet\.broadcastHosts/);
    const bad = await recoverOn(args('--escrow', 'bitcoincash:qqq', '--dry-run'));
    expect(bad.rc).toBe(EXIT.refused);
    expect(host.connects + bad.connects).toBe(0);
  });

  it('refuses a key file that is not JSON without quoting it', async () => {
    const broken = join(dir, 'broken.json');
    writeFileSync(broken, `{"keys": {"seller": "${hex.seller}"`);
    const r = await recoverOn(['--key-file', broken, '--dry-run']);
    expect(r.rc, r.err.join('\n')).toBe(EXIT.refused);
    expect(r.err).toEqual(['refused: the demo key file is not valid JSON']);
  });

  it('live: refuses an escrow whose net is not positive (exit 3), with no broadcast', async () => {
    vi.stubEnv('JAMIN_HIDUP', '1');
    const r = await recoverOn(args('--escrow', escrow.small));
    expect(r.rc, r.err.join('\n')).toBe(EXIT.nothing);
    expect(r.out).toEqual([]);
    expect(r.sent).toBe(0);
    expect(r.err.join('\n')).toMatch(/not worth recovering \(net -\d+ sat\)/);
    expect(await status(escrow.small)).toBe('paid');
  });

  it('live after restageUntil: one txid, cancelledByBuyer, the seller key gains amount and fee less the network fee', async () => {
    vi.stubEnv('JAMIN_HIDUP', '1');
    const before = await sellerSats();
    const r = await recoverOn(args('--escrow', escrow.large));
    expect(r.rc, r.err.join('\n')).toBe(EXIT.ok);
    expect(r.out).toHaveLength(1);
    expect(r.out[0]).toMatch(TXID);
    expect(await status(escrow.large)).toBe('cancelledByBuyer');
    const line = r.err.find((l) => l.startsWith(`escrow ${escrow.large}`)) ?? '';
    const n = (k: string): bigint => BigInt(new RegExp(`${k} (-?\\d+) sat`).exec(line)?.[1] ?? 'x');
    const amount = BigInt(LARGE);
    expect(n('recovered')).toBe(amount + bchTradeFee(amount, BigInt(cfg.escrow.feeBps)));
    const added = BigInt(/; (\d+) sat of it added by the cancel/.exec(line)?.[1] ?? 'x');
    expect(n('net')).toBe(n('recovered') - n('fee') - added);
    expect(await sellerSats() - before).toBe(n('net'));
    const ledger = readLedger(ledgerFile);
    expect(ledger.entries.map((x) => [x.txid, x.spentSats])).toEqual([[r.out[0], 0]]);
  });

  it('live with --accept-loss sends the losing cancel; then nothing is open (exit 3)', async () => {
    vi.stubEnv('JAMIN_HIDUP', '1');
    const r = await recoverOn(args('--accept-loss'));
    expect(r.rc, r.err.join('\n')).toBe(EXIT.ok);
    expect(r.out).toHaveLength(1);
    expect(r.out[0]).toMatch(TXID);
    expect(r.err.join('\n')).toContain(`escrow ${escrow.large} cancelledByBuyer: done, skipped`);
    expect(await status(escrow.small)).toBe('cancelledByBuyer');
    const again = await recoverOn(args('--dry-run'));
    expect(again.rc).toBe(EXIT.nothing);
    expect(again.err).toContain('nothing to recover: no demo escrow is open');
  });

  it('never prints a demo key, as hex or WIF', () => {
    const text = printed.join('\n');
    expect(printed.length).toBeGreaterThan(10);
    for (const h of Object.values(hex)) {
      expect(text).not.toContain(h);
      expect(text).not.toContain(encodePrivateKeyWif(hexToBin(h), 'mainnet'));
      expect(text).not.toContain(encodePrivateKeyWif(hexToBin(h), 'testnet'));
    }
  });
});

describe('demo-recover arguments', () => {
  it('needs --key-file, takes --escrow more than once and --cuba for --dry-run', () => {
    expect(parseRecoverArgs([])).toMatch(/^refused: missing --key-file/);
    expect(parseRecoverArgs(['--key-file', 'k', '--bogus'])).toMatch(/^refused: /);
    expect(parseRecoverArgs(['--key-file', 'k', '--escrow', 'a', '--escrow', 'b', '--cuba', '--accept-loss']))
      .toEqual({ keyFile: 'k', escrows: ['a', 'b'], dryRun: true, acceptLoss: true });
  });

  it('lists the demo escrows of the mainnet record, then those only the pool ledger holds, each once', () => {
    const root = mkdtempSync(join(tmpdir(), 'jamin-demo-recover-list-'));
    try {
      mkdirSync(join(root, 'examples'));
      mkdirSync(join(root, 'state'));
      const row = (address: string, demo: boolean): object => ({ branch: 'P', asset: 'BCH', address, demo, steps: [] });
      writeFileSync(join(root, 'examples/mainnet.json'),
        JSON.stringify({ network: 'mainnet', escrows: [row('a', true), row('trade', false), row('b', true)] }));
      writeFileSync(join(root, 'state/demo-pool.json'), JSON.stringify({ escrows: [{ address: 'b' }, { address: 'c' }] }));
      expect(recordedDemoEscrows(root, 'examples/mainnet.json')).toEqual(['a', 'b', 'c']);
      expect(recordedDemoEscrows(join(root, 'none'), 'examples/mainnet.json')).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
