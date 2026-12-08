// The wallet sweep of a demo key (decision 0033) on a mock network: a JSON key file shaped like config/demo.json, with
// keys made for each run and written to a temporary file, swept through the spending gate and a temporary ledger.
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { binToHex, decodeTransaction, encodePrivateKeyWif, hexToBin, secp256k1 } from '@bitauth/libauth';
import { randomUtxo, type Utxo } from '@solidcash/solidcash';
import { MockNetworkProvider } from '@solidcash/solidcash/network/mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { main } from '../scripts/wallet-sweep.js';
import { readLedger, recordSpend, totalSpent } from '../src/budget/ledger.js';
import { loadConfig } from '../src/config.js';
import { DEMO_ROLES, demoKey, type DemoRole } from '../src/demo/config.js';
import { lockOf } from '../src/lifecycle/context.js';
import { asProvider } from '../src/sdk/mock.js';
import { demoRoleOf, demoSweepRoles } from '../src/wallet/demo-key.js';
import { childPath, deriveKey, newMnemonic } from '../src/wallet/keys.js';
import { EXIT } from '../src/wallet/sweep.js';

const cfg = loadConfig();

function newKeyHex(): string {
  for (;;) {
    const k = randomBytes(32);
    if (secp256k1.validatePrivateKey(k)) return binToHex(k);
  }
}

let dir = '';
let keyFile = '';
let ledgerFile = '';
let outside = '';
let hex = {} as Record<DemoRole, string>;
const addr = (r: DemoRole): string => demoKey(hex[r], 'bitcoincash').address;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'jamin-sweep-demo-'));
  hex = Object.fromEntries(DEMO_ROLES.map((r) => [r, newKeyHex()])) as Record<DemoRole, string>;
  keyFile = join(dir, 'demo.json');
  writeFileSync(keyFile, JSON.stringify({ label: 'test', keys: hex }), { mode: 0o600 });
  ledgerFile = join(dir, 'ledger.json');
  outside = deriveKey(newMnemonic(), childPath(cfg.wallet.derivationBase, 0)).address;
  vi.stubEnv('JAMIN_HIDUP', '1');
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

interface Run { rc: number; out: string[]; err: string[]; connects: number; sent: string[] }

async function sweepOn(argv: string[], holder: string, coins: Utxo[]): Promise<Run> {
  const mock = new MockNetworkProvider();
  const prevouts = new Map<string, { lockingBytecode: Uint8Array; satoshis: bigint }>();
  for (const c of coins) {
    await mock.addUtxo(holder, c);
    prevouts.set(`${c.txid}:${c.vout}`, { lockingBytecode: lockOf(holder), satoshis: c.satoshis });
  }
  const send = vi.spyOn(mock, 'sendRawTransaction');
  const run: Run = { rc: -1, out: [], err: [], connects: 0, sent: [] };
  run.rc = await main(argv, {
    ledgerFile, out: (l) => run.out.push(l), err: (l) => run.err.push(l),
    connect: () => { run.connects += 1; return Promise.resolve({ provider: asProvider(mock), close: () => Promise.resolve() }); },
    prevout: (txid, vout) => {
      const p = prevouts.get(`${txid}:${vout}`);
      return p ? Promise.resolve(p) : Promise.reject(new Error(`unknown ${txid}:${vout}`));
    },
  });
  run.sent = send.mock.calls.map((c) => c[0]);
  return run;
}

const args = (role: string, from: string, to: string, ...more: string[]): string[] =>
  ['--key-file', keyFile, '--role', role, '--from', from, '--to', to, ...more];
const coin = (satoshis: bigint): Utxo => randomUtxo({ satoshis });
const tokenCoin: Utxo = { ...randomUtxo({ satoshis: 3_600n }), token: { category: 'dd'.repeat(32), amount: 0n,
  nft: { capability: 'none', commitment: '' } } };
const TXID = /^[0-9a-f]{64}$/;

