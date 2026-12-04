# 0032: Two switches in front of the wallet key

Date: 2026-12-04. Status: accepted.

## Context

The test wallet holds real BCH on mainnet. Before this decision any script could read the phrase from the repository's
`.env` (or from the process environment) and broadcast without a switch. The tests were safe only because they made a
random phrase and injected the network connection: nothing stopped a test, or a test changed by a mutation run, from
reading the real key.

## Decision

1. **`JAMIN_KERING` (tests): the repository key files are not read at all.** `vitest.config.ts` and
   `vitest.solidhat.config.ts` set it in `test.env`. A repository key file is a file whose real path (symbolic links
   followed) is under the repository root and whose name is `.env` or `.env.*`, except `.env.example`.
   `readEnvValue` checks this before the file is opened; a key file the caller names outside the repository (a
   temporary file in the sweep tests) is read as before.
2. **`JAMIN_HIDUP=1` (live use): a use of the wallet key that may broadcast on mainnet needs it.** `readEnvValue`
   takes a required `use` (`'live'` or `'dry'`), so the compiler makes every caller choose. `walletPhrase` checks both
   switches before it looks at the process environment or the key file, so a phrase passed in the environment is
   covered too. The wallet sweep calls `requireLive` (the live switch only) before it reads its key file on a run
   without `--dry-run`; a refusal is exit code 2 with one line on stderr that names `JAMIN_HIDUP`, and the network is
   never opened.
3. **Who sets `JAMIN_HIDUP=1`.** The `run` branch of `deploy/demo-restage-cron.sh` (what the crontab line calls) and
   nothing else in the repository; an operator on the command line for one script; and a closing tool that calls
   the wallet sweep for a live run. Everything else reads `use` from its own flags:

   | Script | live when |
   |---|---|
   | `lifecycle-mainnet` | always (it has no dry mode) |
   | `demo-restage` (through `mainnetNet`) | not `--kering` / `--dry` |
   | `demo-escrow` | always |
   | `third-party-wallet` | not `--dry` |
   | `buy-token`, `relay` | `--send` (relay reads no key without it) |
   | `contract-coins` | `--claim` or `--early` |
   | `wallet` | `gather`; `address` and `init` are dry |
   | `wallet-sweep` | not `--dry-run` / `--cuba` |

4. **Dry runs do not change.** `--cuba`, `--kering`, `--dry`, and the runs without `--send` or `--claim` behave as
   before and need neither switch.
5. **New code** that reads a wallet phrase goes through `walletPhrase` or `readEnvValue` with a `use`; reading `.env`
   any other way is outside these switches and is not allowed.

## Consequences

- A test cannot read the real key, even with a guard line or a mock deleted in a mutation run: `tests/env-guard.test.ts`
  mocks the repository root to a temporary folder holding a canary key file and never names the real `.env`. Without
  the root mock its `beforeAll` stops the file before any switch is cleared; with that check deleted too, the most a
  test can read is the canary. Expected values are compared as booleans, so a failing assertion prints no key value.
  `node:fs` is wrapped only to count reads of the canary file.
- A caller that broadcasts without `JAMIN_HIDUP=1` stops with exit code 2 and the switch named; no coins move.

## The way back

`git revert` the commit that added the switches. The cron reads the working tree, so the next run goes back to the
old behaviour; the `export` in the cron script is harmless without the checks.
