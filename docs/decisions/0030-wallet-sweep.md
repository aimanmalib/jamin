# 0030: Sweeping a role address of the test wallet

Date: 2026-12-01. Status: accepted.

## Context

When the event is over, what is left on the test wallet's role addresses (mainly the seller and the buyer) has to go
back to the owner. A closing tool calls one command per address and reads the txid from its stdout. The command must
work unattended, move every plain coin in one transaction, never print a secret, and keep the rules every mainnet
broadcast already follows: the spending gate (decision 0015) and the broadcast host allow-list.

## Decision

1. **Command.** Run from the repository root (the `cwd`), with the absolute path of Node 22 or newer, because a
   scheduled caller's `PATH` may find an older `node`. As an argv list:

   ```
   ["<absolute path of Node 22 or newer>", "--import", "tsx", "scripts/wallet-sweep.ts",
    "--key-file", "<key file>", "--role", "<role>", "--from", "<cashaddr>", "--to", "<cashaddr>"]
   ```

   Add `--dry-run` to build, sign and print the transaction without broadcasting. `--peranan` is an alias of `--role`
   and `--cuba` of `--dry-run` (the Malay words the owner uses). The role is any key of `wallet.roles` in
   `config/jamin.json`; its index there picks the derivation path. The role `third-party` is the third-party wallet
   (the phrase named by `mainnet.thirdPartyWallet.mnemonicEnv`, kept in the same key file): its first receive address,
   index 0 under `wallet.derivationBase`, which is where that wallet puts it. That wallet's address
   (`bitcoincash:qz4e6systwqz7ecevc4xlu3f42rj4fllqg0mwf944p`) is not the test wallet's buyer role (index 1 of the test
   phrase, `bitcoincash:qrqwu3vxdd2vqffutug3rfyerxmgnpfvg5kgqhp8ux`); with `--role buyer` the command refuses it
   because the derived address does not match.
2. **The key file is the only source of the phrase.** The command reads the role's phrase (`wallet.mnemonicEnv`, or
   `mainnet.thirdPartyWallet.mnemonicEnv` for `third-party`) from `--key-file` and ignores the process environment,
   so the path the caller passes is the wallet it sweeps.
3. **Checks before any network call**, each refusing with exit code 2: arguments present; `--to` and `--from` are
   `bitcoincash:` cashaddrs; the address derived for the role equals `--from` (plain or token form); `--to` does not
   lock to the same script as the source; the configured Electrum host is in `mainnet.broadcastHosts`.
4. **One transaction.** Every plain coin of the address is an input; one output pays `--to` the total less the fee at
   `mainnet.feeRateSatsPerByte`. Token coins are reported on stderr (outpoint, satoshis, category) and left where they
   are. No plain coin, or less than dust after the fee, exits 3 with nothing to sweep.
5. **Spending gate.** The broadcast goes through `gateProvider` with the locks of every role address of the swept
   wallet (for `third-party`, its one address), so a sweep to an
   outside address counts in full against `mainnet.budgetSats` and is recorded in the ledger. When the budget is short
   the gate refuses before broadcasting; the command exits 1. The gate is not bypassed for a sweep.
6. **Output.** Live: stdout is the txid alone, one line of 64 hex digits; the report goes to stderr. Dry run: the
   report (address, each coin, total, fee, size, "no broadcast") goes to stdout and the ledger is not written. Every
   failure is one line on stderr with an empty stdout.

| Exit code | Meaning |
|---|---|
| 0 | swept (stdout = txid) or dry run printed |
| 1 | failed: network, broadcast refused, or budget short |
| 2 | refused before any network call |
| 3 | nothing to sweep |

`tests/wallet-sweep.test.ts` runs every case on a mock network with a phrase made for the run and a temporary ledger,
and checks that no output carries the phrase, two of its words in a row, the WIF or the private key.

## Consequences

- A role address that shares its key file with another role can be swept in either order; the command does not touch
  the key file.
- The dry run against the real wallets is in `docs/MEASURED.md` ("Wallet sweep dry run").
- The sweep spends from the same budget as the demo restage runs; a sweep late in the event may need budget left.

## Way back

`git revert` of the commit that added `src/wallet/sweep.ts`, `scripts/wallet-sweep.ts` and the test. Nothing else
calls the command, so removing it changes no other behaviour.