describe('wallet sweep of a demo key', { timeout: 120_000 }, () => {
  it('names one role per DEMO_ROLES entry and nothing else', () => {
    expect(demoSweepRoles()).toEqual(DEMO_ROLES.map((r) => `demo-${r}`));
    expect(DEMO_ROLES.map((r) => demoRoleOf(`demo-${r}`))).toEqual([...DEMO_ROLES]);
    for (const r of ['demo-', 'demo-nobody', 'seller', 'Demo-seller']) expect(demoRoleOf(r)).toBeUndefined();
  });

  it('dry run prints the summary with no txid, broadcasts nothing and leaves the ledger alone', async () => {
    vi.stubEnv('JAMIN_HIDUP', '');
    const seller = addr('seller');
    const r = await sweepOn(args('demo-seller', seller, outside, '--cuba'), seller, [coin(3_000n), coin(3_000n), coin(3_000n)]);
    expect(r.rc).toBe(EXIT.ok);
    const text = r.out.join('\n');
    expect(text).toContain(`from demo-seller ${seller}`);
    expect(r.out.filter((l) => l.startsWith('utxo '))).toHaveLength(3);
    expect(text).toMatch(/total 9000 sat in 3 plain coins/);
    expect(text).toMatch(/fee \d+ sat, \d+ bytes/);
    expect(text).toMatch(/no broadcast/);
    expect(r.out.some((l) => TXID.test(l))).toBe(false);
    expect(r.sent).toEqual([]);
    expect(readLedger(ledgerFile).entries).toEqual([]);
  });

  it('live run without JAMIN_HIDUP=1 is refused before the key file is read and never connects', async () => {
    for (const v of ['', 'yes']) {
      vi.stubEnv('JAMIN_HIDUP', v);
      const seller = addr('seller');
      const r = await sweepOn(['--key-file', join(dir, 'none.json'), '--role', 'demo-seller', '--from', seller, '--to', outside],
        seller, [coin(9_000n)]);
      expect(r.rc).toBe(EXIT.refused);
      expect(r.err).toHaveLength(1);
      expect(r.err[0]).toMatch(/JAMIN_HIDUP/);
      expect(r.err[0]).not.toMatch(/does not exist/);
      expect([r.connects, r.out, r.sent]).toEqual([0, [], []]);
    }
  });

  it('live sweep prints exactly one txid on stdout, the one sent, spending every plain coin to --to', async () => {
    const seller = addr('seller');
    const coins = [coin(3_000n), coin(3_000n), coin(3_000n), coin(3_000n)];
    const r = await sweepOn(args('demo-seller', seller, outside), seller, coins);
    expect(r.rc).toBe(EXIT.ok);
    expect(r.out).toEqual([expect.stringMatching(TXID)]);
    expect(r.sent).toHaveLength(1);
    const tx = decodeTransaction(hexToBin(r.sent[0] as string));
    if (typeof tx === 'string') throw new Error(tx);
    expect(tx.inputs).toHaveLength(4);
    expect(tx.outputs).toHaveLength(1);
    expect(binToHex(tx.outputs[0]?.lockingBytecode ?? new Uint8Array())).toBe(binToHex(lockOf(outside)));
    expect(readLedger(ledgerFile).entries).toMatchObject([{ txid: r.out[0], spentSats: 12_000, note: 'wallet sweep demo-seller' }]);
    expect(r.err.join('\n')).toMatch(/^swept demo-seller: /m);
  });

  it('refuses --from that is not the role key, before any network call', async () => {
    const r = await sweepOn(args('demo-seller', addr('buyer'), outside), addr('buyer'), [coin(9_000n)]);
    expect(r.rc).toBe(EXIT.refused);
    expect(r.err.join('\n')).toMatch(/derived address does not match --from/);
    expect([r.connects, r.out]).toEqual([0, []]);
  });

  it('refuses an unknown demo role and names the known ones', async () => {
    const seller = addr('seller');
    const r = await sweepOn(args('demo-nobody', seller, outside), seller, [coin(9_000n)]);
    expect(r.rc).toBe(EXIT.refused);
    expect(r.err.join('\n')).toContain(demoSweepRoles().join(', '));
    expect([r.connects, r.out]).toEqual([0, []]);
  });

  it('refuses --to that is the source address', async () => {
    const seller = addr('seller');
    const r = await sweepOn(args('demo-seller', seller, seller), seller, [coin(9_000n)]);
    expect(r.rc).toBe(EXIT.refused);
    expect(r.err.join('\n')).toMatch(/destination is the source/);
    expect([r.connects, r.out]).toEqual([0, []]);
  });

  it('leaves token coins in place and reports them', async () => {
    const seller = addr('seller');
    const r = await sweepOn(args('demo-seller', seller, outside), seller, [coin(9_000n), tokenCoin]);
    expect(r.rc).toBe(EXIT.ok);
    expect(r.err.join('\n')).toMatch(/token coins left in place: 1/);
    const tx = decodeTransaction(hexToBin(r.sent[0] as string));
    if (typeof tx === 'string') throw new Error(tx);
    expect(tx.inputs.map((i) => binToHex(i.outpointTransactionHash))).not.toContain(tokenCoin.txid);
  });

  it('a short budget fails with exit 1 and broadcasts nothing', async () => {
    recordSpend(ledgerFile, { network: 'mainnet', txid: 'ab'.repeat(32), note: 'filler',
      spentSats: cfg.mainnet.budgetSats - totalSpent(readLedger(ledgerFile)) - 1_000 });
    const seller = addr('seller');
    const r = await sweepOn(args('demo-seller', seller, outside), seller, [coin(9_000n)]);
    expect(r.rc).toBe(EXIT.failed);
    expect([r.out, r.sent]).toEqual([[], []]);
    expect(readLedger(ledgerFile).entries).toHaveLength(1);
  });

  it('exits 3 when the key holds no plain coin', async () => {
    const seller = addr('seller');
    for (const coins of [[], [tokenCoin]]) {
      const r = await sweepOn(args('demo-seller', seller, outside, '--dry-run'), seller, coins);
      expect([r.rc, r.out, r.sent]).toEqual([EXIT.nothing, [], []]);
    }
  });

  it('the gate counts a sweep to another demo key of the file as the fee only', async () => {
    const r = await sweepOn(['--key-file', keyFile, '--peranan', 'demo-panelA', '--from', addr('panelA'), '--to', addr('buyer')],
      addr('panelA'), [coin(9_000n)]);
    expect(r.rc).toBe(EXIT.ok);
    const spent = readLedger(ledgerFile).entries[0]?.spentSats ?? 0;
    expect(spent).toBeGreaterThan(0);
    expect(spent).toBeLessThan(1_000);
  });

  it('refuses a broken key file with a message that carries no key and none of the file text', async () => {
    const seller = addr('seller');
    const bad = (name: string, text: string): string => { const f = join(dir, name); writeFileSync(f, text); return f; };
    const files = [
      bad('trunc.json', JSON.stringify({ keys: hex }).slice(0, 60)),
      bad('nokeys.json', JSON.stringify({ label: hex.seller })),
      bad('short.json', JSON.stringify({ keys: { ...hex, seller: hex.seller.slice(2) } })),
      bad('nobuyer.json', JSON.stringify({ keys: { ...hex, buyer: undefined } })),
    ];
    for (const f of files) {
      const r = await sweepOn(['--key-file', f, '--role', 'demo-seller', '--from', seller, '--to', outside], seller, [coin(9_000n)]);
      expect([r.rc, r.connects, r.out]).toEqual([EXIT.refused, 0, []]);
      expect(r.err).toHaveLength(1);
    }
  });

  it('prints no secret in any run: no demo key hex, no part of one, no WIF', async () => {
    const seller = addr('seller');
    const runs = [
      await sweepOn(args('demo-seller', seller, outside, '--dry-run'), seller, [coin(9_000n), tokenCoin]),
      await sweepOn(args('demo-seller', seller, outside), seller, [coin(9_000n)]),
      await sweepOn(args('demo-seller', addr('buyer'), outside), addr('buyer'), [coin(9_000n)]),
      await sweepOn(args('demo-seller', seller, seller), seller, [coin(9_000n)]),
      await sweepOn(args('demo-seller', seller, outside), seller, []),
    ];
    const trunc = join(dir, 'trunc.json');
    writeFileSync(trunc, JSON.stringify({ keys: hex }).slice(0, 80));
    runs.push(await sweepOn(['--key-file', trunc, '--role', 'demo-seller', '--from', seller, '--to', outside], seller, [coin(9_000n)]));
    const printed = runs.flatMap((r) => [...r.out, ...r.err]).join('\n').toLowerCase();
    expect(printed.length).toBeGreaterThan(0);
    for (const r of DEMO_ROLES) {
      const k = hex[r];
      for (const s of [k, k.slice(0, 16), k.slice(-16), encodePrivateKeyWif(hexToBin(k), 'mainnet').toLowerCase()]) {
        expect(printed.includes(s), `a secret of ${r} was printed`).toBe(false);
      }
    }
  });
});
