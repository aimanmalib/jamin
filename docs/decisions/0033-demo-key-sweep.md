# 0033: Sweeping a demo key

Date: 2026-12-08. Status: accepted.

## Context

The public demo escrow (decision 0020) uses five keys that are published on purpose in `config/demo.json`. When the
event is over and the pool stops staging (`pool.restageUntil`, decision 0021), plain coins are left on those keys,
mainly the demo seller's fee coins. The closing tool already calls `scripts/wallet-sweep.ts` (decision 0030) once per
address and reads the txid from its stdout. It should reach the demo keys through the same command and the same
rules, not through a second tool.

## Decision

1. **Roles.** `scripts/wallet-sweep.ts` accepts `demo-<role>` for every role in `DEMO_ROLES` (`demo-seller`,
   `demo-buyer`, `demo-panelA`, `demo-panelB`, `demo-panelC`). The list is built from `DEMO_ROLES`, not written out
   a second time. Every other argument, alias (`--peranan`, `--cuba`) and exit code is as in decision 0030:

   ```
   ["<absolute path of Node 22 or newer>", "--import", "tsx", "scripts/wallet-sweep.ts",
    "--key-file", "<demo key file>", "--role", "demo-seller", "--from", "<cashaddr>", "--to", "<cashaddr>"]
   ```

2. **Key file.** For a `demo-*` role the key file is JSON shaped like `config/demo.json`; the key is
   `keys.<role>`, checked with `demoKey` (32 bytes of lowercase hex, a valid secp256k1 key). Every one of the five
   keys in the file is checked, because the gate needs all their locks (point 4). `src/wallet/demo-key.ts` reads it.
   Its errors name the role and never carry the file's text or a key: a JSON parse error, whose message in Node quotes
   the start of the file, becomes "the demo key file is not valid JSON".
3. **Order of checks** is unchanged: a live run (no `--dry-run`) needs `JAMIN_HIDUP=1` before the key file is
   opened (decision 0032); then the role, `--from` (its locking bytecode must equal the key's), `--to` (not the
   source), and the Electrum host in `mainnet.broadcastHosts`, all before the network is opened.
4. **Spending gate.** The broadcast goes through `gateProvider` with the locks of the five demo keys of the file as
   `walletLocks`. A sweep to an outside address counts in full against `mainnet.budgetSats`; a coin paid back to
   another demo key counts as the fee only. `--to` is never added to the locks.
5. **Output** as in decision 0030: a live run prints the txid alone on stdout; a dry run prints the address, each coin,
   the total, the fee, the size and "no broadcast", and no txid. Token coins (the demo escrows' data NFTs never sit on
   the keys, but a stray token would) are reported and left in place.

`tests/wallet-sweep-demo.test.ts` covers each point on a mock network, with five keys made at random for each run and
written to a temporary JSON file, and a temporary ledger. It checks that no output carries a key's hex, a 16-digit
part of one, or its WIF.

## Consequences

- The demo keys are public, so anyone may sweep them first; the command then exits 3 with nothing to sweep.
- The escrows still at `paid` are not touched by this command; recovering them is a separate decision (0034).
- A demo key file in the `.env` form is not accepted for a `demo-*` role, and a JSON file is not accepted for the
  wallet roles.

## Way back

`git revert` of the commit that added `src/wallet/demo-key.ts` and the `demo-*` branch of `src/wallet/sweep.ts`. The
wallet roles and the third-party role keep working as in decision 0030; nothing else calls the demo branch.
