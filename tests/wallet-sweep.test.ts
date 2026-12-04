// The wallet sweep (decision 0030) on a mock network: one role address of a wallet whose phrase is made for each run
// and written to a temporary key file, swept to an outside address through the spending gate and a temporary ledger.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { binToHex, decodeTransaction, encodeCashAddress, encodePrivateKeyWif, hash160, hexToBin } from '@bitauth/libauth';
import { randomUtxo, type Utxo } from '@solidcash/solidcash';
import { MockNetworkProvider } from '@solidcash/solidcash/network/mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { main } from '../scripts/wallet-sweep.js';
import { readLedger, recordSpend, totalSpent } from '../src/budget/ledger.js';
import { loadConfig } from '../src/config.js';
import { lockOf } from '../src/lifecycle/context.js';
import { asProvider } from '../src/sdk/mock.js';
import { writeEnvValueOnce } from '../src/wallet/env-file.js';
import { DUST_SATS } from '../src/wallet/gather.js';
import { childPath, deriveKey, newMnemonic } from '../src/wallet/keys.js';
import { EXIT, THIRD_PARTY_ROLE } from '../src/wallet/sweep.js';

const cfg = loadConfig();
const keyOf = (phrase: string, role: string) =>
  deriveKey(phrase, childPath(cfg.wallet.derivationBase, (cfg.wallet.roles as Record<string, number>)[role] as number));

let dir = '';
let phrase = '';
let keyFile = '';
let ledgerFile = '';
let outside = '';
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'jamin-sweep-'));
  phrase = newMnemonic();
  keyFile = join(dir, 'keys');
  writeEnvValueOnce(keyFile, cfg.wallet.mnemonicEnv, phrase);
  ledgerFile = join(dir, 'ledger.json');
  outside = keyOf(newMnemonic(), 'seller').address;
  // The live cases below run as an operator would (decision 0032); the refusal without it has its own case.
  vi.stubEnv('JAMIN_HIDUP', '1');
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

/** What a run printed, the exit code, how often it connected, and the raw transactions the network was sent. */
interface Run { rc: number; out: string[]; err: string[]; connects: number; sent: string[] }

/** A mock network holding `coins` at `holder`, and a run of the command line against it. */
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
const tokenCoin: Utxo = { ...randomUtxo({ satoshis: 1_000n }), token: { category: 'cc'.repeat(32), amount: 7n } };

