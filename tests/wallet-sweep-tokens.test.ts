// The token sweep (decision 0035) on a mock network: the public BIP39 test vector written to a temporary key file,
// one role address holding token coins, swept to a token-aware outside address through the spending gate and a
// temporary ledger.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { binToHex, decodeTransaction, encodeCashAddress, encodePrivateKeyWif, hexToBin } from '@bitauth/libauth';
import { randomUtxo, type Utxo } from '@solidcash/solidcash';
import { MockNetworkProvider } from '@solidcash/solidcash/network/mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { main } from '../scripts/wallet-sweep.js';
import { readLedger } from '../src/budget/ledger.js';
import { loadConfig } from '../src/config.js';
import { lockOf } from '../src/lifecycle/context.js';
import { asProvider } from '../src/sdk/mock.js';
import { writeEnvValueOnce } from '../src/wallet/env-file.js';
import { childPath, deriveKey, newMnemonic } from '../src/wallet/keys.js';
import { EXIT } from '../src/wallet/sweep.js';
import { formatUnits } from '../src/wallet/sweep-tokens.js';

const cfg = loadConfig();
/** The public BIP39 test vector: a phrase anyone can derive, holding nothing of value. */
const PHRASE = `${'abandon '.repeat(11)}about`;
const keyOf = (phrase: string, role: string) =>
  deriveKey(phrase, childPath(cfg.wallet.derivationBase, (cfg.wallet.roles as Record<string, number>)[role] as number));
const seller = keyOf(PHRASE, 'seller');
const outside = keyOf(newMnemonic(), 'seller');
const PUSD = cfg.tokens.pusd;
const OTHER = 'cc'.repeat(32);
const OUT_SATS = BigInt(cfg.mainnet.sweepTokenOutputSats);
const HEX64 = /[0-9a-f]{64}/;

let dir = '';
let keyFile = '';
let ledgerFile = '';
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'jamin-token-sweep-'));
  keyFile = join(dir, 'keys');
  writeEnvValueOnce(keyFile, cfg.wallet.mnemonicEnv, PHRASE);
  ledgerFile = join(dir, 'ledger.json');
  vi.stubEnv('JAMIN_HIDUP', '1');
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

interface Run { rc: number; out: string[]; err: string[]; connects: number; sent: string[] }

