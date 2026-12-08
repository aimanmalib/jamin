# 0034: Recovering the demo escrows

Date: 2026-12-08. Status: accepted.

## Context

The demo pool (decision 0021) keeps a few public demo escrows waiting at `paid`; a visitor may release one. When the
event is over and the pool stops staging (`pool.restageUntil` in `config/demo.json`), the escrows nobody released still
hold their trade amount and fee, plus the data NFT and the container reserve. The demo keys are public (decision 0020),
so the buyer key can cancel an open escrow, and `JaminEscrow.buyerCancel` pays `amount + fee` to `hash160(seller)`:
the demo seller key, whose plain coins the wallet sweep (decision 0033) then takes.

No entry point moves the data NFT or the reserve out of a closed escrow: `close` was measured to fail (decision 0013)
and the contract is frozen (decisions 0017, 0018). What a cancel can bring back is `amount + fee` only.

## Decision

1. **Command.** `scripts/demo-recover.ts` (`src/demo/recover.ts`, one escrow in `src/demo/recover-escrow.ts`):

   ```
   node --import tsx scripts/demo-recover.ts --key-file <demo key file> [--escrow <cashaddr>]... [--dry-run|--cuba] [--accept-loss]
   ```

   The key file is JSON shaped like `config/demo.json` and read by `src/wallet/demo-key.ts` as in decision 0033 (all
   five keys checked; errors never quote the file or a key). Without `--escrow` the list is every demo escrow the
   repository records: the demo escrows of `examples/mainnet.json`, then those of the pool ledger
   (`state/demo-pool.json`), each once.
2. **Per escrow.** Attach with the demo keys and read the status. `funded` or `paid` (the statuses `whenOpen` accepts):
   build `buyerCancel` signed with the demo buyer key, with the demo seller as the funder, so the seller's plain coins pay
   the network fee and take the change. The SDK accepts a funder other than the signature's key (the same shape as the
   demo release, decision 0020), so no coin moves to the buyer first. This is `connect(signer)`, row 22 of
   `docs/FEATURES.md`; no new SDK feature is used. Any other status (`released`, `cancelled*`,
   `resolved`, `disputed`) is reported as done and skipped.
3. **Measured before any broadcast.** The cancel is always built first on a provider that refuses every broadcast. From
   the signed bytes and the coins read just before, the report gives: bytes, network fee (inputs less outputs), the
   amount and fee recovered to the seller key, the **net** (what the seller key's lock receives less what it spends) and
   the sats **locked** (every output not paid to the seller: the contract's data NFT and reserve), with the part of it
   the seller's coins add in this cancel. In one test run on the mock network, the contract outputs of the large
   escrow's cancel held 1,200 sat more than its inputs less `amount + fee`, so the net is
   `amount + fee - network fee - added`. If the SDK would
   first split a coin (the seller holds too few plain coins for the funder slots), the escrow fails with that reason.
4. **Live checks, in this order, before the key file is read or the network opened:** `JAMIN_HIDUP=1` (decision 0032);
   the clock at or after `pool.restageUntil` (read from `config/demo.json`, never written in the code; tests inject the
   clock); the Electrum host in `mainnet.broadcastHosts`. A dry run needs none of them and may run any time.
5. **Loss refused.** On a live run an escrow whose net is zero or less is not sent: stderr says "not worth recovering"
   and the exit code is 3, unless `--accept-loss` is given. With mainnet fees at 1 sat/byte a cancel of a 5,000 sat demo
   escrow is expected to cost more than the 5,546 sat it brings back; the dry run measures the exact figure.
6. **Spending gate.** A live cancel is built again on `gateProvider` with the locks of the five demo keys as
   `walletLocks` and broadcast through it; the gate records it in the spending ledger. A cancel pays into a demo key, so
   it counts as zero spend.
7. **Output and exit codes** as the wallet sweep: a live run prints one txid per cancel sent on stdout and nothing else
   (reports on stderr); a dry run prints the report and "no broadcast", never a txid. 0 done, 1 an escrow failed,
   2 refused before the network, 3 nothing open or an escrow refused as not worth recovering.

`tests/demo-recover.test.ts` stages three escrows on the SolidCash mock network with keys made for the run (a small one
whose net is negative, a large one, one released), and covers each point with a temporary key file and ledger.

## Consequences

- The data NFT and the reserve of every demo escrow stay locked for good; the report names them so nobody counts them
  as recoverable.
- The demo keys are public, so anyone may cancel an escrow first; the command then reports it as done.
- At current fees the recovery is expected to lose money and so does nothing unless the owner accepts the loss.

## Way back

`git revert` of the commit that added `scripts/demo-recover.ts`, `src/demo/recover.ts`, `src/demo/recover-escrow.ts`
and `readDemoKeys` in `src/wallet/demo-key.ts`. Nothing else calls them; the escrows stay as they are.
