// One demo escrow in the recovery (decision 0034): read its status and, while it is open (funded or paid), sign a
// `buyerCancel` with the demo buyer key, the network fee paid from the demo seller's plain coins. The cancel is first
// built on a provider that refuses every broadcast, so the report (bytes, fee, what reaches the seller, the net and
// what stays locked in the contract) is known before anything is sent. Nothing here reads a key file or prints a key.
import { binToHex, decodeTransaction, hexToBin } from '@bitauth/libauth';
import { SignatureTemplate, Signer, type Artifact, type NetworkProvider } from '@solidcash/solidcash';
import type { Prevout, PrevoutLookup } from '../budget/gate.js';
import { lockOf } from '../lifecycle/context.js';
import { DryRun, attachDemo, demoStatus, dryProvider, plainOnly, type DemoParties, type DemoStatus } from './escrow.js';

/** Statuses `buyerCancel` accepts (EscrowBase.whenOpen). */
export const OPEN_STATUSES: readonly DemoStatus[] = ['funded', 'paid'];

/** Outpoint → the output it spends; filled from the coins read before a cancel is built. */
export type Prevouts = Map<string, Prevout>;

export interface CancelPlan {
  status: DemoStatus;
  /** Absent for an escrow that is no longer open: nothing to cancel. */
  cancel?: {
    hex: string;
    bytes: number;
    /** Network fee: what the inputs hold less what the outputs pay. */
    feeSats: bigint;
    /** The trade amount and fee the contract pays the seller key. */
    recoveredSats: bigint;
    /** What the seller key gains: paid to it less its own coins spent. */
    netSats: bigint;
    /** What stays in the contract with no path out: the data NFT and the reserve (decisions 0013, 0017). */
    lockedSats: bigint;
    /** Part of `lockedSats` the seller's coins add in this cancel (what the contract outputs hold beyond its inputs). */
    addedSats: bigint;
  };
}

const key = (txid: string, vout: number): string => `${txid}:${vout}`;

/** Records the coins of `address` in `into`, so the inputs of a transaction spending them can be valued. */
async function remember(provider: NetworkProvider, address: string, into: Prevouts): Promise<void> {
  const lockingBytecode = lockOf(address);
  for (const u of await provider.getUtxos(address)) into.set(key(u.txid, u.vout), { lockingBytecode, satoshis: u.satoshis });
}

/** Coins read by the recovery first, then `fallback` (the raw transactions on the network). */
export function lookupFrom(prevouts: Prevouts, fallback: PrevoutLookup): PrevoutLookup {
  return (txid, vout) => {
    const p = prevouts.get(key(txid, vout));
    return p ? Promise.resolve(p) : fallback(txid, vout);
  };
}

/** Fee, net to the seller lock and value left at other locks, measured from the signed transaction. */
async function measure(hex: string, sellerLock: string, prevout: PrevoutLookup): Promise<{ fee: bigint; net: bigint; locked: bigint; contractIn: bigint }> {
  const tx = decodeTransaction(hexToBin(hex));
  if (typeof tx === 'string') throw new Error(`cannot decode the cancel: ${tx}`);
  let inputs = 0n;
  let net = 0n;
  let contractIn = 0n;
  for (const i of tx.inputs) {
    // libauth keeps the outpoint hash in display order, the order a txid is written in.
    const p = await prevout(binToHex(i.outpointTransactionHash), i.outpointIndex);
    inputs += p.satoshis;
    if (binToHex(p.lockingBytecode) === sellerLock) net -= p.satoshis;
    else contractIn += p.satoshis;
  }
  let outputs = 0n;
  let locked = 0n;
  for (const o of tx.outputs) {
    outputs += o.valueSatoshis;
    if (binToHex(o.lockingBytecode) === sellerLock) net += o.valueSatoshis;
    else locked += o.valueSatoshis;
  }
  return { fee: inputs - outputs, net, locked, contractIn };
}

type Call = (provider: NetworkProvider) => Promise<{ txid: string; hex: string }>;

/** The signed `buyerCancel` of `address` on `provider`, sent through it: buyer signature, seller pays the fee. */
function cancelCall(artifact: Artifact, p: DemoParties, address: string): Call {
  return async (provider) => {
    const sc = await attachDemo(provider, artifact, p, address);
    const fn = sc.connect(new Signer(p.keys.seller.privateKey, provider)).call.buyerCancel;
    if (fn === undefined) throw new Error('contract has no entry point buyerCancel');
    return fn(new SignatureTemplate(p.keys.buyer.privateKey) as never).send();
  };
}

/** Status of the escrow and, when it is open, the cancel built and measured without a broadcast. */
export async function planCancel(provider: NetworkProvider, artifact: Artifact, p: DemoParties, address: string,
  prevouts: Prevouts, prevout: PrevoutLookup): Promise<CancelPlan> {
  const sc = await attachDemo(provider, artifact, p, address);
  const status = await demoStatus(sc);
  if (!OPEN_STATUSES.includes(status)) return { status };
  const { terms } = await sc.getState() as { terms: { amount: bigint; fee: bigint } };
  await remember(provider, p.keys.seller.address, prevouts);
  const dry = dryProvider(provider);
  try {
    await cancelCall(artifact, p, address)(dry.provider);
  } catch (e) {
    if (!(e instanceof DryRun)) throw e;
  }
  const hex = dry.taken[0];
  if (hex === undefined) throw new Error('the cancel was not built');
  if (plainOnly(hex)) throw new Error('the demo seller key holds too few plain coins to pay the cancel fee');
  const m = await measure(hex, binToHex(lockOf(p.keys.seller.address)), prevout);
  const recoveredSats = BigInt(terms.amount) + BigInt(terms.fee);
  return { status, cancel: { hex, bytes: hex.length / 2, feeSats: m.fee, recoveredSats, netSats: m.net, lockedSats: m.locked,
    addedSats: m.locked - (m.contractIn - recoveredSats) } };
}

/** Builds the cancel again on `provider` (the gated one) and broadcasts it; returns the txid. */
export async function sendCancel(provider: NetworkProvider, artifact: Artifact, p: DemoParties,
  address: string): Promise<string> {
  return (await cancelCall(artifact, p, address)(provider)).txid;
}
