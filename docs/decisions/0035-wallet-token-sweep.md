# 0035: Sweeping the token coins of a role address

Date: 2026-12-08. Status: accepted.

## Context

The wallet sweep (decision 0030) moves the plain BCH coins of one role address and leaves token coins in place. After
the event the seller role address of the test wallet still holds a PUSD coin (0.10 PUSD on 1,200 sat), and a closing
tool should move it to the owner's token-aware wallet with one command and the same rules as the plain sweep: a dry
run first, a live run only behind `JAMIN_HIDUP=1` (decision 0032), one txid on stdout, no key ever printed.

A 1,200 sat token coin cannot pay a 1,000 sat token output plus the fee of the transaction on its own, so the sweep
must be able to add plain coins of the same address.

## Decision

1. **Same command.** `scripts/wallet-sweep.ts --tokens` selects the token sweep; every other argument, alias
   (`--peranan`, `--cuba`) and exit code is as in decision 0030. Without `--tokens` nothing changes. Any role the plain
   sweep knows may use it (wallet roles, the third-party role, the demo keys):

   ```
   ["<absolute path of Node 22 or newer>", "--import", "tsx", "scripts/wallet-sweep.ts", "--tokens",
    "--key-file", "<key file>", "--role", "seller", "--from", "<cashaddr>", "--to", "<token-aware cashaddr>"]
   ```

   with `--dry-run` (or `--cuba`) appended for a dry run.
2. **Same fences.** A live run needs `JAMIN_HIDUP=1` before the key file is opened; the role key comes from the same
   `roleKey` (the derived address must be `--from`, plain or token form); the Electrum host must be in
   `mainnet.broadcastHosts`; the broadcast goes through `gateProvider` with the locks of every address of the wallet.
   No new switch. `--to` is never added to the locks.
3. **Destination.** `--to` must be a mainnet token-aware P2PKH address (`bitcoincash:z…`). A plain-form address, a
   P2SH address (with or without tokens), the source address and any address of the same wallet are refused with exit
   2 before the network is opened.
4. **Transaction** (`src/wallet/sweep-tokens.ts`). Inputs: every token coin of the address, then the fewest plain coins,
   largest first, that pay for the outputs and the fee. Outputs: one per fungible category (the units of every coin of
   that category added up) and one per NFT (capability and commitment kept), each carrying
   `mainnet.sweepTokenOutputSats` (1,000). The surplus goes to the first output, so there is no change output. The fee
   is `mainnet.feeRateSatsPerByte` times the size the builder reports for the signed transaction. No token coin at the
   address: exit 3. The address cannot pay the outputs and the fee: exit 1, nothing broadcast.
5. **Output.** A dry run prints the role and address, the number and value of the token coins and of the plain coins
   added, one line per output (known tokens by their `tokens` symbol and decimals, e.g. `PUSD 0.10`; other categories
   by their first 8 hex digits), the fee and size, and "dry run: no broadcast, ledger untouched". It prints no txid,
   no full category and no other 64-digit hex, so a caller that takes a lone hex-64 line as the txid finds none. A
   live run prints the txid alone on stdout and the rest on stderr.

`src/wallet/sweep.ts` exports what the token sweep shares with it (`roleKey`, `checkDestination`, `checkHost`,
`guarded`, `Refused`, `lockHex`) instead of the token sweep copying them. `tests/wallet-sweep-tokens.test.ts` covers
each point on a mock network, with the public BIP39 test vector written to a temporary key file and a temporary
ledger; `tests/wallet-sweep.test.ts` runs unchanged.

## Consequences

- A token sweep may spend plain coins of the address, so the plain sweep run after it moves less. The order between
  the two is the caller's choice; either order leaves nothing behind.
- The surplus on the first output is BCH that travels with the token coin; the receiving wallet can spend it.
- A caller that runs the live sweep without `JAMIN_HIDUP=1` gets exit 2, as with the plain sweep.

## Way back

`git revert` of the commit that added `src/wallet/sweep-tokens.ts` and `--tokens`; `mainnet.sweepTokenOutputSats`
goes with it. The plain sweep and the demo keys keep working as in decisions 0030, 0032 and 0033.