describe('wallet sweep', { timeout: 120_000 }, () => {
  it('refuses when the derived address does not match --from, before any network call', async () => {
    const buyer = keyOf(phrase, 'buyer').address;
    const r = await sweepOn(args('seller', buyer, outside), buyer, [coin(50_000n)]);
    expect(r.rc).toBe(EXIT.refused);
    expect(r.err.join('\n')).toMatch(/derived address does not match --from/);
    expect(r.connects).toBe(0);
    expect(r.out).toEqual([]);
    const missing = await sweepOn(['--key-file', join(dir, 'none'), '--role', 'buyer', '--from', buyer, '--to', outside],
      buyer, [coin(50_000n)]);
    expect([missing.rc, missing.connects, missing.out]).toEqual([EXIT.refused, 0, []]);
  });

  it('live run without JAMIN_HIDUP is refused before the key file is read and never connects', async () => {
    vi.stubEnv('JAMIN_HIDUP', '');
    const seller = keyOf(phrase, 'seller').address;
    const noFile = ['--key-file', join(dir, 'none'), '--role', 'seller', '--from', seller, '--to', outside];
    const r = await sweepOn(noFile, seller, [coin(50_000n)]);
    expect(r.rc).toBe(EXIT.refused);
    expect(r.err).toHaveLength(1);
    expect(r.err[0]).toMatch(/JAMIN_HIDUP/);
    expect(r.err[0]).not.toMatch(/no \S+ value/);
    expect([r.connects, r.out, r.sent]).toEqual([0, [], []]);
    vi.stubEnv('JAMIN_HIDUP', 'yes');
    const notOne = await sweepOn(args('seller', seller, outside), seller, [coin(50_000n)]);
    expect([notOne.rc, notOne.connects, notOne.sent]).toEqual([EXIT.refused, 0, []]);
    // The dry run is unchanged: it needs no switch.
    vi.stubEnv('JAMIN_HIDUP', '');
    const dry = await sweepOn(args('seller', seller, outside, '--cuba'), seller, [coin(50_000n)]);
    expect([dry.rc, dry.sent]).toEqual([EXIT.ok, []]);
    expect(readLedger(ledgerFile).entries).toEqual([]);
  });

  it('refuses a destination that is the source (either form), not mainnet, or not a cashaddr', async () => {
    const seller = keyOf(phrase, 'seller');
    const testnet = encodeCashAddress({ prefix: 'bchtest', type: 'p2pkh', payload: hash160(seller.publicKey) }).address;
    for (const to of [seller.address, seller.tokenAddress, testnet, 'not-an-address', outside.replace('bitcoincash:', '')]) {
      const r = await sweepOn(args('seller', seller.address, to), seller.address, [coin(50_000n)]);
      expect(r.rc, to).toBe(EXIT.refused);
      expect(r.connects).toBe(0);
      expect(r.out).toEqual([]);
    }
  });

  it('dry run prints the coins, total, fee and size, broadcasts nothing and leaves the ledger alone', async () => {
    const seller = keyOf(phrase, 'seller').address;
    const r = await sweepOn(args('seller', seller, outside, '--cuba'), seller, [coin(30_000n), coin(20_000n)]);
    expect(r.rc).toBe(EXIT.ok);
    const text = r.out.join('\n');
    expect(r.out.filter((l) => l.startsWith('utxo '))).toHaveLength(2);
    expect(text).toMatch(/total 50000 sat in 2 plain coins/);
    expect(text).toMatch(/fee \d+ sat, \d+ bytes/);
    expect(text).toMatch(/no broadcast/);
    expect(r.sent).toEqual([]);
    expect(readLedger(ledgerFile).entries).toEqual([]);
  });

  it('sends one transaction that spends every plain coin to one output at --to worth the total less the fee', async () => {
    const seller = keyOf(phrase, 'seller').address;
    const coins = [coin(30_000n), coin(20_000n), coin(7_000n)];
    const r = await sweepOn(args('seller', seller, outside), seller, coins);
    expect(r.rc).toBe(EXIT.ok);
    expect(r.sent).toHaveLength(1);
    const tx = decodeTransaction(hexToBin(r.sent[0] as string));
    if (typeof tx === 'string') throw new Error(tx);
    expect(tx.inputs.map((i) => `${binToHex(i.outpointTransactionHash)}:${i.outpointIndex}`).sort())
      .toEqual(coins.map((c) => `${c.txid}:${c.vout}`).sort());
    expect(tx.outputs).toHaveLength(1);
    expect(binToHex(tx.outputs[0]?.lockingBytecode ?? new Uint8Array())).toBe(binToHex(lockOf(outside)));
    const fee = 57_000n - (tx.outputs[0]?.valueSatoshis ?? 0n);
    expect(fee).toBeGreaterThan(0n);
    expect(fee).toBeLessThanOrEqual(BigInt(r.sent[0]?.length ?? 0) / 2n * BigInt(cfg.mainnet.feeRateSatsPerByte) + 10n);
  });

  it('reports token coins and leaves them unspent', async () => {
    const seller = keyOf(phrase, 'seller').address;
    const r = await sweepOn(args('seller', seller, outside), seller, [coin(40_000n), tokenCoin]);
    expect(r.rc).toBe(EXIT.ok);
    expect(r.err.join('\n')).toMatch(new RegExp(`token coin left in place: ${tokenCoin.txid}:${tokenCoin.vout} 1000 sat category c{64}`));
    const tx = decodeTransaction(hexToBin(r.sent[0] as string));
    if (typeof tx === 'string') throw new Error(tx);
    expect(tx.inputs).toHaveLength(1);
    expect(binToHex(tx.inputs[0]?.outpointTransactionHash ?? new Uint8Array())).not.toBe(tokenCoin.txid);
  });

  it('prints the txid alone on stdout after a live sweep, the same txid the network was sent', async () => {
    const seller = keyOf(phrase, 'seller').address;
    const r = await sweepOn(args('seller', seller, outside), seller, [coin(40_000n)]);
    expect(r.rc).toBe(EXIT.ok);
    expect(r.out).toHaveLength(1);
    expect(r.out[0]).toMatch(/^[0-9a-f]{64}$/);
    expect(readLedger(ledgerFile).entries.map((e) => e.txid)).toEqual([r.out[0]]);
    expect(r.err.join('\n')).toMatch(/^swept seller: /m);
  });

  it('prints no secret: not the phrase, any two words of it in a row, the WIF or the private key hex', async () => {
    const seller = keyOf(phrase, 'seller');
    const buyer = keyOf(phrase, 'buyer').address;
    const runs = [
      await sweepOn(args('seller', seller.address, outside, '--dry-run'), seller.address, [coin(40_000n), tokenCoin]),
      await sweepOn(args('seller', seller.address, outside), seller.address, [coin(40_000n)]),
      await sweepOn(args('seller', buyer, outside), buyer, [coin(40_000n)]),
      await sweepOn(args('seller', seller.address, seller.address), seller.address, [coin(40_000n)]),
      await sweepOn(args('seller', seller.address, outside), seller.address, [coin(DUST_SATS)]),
    ];
    const bad = join(dir, 'bad-keys');
    writeEnvValueOnce(bad, cfg.wallet.mnemonicEnv, phrase.split(' ').reverse().join(' '));
    runs.push(await sweepOn(['--key-file', bad, '--role', 'seller', '--from', seller.address, '--to', outside],
      seller.address, [coin(40_000n)]));
    const printed = runs.flatMap((r) => [...r.out, ...r.err]).join('\n').toLowerCase();
    const words = phrase.split(' ');
    const secrets = [phrase, ...words.slice(1).map((w, i) => `${words[i] ?? ''} ${w}`),
      encodePrivateKeyWif(seller.privateKey, 'mainnet'), binToHex(seller.privateKey)];
    for (const s of secrets) expect(printed.includes(s.toLowerCase()), 'a secret was printed').toBe(false);
    expect(printed.length).toBeGreaterThan(0);
  });

  it('broadcasts behind the budget gate: the ledger records the sweep, and a short budget refuses before broadcasting', async () => {
    const seller = keyOf(phrase, 'seller').address;
    const ok = await sweepOn(args('seller', seller, outside), seller, [coin(40_000n)]);
    expect(ok.rc).toBe(EXIT.ok);
    expect(readLedger(ledgerFile).entries).toMatchObject([{ txid: ok.out[0], spentSats: 40_000, note: 'wallet sweep seller' }]);
    recordSpend(ledgerFile, { network: 'mainnet', txid: 'ab'.repeat(32), note: 'filler',
      spentSats: cfg.mainnet.budgetSats - totalSpent(readLedger(ledgerFile)) - 1_000 });
    const short = await sweepOn(args('seller', seller, outside), seller, [coin(40_000n)]);
    expect(short.rc).not.toBe(EXIT.ok);
    expect(short.out).toEqual([]);
    expect(short.sent).toEqual([]);
    expect(short.err.join('\n')).toMatch(/^failed: /m);
    expect(readLedger(ledgerFile).entries).toHaveLength(2);
  });

  it('exits 3 with nothing on stdout when there is nothing to sweep: no coins, only dust, or only tokens', async () => {
    const seller = keyOf(phrase, 'seller').address;
    for (const coins of [[], [coin(DUST_SATS + 50n)], [tokenCoin]]) {
      for (const more of [[], ['--cuba']]) {
        const r = await sweepOn(args('seller', seller, outside, ...more), seller, coins);
        expect(r.rc).toBe(EXIT.nothing);
        expect(r.out).toEqual([]);
        expect(r.sent).toEqual([]);
        expect(r.err.join('\n')).toMatch(/nothing to sweep/);
      }
    }
  });

  it('--peranan buyer picks the role index from the config, and an unknown role is refused', async () => {
    const buyer = keyOf(phrase, 'buyer').address;
    expect(keyOf(phrase, 'buyer').path).toBe(childPath(cfg.wallet.derivationBase, cfg.wallet.roles.buyer));
    const r = await sweepOn(['--key-file', keyFile, '--peranan', 'buyer', '--from', buyer, '--to', outside, '--cuba'],
      buyer, [coin(13_000n)]);
    expect(r.rc).toBe(EXIT.ok);
    expect(r.out.join('\n')).toContain(`from buyer ${buyer}`);
    const unknown = await sweepOn(args('nobody', buyer, outside), buyer, [coin(13_000n)]);
    expect(unknown.rc).toBe(EXIT.refused);
    expect(unknown.connects).toBe(0);
  });

  it('role third-party sweeps the first address of the third-party phrase in the same key file, with the gate (role)', async () => {
    const w3 = newMnemonic();
    writeEnvValueOnce(keyFile, cfg.mainnet.thirdPartyWallet.mnemonicEnv, w3);
    const holder = deriveKey(w3, childPath(cfg.wallet.derivationBase, 0)).address;
    const r = await sweepOn(args(THIRD_PARTY_ROLE, holder, outside), holder, [coin(20_000n), coin(9_000n)]);
    expect(r.rc).toBe(EXIT.ok);
    expect(r.sent).toHaveLength(1);
    expect(r.out).toEqual([expect.stringMatching(/^[0-9a-f]{64}$/)]);
    expect(readLedger(ledgerFile).entries.at(-1)?.note).toBe(`wallet sweep ${THIRD_PARTY_ROLE}`);
    const all = [...r.out, ...r.err].join('\n');
    expect(all).not.toContain(w3.split(' ').slice(0, 2).join(' '));
    // The test phrase's seller address (also index 0) is not the third-party wallet: refused before the network.
    const seller = keyOf(phrase, 'seller').address;
    const wrong = await sweepOn(args(THIRD_PARTY_ROLE, seller, outside), seller, [coin(20_000n)]);
    expect([wrong.rc, wrong.connects, wrong.out]).toEqual([EXIT.refused, 0, []]);
  });
});
