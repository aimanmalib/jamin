// Moves every token coin of one role address of a wallet to a token-aware address outside it, in one P2PKH
// transaction (decision 0035). Same door as the plain sweep (decision 0030): the live switch is checked before the key
// file is read, the derived address must be the `from` address, the broadcast goes only through a host in
// mainnet.broadcastHosts and only behind the spending gate. One output per fungible category and one per NFT, each
// carrying mainnet.sweepTokenOutputSats; when the token coins cannot pay those outputs and the fee, plain coins are
// added (largest first). The surplus goes to the first output, so there is no change. Nothing printed is built from
// the phrase or a key; a dry run prints no hex-64 at all, and a live run's stdout is the txid alone.
import { decodeCashAddress } from '@bitauth/libauth';
import { TransactionBuilder, type Output, type Utxo } from '@solidcash/solidcash';
import type { JaminConfig } from '../config.js';
import { gateProvider } from '../budget/gate.js';
import { party } from '../lifecycle/context.js';
import { requireLive } from './env-file.js';
import { checkDestination, checkHost, EXIT, guarded, lockHex, Refused, roleKey, type RoleKey, type SweepDeps,
  type SweepRequest } from './sweep.js';

/** Checks `--to`: a mainnet token-aware P2PKH address (`z…`) outside the wallet the key belongs to. */
export function checkTokenDestination(to: string, key: RoleKey): string {
  const dest = checkDestination(to, key.address);
  const decoded = decodeCashAddress(dest);
  if (typeof decoded === 'string' || decoded.type !== 'p2pkhWithTokens') {
    throw new Refused('refused: --tokens needs a token-aware P2PKH --to address (bitcoincash:z…)');
  }
  if (key.locks.has(lockHex(dest))) throw new Refused('refused: destination is an address of the same wallet');
  return dest;
}

export interface TokenPlan {
  /** Every token coin of the address, then the plain coins added to pay for the outputs and the fee. */
  inputs: Utxo[];
  tokenCoins: Utxo[];
  plainCoins: Utxo[];
  /** One output per fungible category, then one per NFT; the first carries the surplus. */
  outputs: Output[];
  fee: bigint;
  bytes: bigint;
}

/** The token outputs, each carrying `sats`: fungible units summed per category, every NFT kept as it is. */
export function tokenOutputs(coins: Utxo[], to: string, sats: bigint): Output[] {
  const units = new Map<string, bigint>();
  const nfts: Output[] = [];
  for (const c of coins) {
    const t = c.token;
    if (!t) continue;
    if (t.amount > 0n) units.set(t.category, (units.get(t.category) ?? 0n) + t.amount);
    if (t.nft) nfts.push({ to, amount: sats, token: { category: t.category, amount: 0n, nft: { ...t.nft } } });
  }
  const fungible = [...units].map(([category, amount]): Output => ({ to, amount: sats, token: { category, amount } }));
  return [...fungible, ...nfts];
}

const sum = (coins: Utxo[]): bigint => coins.reduce((a, u) => a + u.satoshis, 0n);

/**
 * The transaction plan: all token coins, the fewest largest plain coins that pay the outputs and the fee, and the
 * surplus on the first output. `size` measures a candidate (the builder's size of the signed transaction).
 */
export function tokenSweepPlan(utxos: Utxo[], to: string, sats: bigint, feeRate: number,
  size: (inputs: Utxo[], outputs: Output[]) => bigint): TokenPlan | undefined {
  const tokenCoins = utxos.filter((u) => u.token);
  const spare = utxos.filter((u) => !u.token).sort((a, b) => (a.satoshis < b.satoshis ? 1 : a.satoshis > b.satoshis ? -1 : 0));
  const outputs = tokenOutputs(tokenCoins, to, sats);
  if (outputs.length === 0) return undefined;
  const plainCoins: Utxo[] = [];
  for (;;) {
    const inputs = [...tokenCoins, ...plainCoins];
    const bytes = size(inputs, outputs);
    const fee = BigInt(Math.ceil(Number(bytes) * feeRate));
    const surplus = sum(inputs) - sats * BigInt(outputs.length) - fee;
    if (surplus >= 0n) {
      const [first, ...rest] = outputs as [Output, ...Output[]];
      return { inputs, tokenCoins, plainCoins, outputs: [{ ...first, amount: first.amount + surplus }, ...rest], fee, bytes };
    }
    const next = spare.shift();
    if (!next) throw new Error(`the address cannot pay ${outputs.length} token outputs of ${sats} sat and the fee`);
    plainCoins.push(next);
  }
}

