// Recovery of the public demo escrows after the demo ends (decision 0034). Each demo escrow still open (funded or paid)
// is cancelled with `buyerCancel`: the contract pays its trade amount and fee to the demo seller key, and the seller's
// plain coins pay the network fee. The data NFT and the reserve stay in the contract; no entry point moves them
// (decisions 0013, 0017), so the report names them as locked. A live run passes three checks before any network call,
// in this order: JAMIN_HIDUP=1, the clock at or after pool.restageUntil, the server in mainnet.broadcastHosts. It
// refuses an escrow whose net (what the seller key gains) is zero or less unless the caller accepts the loss, and
// broadcasts only through the spending gate. A dry run builds and signs the same cancels and broadcasts nothing.
// Exit codes are those of the wallet sweep: 0 done, 1 failed, 2 refused before the network, 3 nothing worth doing.
import { decodeCashAddress, hexToBin } from '@bitauth/libauth';
import type { Artifact } from '@solidcash/solidcash';
import type { JaminConfig } from '../config.js';
import { gateProvider, prevoutsFrom, type PrevoutLookup } from '../budget/gate.js';
import { requireLive, WalletKeyRefused } from '../wallet/env-file.js';
import { DemoKeyRefused, readDemoKeys } from '../wallet/demo-key.js';
import { EXIT, type Connection } from '../wallet/sweep.js';
import type { Prefix } from './config.js';
import type { DemoParties } from './escrow.js';
import { lookupFrom, planCancel, sendCancel, type Prevouts } from './recover-escrow.js';

export interface RecoverRequest {
  keyFile: string;
  /** Escrow addresses named on the command line; empty = every demo escrow the repository records. */
  escrows: string[];
  dryRun: boolean;
  /** Send a cancel whose net is zero or less. */
  acceptLoss: boolean;
}

export interface RecoverDeps {
  cfg: JaminConfig;
  artifact: Artifact;
  /** pool.restageUntil of the demo config: the demo ends then, and a live recovery opens. */
  restageUntil: string;
  /** Address prefix of the network (bitcoincash on mainnet). */
  prefix: Prefix;
  /** Absolute path of the spending ledger. */
  ledgerFile: string;
  /** Demo escrows the repository records, oldest first; read only when no escrow is named. */
  known: () => string[];
  /** Opens the network connection; called only after every offline check passed. */
  connect: () => Promise<Connection>;
  now: () => Date;
  out: (line: string) => void;
  err: (line: string) => void;
  /** Prevout lookup for coins not read by the recovery itself; defaults to the provider's raw transactions. */
  prevout?: PrevoutLookup;
}

/** Thrown for a request refused before the network. */
class Refused extends Error {}

/** `a` as a cashaddr of the network's prefix, or a refusal. */
function escrowAddress(a: string, prefix: Prefix): string {
  const decoded = decodeCashAddress(a.trim());
  if (typeof decoded === 'string' || decoded.prefix !== prefix) throw new Refused(`refused: --escrow ${a} is not a ${prefix} cashaddr`);
  return a.trim();
}

/** The live checks, before the key file is read and before the network opens. */
function liveChecks(deps: RecoverDeps): void {
  requireLive('demo escrow recovery'); // guard:recover
  const until = Date.parse(deps.restageUntil);
  if (Number.isNaN(until)) throw new Refused('refused: pool.restageUntil is not a date');
  if (deps.now().getTime() < until) throw new Refused(`refused: the demo runs until ${deps.restageUntil}; recovery opens then`);
  const host = deps.cfg.electrum.mainnet.hostname;
  if (!deps.cfg.mainnet.broadcastHosts.includes(host)) throw new Refused(`refused: ${host} is not in mainnet.broadcastHosts`);
}

function partiesOf(req: RecoverRequest, deps: RecoverDeps): { parties: DemoParties; locks: Set<string> } {
  try {
    const { keys, locks } = readDemoKeys(req.keyFile, deps.prefix);
    return { parties: { keys, feeRecipientPkh: hexToBin(deps.cfg.walletTrade.feeRecipientPkh) }, locks };
  } catch (e) {
    throw new Refused(`refused: ${e instanceof DemoKeyRefused ? e.message : 'the demo key file cannot be read'}`);
  }
}

