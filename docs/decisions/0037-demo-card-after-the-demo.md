# 0037: The demo card after the demo wallet is emptied

Date: 2026-12-24. Status: accepted.

## Context

The "Release on mainnet" card offers the first demo escrow still waiting at `paid` (decision 0021). The demo has
ended, and the coins of the public demo seller key were swept (decision 0033). Three demo escrows are still `paid`, so
the card went on offering the button, but a release takes its network fee from plain coins of the demo seller. With none
left, pressing the button, in live or in dry mode, only led to "Could not read or release the escrow". The end-to-end
check of the card failed for the same reason, and a deploy that fails that check is rolled back.

## Decision

1. `canPayRelease` (`web/demo/pick.ts`, no SDK import) says whether the demo seller can pay: its plain coins add up to
   at least the sum of `feeCoinSats` in `config/demo.json`, which is what one staging leaves for the fee. Token coins do
   not count.
2. `offer` (`web/demo/run.ts`) returns `payable`. It reads the seller's coins from the chain, and only when the escrow
   it picked is `paid`. Mock mode stages its own coins and is always payable.
3. The card (`web/ui/DemoRelease.tsx`) shows the button only when the escrow is `paid` and payable. Otherwise a `paid`
   escrow gets the existing text `demo.poolClosed`, in English and Malay. After a release, the next escrow is offered
   under the same rule.

No text, language key or configuration value was added, and the end-to-end tests are unchanged: they already accept a
card that says the demo is closed. `tests/demo-pool.test.ts` covers the limit, one satoshi below it, an empty wallet
and token coins.

## Consequences

- The card makes one more Electrum request when it finds a `paid` escrow.
- The limit is the staged amount, not the exact fee, so a wallet holding slightly less is treated as closed even if one
  more release might have fitted.
- If the demo seller is funded again, the button returns without a deploy.

## Way back

`git revert` of the commit that added this file, then deploy again. The card then offers every `paid` escrow whether or
not its fee can be paid.