async function sweepOn(argv: string[], coins: Utxo[], holder = seller.address): Promise<Run> {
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

const args = (to: string, ...more: string[]): string[] =>
  ['--tokens', '--key-file', keyFile, '--role', 'seller', '--from', seller.address, '--to', to, ...more];
const plain = (satoshis: bigint): Utxo => randomUtxo({ satoshis });
const ft = (satoshis: bigint, category: string, amount: bigint): Utxo =>
  ({ ...randomUtxo({ satoshis }), token: { category, amount } });
const nft = (satoshis: bigint, commitment: string): Utxo =>
  ({ ...randomUtxo({ satoshis }), token: { category: OTHER, amount: 0n, nft: { capability: 'mutable', commitment } } });

function decoded(hex: string) {
  const tx = decodeTransaction(hexToBin(hex));
  if (typeof tx === 'string') throw new Error(tx);
  return tx;
}
const total = (coins: Utxo[]): bigint => coins.reduce((a, c) => a + c.satoshis, 0n);

describe('wallet token sweep', { timeout: 120_000 }, () => {
  it('spends every token coin into one output per fungible category and one per NFT, fee at the configured rate', async () => {
    const coins = [ft(1_200n, PUSD.category, 6n), ft(800n, PUSD.category, 4n), ft(1_000n, OTHER, 9n),
      nft(1_000n, 'abcd'), plain(40_000n)];
    const r = await sweepOn(args(outside.tokenAddress), coins);
    expect(r.rc, r.err.join('\n')).toBe(EXIT.ok);
    expect(r.sent).toHaveLength(1);
    const tx = decoded(r.sent[0] as string);
    // The token coins pay their own outputs and the fee here, so the plain coin stays where it is.
    expect(tx.inputs).toHaveLength(4);
    expect(tx.outputs).toHaveLength(3);
    const tokens = tx.outputs.map((o) => o.token);
    expect(tokens.map((t) => [binToHex(t?.category ?? new Uint8Array()), t?.amount, t?.nft?.capability]))
      .toEqual([[PUSD.category, 10n, undefined], [OTHER, 9n, undefined], [OTHER, 0n, 'mutable']]);
    expect(binToHex(tokens[2]?.nft?.commitment ?? new Uint8Array())).toBe('abcd');
    expect(tx.outputs.slice(1).map((o) => o.valueSatoshis)).toEqual([OUT_SATS, OUT_SATS]);
    for (const o of tx.outputs) expect(binToHex(o.lockingBytecode)).toBe(binToHex(lockOf(outside.address)));
    const fee = total(coins.slice(0, 4)) - tx.outputs.reduce((a, o) => a + o.valueSatoshis, 0n);
    expect(fee).toBe(BigInt(Math.ceil((r.sent[0] as string).length / 2 * cfg.mainnet.feeRateSatsPerByte)));
  });

  it('adds the single largest plain coin when the token coin cannot pay its output and the fee, with no change', async () => {
    const coins = [ft(1_200n, PUSD.category, 10n), plain(5_000n), plain(50_000n), plain(30_000n)];
    const r = await sweepOn(args(outside.tokenAddress), coins);
    expect(r.rc, r.err.join('\n')).toBe(EXIT.ok);
    const tx = decoded(r.sent[0] as string);
    expect(tx.inputs).toHaveLength(2);
    expect(tx.outputs).toHaveLength(1);
    const fee = 51_200n - (tx.outputs[0]?.valueSatoshis ?? 0n);
    expect(fee).toBe(BigInt((r.sent[0] as string).length / 2));
  });

  it('dry run prints PUSD with its decimals, fee and size, no hex-64, broadcasts nothing and leaves the ledger alone', async () => {
    vi.stubEnv('JAMIN_HIDUP', '');
    const r = await sweepOn(args(outside.tokenAddress, '--cuba'), [ft(1_200n, PUSD.category, 10n), plain(191_000n)]);
    expect(r.rc, r.err.join('\n')).toBe(EXIT.ok);
    const text = r.out.join('\n');
    expect(text).toContain(`${PUSD.symbol} ${formatUnits(10n, PUSD.decimals)}`);
    expect(text).toContain('PUSD 0.10');
    expect(text).toMatch(/fee \d+ sat, \d+ bytes, no change/);
    expect(r.out.at(-1)).toBe('dry run: no broadcast, ledger untouched');
    expect([...r.out, ...r.err].join('\n')).not.toMatch(HEX64);
    expect(r.sent).toEqual([]);
    expect(readLedger(ledgerFile).entries).toEqual([]);
  });

  it('live run without JAMIN_HIDUP is refused before the key file is read and never connects', async () => {
    vi.stubEnv('JAMIN_HIDUP', '');
    const argv = ['--tokens', '--key-file', join(dir, 'none'), '--role', 'seller', '--from', seller.address,
      '--to', outside.tokenAddress];
    const r = await sweepOn(argv, [ft(1_200n, PUSD.category, 10n), plain(50_000n)]);
    expect(r.rc).toBe(EXIT.refused);
    expect(r.err).toHaveLength(1);
    expect(r.err[0]).toMatch(/JAMIN_HIDUP/);
    expect([r.connects, r.out, r.sent]).toEqual([0, [], []]);
  });

  it('live run prints exactly one txid on stdout and records one ledger entry', async () => {
    const r = await sweepOn(args(outside.tokenAddress), [ft(1_200n, PUSD.category, 10n), plain(50_000n)]);
    expect(r.rc, r.err.join('\n')).toBe(EXIT.ok);
    expect(r.out).toHaveLength(1);
    expect(r.out[0]).toMatch(/^[0-9a-f]{64}$/);
    const entries = readLedger(ledgerFile).entries;
    expect(entries).toHaveLength(1);
    expect(entries[0]?.txid).toBe(r.out[0]);
  });

  it('refuses a plain-form, P2SH, own or same-wallet destination before any network call', async () => {
    const p2sh = encodeCashAddress({ prefix: 'bitcoincash', type: 'p2shWithTokens', payload: new Uint8Array(20).fill(7) })
      .address;
    for (const to of [outside.address, p2sh, seller.tokenAddress, keyOf(PHRASE, 'buyer').tokenAddress]) {
      const r = await sweepOn(args(to), [ft(1_200n, PUSD.category, 10n), plain(50_000n)]);
      expect(r.rc, to).toBe(EXIT.refused);
      expect([r.connects, r.out, r.sent]).toEqual([0, [], []]);
    }
  });

  it('refuses when --from is not the address the role derives to', async () => {
    const buyer = keyOf(PHRASE, 'buyer').address;
    const argv = ['--tokens', '--key-file', keyFile, '--role', 'seller', '--from', buyer, '--to', outside.tokenAddress];
    const r = await sweepOn(argv, [ft(1_200n, PUSD.category, 10n)], buyer);
    expect(r.rc).toBe(EXIT.refused);
    expect(r.err.join('\n')).toMatch(/derived address does not match --from/);
    expect(r.connects).toBe(0);
  });

  it('exits 3 when the address holds no token coins', async () => {
    const r = await sweepOn(args(outside.tokenAddress), [plain(50_000n)]);
    expect(r.rc).toBe(EXIT.nothing);
    expect(r.err.join('\n')).toMatch(/no token coins/);
    expect([r.out, r.sent]).toEqual([[], []]);
  });

  it('never prints the phrase, the private key or its WIF, live or dry', async () => {
    const coins = [ft(1_200n, PUSD.category, 10n), plain(50_000n)];
    const live = await sweepOn(args(outside.tokenAddress), coins);
    const dry = await sweepOn(args(outside.tokenAddress, '--dry-run'), coins);
    const refused = await sweepOn(args(outside.address), coins);
    const text = [live, dry, refused].flatMap((r) => [...r.out, ...r.err]).join('\n');
    expect(text).not.toContain('abandon');
    expect(text).not.toContain(binToHex(seller.privateKey));
    expect(text).not.toContain(encodePrivateKeyWif(seller.privateKey, 'mainnet'));
  });

  it('fails without broadcasting when the address cannot pay the outputs and the fee', async () => {
    const r = await sweepOn(args(outside.tokenAddress), [ft(600n, PUSD.category, 10n), plain(300n)]);
    expect(r.rc).toBe(EXIT.failed);
    expect(r.err.join('\n')).toMatch(/cannot pay/);
    expect([r.out, r.sent]).toEqual([[], []]);
  });
});
