// Moves every plain BCH coin of one role address of the test wallet (or of the third-party wallet) to an address outside it, in one P2PKH
// transaction (decision 0030). The phrase is read from the key file the caller names and nowhere else; the derived
// address must be the `from` address the caller expects; the broadcast goes only through a host in
// mainnet.broadcastHosts and only behind the spending gate. A dry run builds and signs the same transaction and prints
// it without broadcasting. Token coins are reported and left where they are. Nothing written to stdout or stderr is
// built from the phrase or a key; on a live run stdout carries the txid alone.
import { binToHex, cashAddressToLockingBytecode, decodeCashAddress } from '@bitauth/libauth';
import { TransactionBuilder, type NetworkProvider, type Utxo } from '@solidcash/solidcash';
import type { JaminConfig } from '../config.js';
import { gateProvider, type PrevoutLookup } from '../budget/gate.js';
import { lockOf, party } from '../lifecycle/context.js';
import { readEnvValue, requireLive, WalletKeyRefused } from './env-file.js';
import { DUST_SATS } from './gather.js';
import { childPath, deriveKey } from './keys.js';

/** Exit codes of the sweep command. */
export const EXIT = { ok: 0, failed: 1, refused: 2, nothing: 3 } as const;

export interface SweepRequest {
  keyFile: string;
  role: string;
  from: string;
  to: string;
  dryRun: boolean;
}

export interface Connection { provider: NetworkProvider; close: () => Promise<void> }

export interface SweepDeps {
  cfg: JaminConfig;
  /** Absolute path of the spending ledger. */
  ledgerFile: string;
  /** Opens the network connection; called only after every offline check passed. */
  connect: () => Promise<Connection>;
  out: (line: string) => void;
  err: (line: string) => void;
  /** Prevout lookup for the spending gate; defaults to the provider's raw transactions. */
  prevout?: PrevoutLookup;
}

/** Thrown for a request the sweep refuses before it touches the network. */
class Refused extends Error {}

const PREFIX = 'bitcoincash:';
const bare = (a: string): string => a.trim().toLowerCase().replace(/^bitcoincash:/, '');

/** The mainnet cashaddr `a` with its prefix, or a refusal naming the argument. */
export function mainnetAddress(a: string, what: string): string {
  const full = a.trim().toLowerCase().startsWith(PREFIX) ? a.trim() : '';
  const decoded = full ? decodeCashAddress(full) : 'no bitcoincash: prefix';
  if (typeof decoded === 'string') throw new Refused(`refused: ${what} is not a mainnet cashaddr (${decoded})`);
  if (decoded.prefix !== 'bitcoincash') throw new Refused(`refused: ${what} is not a mainnet cashaddr`);
  return full;
}

/** Checks the destination: a mainnet cashaddr whose locking bytecode differs from the source's. */
export function checkDestination(to: string, from: string): string {
  const dest = mainnetAddress(to, '--to');
  const lock = (a: string): string => {
    const l = cashAddressToLockingBytecode(a);
    return typeof l === 'string' ? a : binToHex(l.bytecode);
  };
  if (lock(dest) === lock(from)) throw new Refused('refused: destination is the source address');
  return dest;
}

export interface SweepPlan { coins: Utxo[]; tokens: Utxo[]; total: bigint }

/** Plain coins to sweep and token coins to leave alone. */
export function sweepPlan(utxos: Utxo[]): SweepPlan {
  const coins = utxos.filter((u) => !u.token);
  return { coins, tokens: utxos.filter((u) => u.token), total: coins.reduce((a, u) => a + u.satoshis, 0n) };
}

/** Role name of the third-party wallet: its own phrase (mainnet.thirdPartyWallet.mnemonicEnv), first receive address. */
export const THIRD_PARTY_ROLE = 'third-party';
/** Index of a fresh wallet's first receive address under the derivation base (where Cashonize puts it). */
const FIRST_ADDRESS_INDEX = 0;

/** Phrase name and the role → index table the request's role belongs to. */
function walletOf(role: string, cfg: JaminConfig): { env: string; roles: Record<string, number> } {
  if (role === THIRD_PARTY_ROLE) {
    return { env: cfg.mainnet.thirdPartyWallet.mnemonicEnv, roles: { [THIRD_PARTY_ROLE]: FIRST_ADDRESS_INDEX } };
  }
  return { env: cfg.wallet.mnemonicEnv, roles: cfg.wallet.roles as Record<string, number> };
}

interface RoleKey { phrase: string; privateKey: Uint8Array; address: string; roles: Record<string, number> }