interface Tally { open: number; sent: number; notWorth: number; failed: number }

async function run(req: RecoverRequest, deps: RecoverDeps): Promise<number> {
  const { out, err } = deps;
  if (!req.dryRun) liveChecks(deps);
  const named = req.escrows.map((a) => escrowAddress(a, deps.prefix));
  const escrows = named.length > 0 ? [...new Set(named)] : [...new Set(deps.known())];
  const { parties, locks } = partiesOf(req, deps);
  if (escrows.length === 0) { err('nothing to recover: no demo escrow is recorded'); return EXIT.nothing; }
  const report = (line: string): void => { if (req.dryRun) out(line); else err(line); };
  const conn = await deps.connect();
  try {
    const prevouts: Prevouts = new Map();
    const prevout = lookupFrom(prevouts, deps.prevout ?? prevoutsFrom(conn.provider));
    const gated = gateProvider(conn.provider, {
      ledgerFile: deps.ledgerFile, budgetSats: deps.cfg.mainnet.budgetSats, note: 'demo escrow recovery', walletLocks: locks, prevout,
    });
    const t: Tally = { open: 0, sent: 0, notWorth: 0, failed: 0 };
    for (const address of escrows) await one(address, { req, deps, parties, gated, raw: conn.provider, prevouts, prevout, report, t });
    if (req.dryRun) out('dry run: no broadcast, ledger untouched');
    if (t.failed > 0) return EXIT.failed;
    if (t.open === 0) { err('nothing to recover: no demo escrow is open'); return EXIT.nothing; }
    return t.notWorth > 0 ? EXIT.nothing : EXIT.ok;
  } finally {
    await conn.close();
  }
}

interface One {
  req: RecoverRequest; deps: RecoverDeps; parties: DemoParties; gated: Connection['provider']; raw: Connection['provider'];
  prevouts: Prevouts; prevout: PrevoutLookup; report: (line: string) => void; t: Tally;
}

/** Reports one escrow and, on a live run, cancels it when it is worth it. */
async function one(address: string, o: One): Promise<void> {
  const { req, deps, t } = o;
  try {
    const plan = await planCancel(o.raw, deps.artifact, o.parties, address, o.prevouts, o.prevout);
    const c = plan.cancel;
    if (!c) { o.report(`escrow ${address} ${plan.status}: done, skipped`); return; }
    t.open += 1;
    o.report(`escrow ${address} ${plan.status}: buyerCancel ${c.bytes} bytes, fee ${c.feeSats} sat, recovered ${c.recoveredSats} sat `
      + `to seller ${o.parties.keys.seller.address}, net ${c.netSats} sat, locked ${c.lockedSats} sat (data NFT and reserve; ${c.addedSats} sat of it added by the cancel)`);
    const loss = c.netSats <= 0n;
    if (req.dryRun) {
      if (loss) o.report(`escrow ${address}: net ${c.netSats} sat; a live run refuses it without --accept-loss`);
      return;
    }
    if (loss && !req.acceptLoss) {
      t.notWorth += 1;
      deps.err(`escrow ${address}: not worth recovering (net ${c.netSats} sat); no broadcast without --accept-loss`);
      return;
    }
    const txid = await sendCancel(o.gated, deps.artifact, o.parties, address);
    t.sent += 1;
    deps.err(`cancelled ${address}: ${c.recoveredSats} sat to the seller key, net ${c.netSats} sat`);
    deps.out(txid);
  } catch (e) {
    t.failed += 1;
    deps.err(`failed: escrow ${address}: ${firstLine(e)}`);
  }
}

const firstLine = (e: unknown): string => (e instanceof Error ? e.message : String(e)).split('\n')[0]?.slice(0, 300) ?? '';

/** Runs the recovery and returns the exit code; a refusal is one line on stderr and nothing on stdout. */
export async function recover(req: RecoverRequest, deps: RecoverDeps): Promise<number> {
  try {
    return await run(req, deps);
  } catch (e) {
    const refused = e instanceof Refused || e instanceof WalletKeyRefused;
    deps.err(e instanceof Refused ? firstLine(e) : `${refused ? 'refused' : 'failed'}: ${firstLine(e)}`);
    return refused ? EXIT.refused : EXIT.failed;
  }
}