/** `amount` units of a token with `decimals` decimals, as text (10 with 2 decimals = 0.10). */
export function formatUnits(amount: bigint, decimals: number): string {
  if (decimals <= 0) return amount.toString();
  const s = amount.toString().padStart(decimals + 1, '0');
  return `${s.slice(0, -decimals)}.${s.slice(-decimals)}`;
}

/** One summary line per output, naming known tokens by symbol and others by a short category. */
function describe(o: Output, cfg: JaminConfig): string {
  const t = o.token;
  if (!t) return `${o.amount} sat`;
  const known = Object.values(cfg.tokens).find((k) => k.category === t.category);
  const name = known ? known.symbol : `category ${t.category.slice(0, 8)}…`;
  if (t.nft) return `NFT ${name} ${t.nft.capability} commitment ${t.nft.commitment.length / 2} bytes, ${o.amount} sat`;
  return `${name} ${known ? formatUnits(t.amount, known.decimals) : t.amount.toString()}, ${o.amount} sat`;
}

async function run(req: SweepRequest, deps: SweepDeps): Promise<number> {
  const { cfg, out, err } = deps;
  if (!req.dryRun) requireLive('wallet token sweep'); // guard:sweep
  const key = roleKey(req, cfg);
  const to = checkTokenDestination(req.to, key);
  checkHost(cfg);
  const conn = await deps.connect();
  try {
    const provider = gateProvider(conn.provider, {
      ledgerFile: deps.ledgerFile, budgetSats: cfg.mainnet.budgetSats, note: `wallet token sweep ${req.role}`,
      walletLocks: key.locks,
      ...(deps.prevout ? { prevout: deps.prevout } : {}),
    });
    const unlocker = party(key.privateKey, provider).signer.unlockP2PKH();
    const build = (inputs: Utxo[], outputs: Output[]): TransactionBuilder =>
      new TransactionBuilder({ provider }).addInputs(inputs, unlocker).addOutputs(outputs);
    const utxos = await conn.provider.getUtxos(key.address);
    const plan = tokenSweepPlan(utxos, to, BigInt(cfg.mainnet.sweepTokenOutputSats), cfg.mainnet.feeRateSatsPerByte,
      (i, o) => build(i, o).getTransactionSize());
    if (!plan) { err(`nothing to sweep: ${key.address} holds no token coins`); return EXIT.nothing; }
    const tx = build(plan.inputs, plan.outputs);
    const lines = [
      `from ${req.role} ${key.address}`,
      `token coins ${plan.tokenCoins.length}, ${sum(plan.tokenCoins)} sat; plain coins added ${plan.plainCoins.length}, ` +
        `${sum(plan.plainCoins)} sat`,
      ...plan.outputs.map((o) => `to ${to} ${describe(o, cfg)}`),
      `fee ${plan.fee} sat, ${plan.bytes} bytes, no change`,
    ];
    if (req.dryRun) {
      tx.build();
      lines.forEach(out);
      out('dry run: no broadcast, ledger untouched');
      return EXIT.ok;
    }
    lines.forEach(err);
    const { txid } = await tx.send();
    err(`swept the token coins of ${req.role}: ${plan.fee} sat fee`);
    out(txid);
    return EXIT.ok;
  } finally {
    await conn.close();
  }
}

/** Runs one token sweep and returns the exit code (the codes of the plain sweep). */
export async function sweepTokens(req: SweepRequest, deps: SweepDeps): Promise<number> {
  return guarded(deps, () => run(req, deps));
}