/** The role key, after checking that its address is the `from` address the caller expects. */
function roleKey(req: SweepRequest, cfg: JaminConfig): RoleKey {
  const { env, roles } = walletOf(req.role, cfg);
  if (!Object.hasOwn(roles, req.role)) {
    throw new Refused(`refused: unknown role ${req.role}; known: ${[...Object.keys(roles), THIRD_PARTY_ROLE].join(', ')}`);
  }
  const from = mainnetAddress(req.from, '--from');
  const phrase = readEnvValue(req.keyFile, env, req.dryRun ? 'dry' : 'live');
  if (!phrase) throw new Refused(`refused: the key file has no ${env} value`);
  let key: ReturnType<typeof deriveKey>;
  try {
    key = deriveKey(phrase, childPath(cfg.wallet.derivationBase, roles[req.role] as number));
  } catch {
    throw new Refused(`refused: the ${env} value in the key file is not a valid wallet phrase`);
  }
  if (bare(key.address) !== bare(from) && bare(key.tokenAddress) !== bare(from)) {
    throw new Refused(`refused: derived address does not match --from (derived ${key.address} for ${req.role})`);
  }
  return { phrase, privateKey: key.privateKey, address: key.address, roles };
}

/** Locks of every role address of the key's wallet, so the gate credits coins paid back into that wallet. */
function walletLocks(key: RoleKey, cfg: JaminConfig): Set<string> {
  return new Set(Object.values(key.roles).map((i) =>
    binToHex(lockOf(deriveKey(key.phrase, childPath(cfg.wallet.derivationBase, i)).address))));
}

async function run(req: SweepRequest, deps: SweepDeps): Promise<number> {
  const { cfg, out, err } = deps;
  if (!req.dryRun) requireLive('wallet sweep'); // guard:sweep
  const key = roleKey(req, cfg);
  const to = checkDestination(req.to, key.address);
  const host = cfg.electrum.mainnet.hostname;
  if (!cfg.mainnet.broadcastHosts.includes(host)) throw new Refused(`refused: ${host} is not in mainnet.broadcastHosts`);
  // A live run reports on stderr so that stdout is the txid alone. A dry run keeps its report and prints it on stdout
  // only when it succeeds; a failure leaves stdout empty and gets the report on stderr.
  const kept: string[] = [];
  const report = (line: string): void => { if (req.dryRun) kept.push(line); else err(line); };
  const fail = (code: number, line: string): number => { kept.forEach(err); err(line); return code; };
  const conn = await deps.connect();
  try {
    const provider = gateProvider(conn.provider, {
      ledgerFile: deps.ledgerFile, budgetSats: cfg.mainnet.budgetSats, note: `wallet sweep ${req.role}`,
      walletLocks: walletLocks(key, cfg),
      ...(deps.prevout ? { prevout: deps.prevout } : {}),
    });
    const plan = sweepPlan(await conn.provider.getUtxos(key.address));
    report(`from ${req.role} ${key.address}`);
    for (const t of plan.tokens) {
      err(`token coin left in place: ${t.txid}:${t.vout} ${t.satoshis} sat category ${t.token?.category ?? '?'}`);
    }
    if (plan.tokens.length > 0) err(`token coins left in place: ${plan.tokens.length}`);
    for (const u of plan.coins) report(`utxo ${u.txid}:${u.vout} ${u.satoshis} sat`);
    report(`total ${plan.total} sat in ${plan.coins.length} plain coins`);
    if (plan.coins.length === 0) return fail(EXIT.nothing, 'nothing to sweep: no plain coins');
    const signer = party(key.privateKey, provider).signer;
    const tx = new TransactionBuilder({ provider }).addInputs(plan.coins, signer.unlockP2PKH())
      .addBchChangeOutputIfNeeded({ to, feeRate: cfg.mainnet.feeRateSatsPerByte });
    const sent = tx.outputs[0]?.amount;
    if (tx.outputs.length === 0 || typeof sent !== 'bigint' || sent < DUST_SATS) {
      return fail(EXIT.nothing, `nothing to sweep: ${plan.total} sat leaves less than dust after the fee`);
    }
    const size = BigInt(tx.build().length / 2);
    report(`to ${to} ${sent} sat, fee ${plan.total - sent} sat, ${size} bytes`);
    if (req.dryRun) {
      kept.forEach(out);
      out('dry run: no broadcast, ledger untouched');
      return EXIT.ok;
    }
    const { txid } = await tx.send();
    err(`swept ${req.role}: ${plan.total - sent} sat fee, ${sent} sat to ${to}`);
    out(txid);
    return EXIT.ok;
  } finally {
    await conn.close();
  }
}

/** Runs one sweep and returns the exit code; every failure is one line on stderr and nothing on stdout. */
export async function sweep(req: SweepRequest, deps: SweepDeps): Promise<number> {
  try {
    return await run(req, deps);
  } catch (e) {
    const first = (e instanceof Error ? e.message : String(e)).split('\n')[0]?.slice(0, 300) ?? '';
    const refused = e instanceof Refused || e instanceof WalletKeyRefused;
    deps.err(refused ? (e instanceof Refused ? first : `refused: ${first}`) : `failed: ${first}`);
    return refused ? EXIT.refused : EXIT.failed;
  }
}
