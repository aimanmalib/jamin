// Cancel the public demo escrows still open after the demo ends, back to the demo seller key (decision 0034).
// Run from the repository root:
//   node --import tsx scripts/demo-recover.ts --key-file <demo.json> [--escrow <cashaddr>]... [--dry-run] [--accept-loss]
// `--cuba` is an alias of `--dry-run` (the Malay word the owner uses). Without --escrow, every demo escrow in
// examples/mainnet.json and the pool ledger (state/demo-pool.json). A live run needs JAMIN_HIDUP=1 and a clock at or
// after pool.restageUntil in config/demo.json; stdout then carries one txid per cancel sent and nothing else. Exit codes:
// 0 done or dry run printed, 1 failed, 2 refused before any network call, 3 nothing open or not worth recovering.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import type { Artifact } from '@solidcash/solidcash';
import { loadConfig, repoRoot } from '../src/config.js';
import type { DemoConfig } from '../src/demo/config.js';
import { poolAddresses, readLedger } from '../src/demo/pool.js';
import { recover, type RecoverDeps, type RecoverRequest } from '../src/demo/recover.js';
import { readRecord } from '../src/lifecycle/record.js';
import { EXIT } from '../src/wallet/sweep.js';
import { electrumConnect } from './wallet-sweep.js';

/** Pool ledger of the mainnet demo escrows (scripts/demo-restage.ts writes it). */
const POOL_LEDGER = 'state/demo-pool.json';

/** The request, or a refusal line when an option is missing or unknown. */
export function parseRecoverArgs(argv: string[]): RecoverRequest | string {
  const args = argv.map((a) => (a === '--cuba' ? '--dry-run' : a));
  let values: Record<string, string | string[] | boolean | undefined>;
  try {
    ({ values } = parseArgs({ args, strict: true, allowPositionals: false, options: {
      'key-file': { type: 'string' }, escrow: { type: 'string', multiple: true }, 'dry-run': { type: 'boolean' },
      'accept-loss': { type: 'boolean' },
    } }));
  } catch (e) {
    return `refused: ${(e as Error).message.split('\n')[0] ?? ''}`;
  }
  const keyFile = typeof values['key-file'] === 'string' ? values['key-file'] : '';
  if (!keyFile) {
    return 'refused: missing --key-file; usage: --key-file <demo.json> [--escrow <cashaddr>]... [--dry-run|--cuba] [--accept-loss]';
  }
  const escrows = Array.isArray(values.escrow) ? values.escrow : [];
  return { keyFile, escrows, dryRun: values['dry-run'] === true, acceptLoss: values['accept-loss'] === true };
}

/** Every demo escrow the repository records: the mainnet record's demo escrows, then the pool ledger's. */
export function recordedDemoEscrows(root: string, recordFile: string): string[] {
  const known = readRecord(join(root, recordFile)).escrows.filter((e) => e.demo === true && e.address)
    .map((e) => e.address as string);
  return poolAddresses(known, readLedger(join(root, POOL_LEDGER)));
}

export async function main(argv: string[], deps?: Partial<RecoverDeps>): Promise<number> {
  const err = deps?.err ?? ((l: string) => { console.error(l); });
  const req = parseRecoverArgs(argv);
  if (typeof req === 'string') { err(req); return EXIT.refused; }
  const cfg = deps?.cfg ?? loadConfig();
  const demo = JSON.parse(readFileSync(join(repoRoot, 'config/demo.json'), 'utf8')) as DemoConfig;
  return recover(req, {
    cfg, err, out: deps?.out ?? ((l: string) => { console.log(l); }),
    artifact: deps?.artifact ?? JSON.parse(readFileSync(join(repoRoot, 'artifacts/solidcash/JaminEscrow.json'), 'utf8')) as Artifact,
    restageUntil: deps?.restageUntil ?? demo.pool.restageUntil,
    prefix: deps?.prefix ?? 'bitcoincash',
    ledgerFile: deps?.ledgerFile ?? join(repoRoot, cfg.mainnet.ledgerFile),
    known: deps?.known ?? (() => recordedDemoEscrows(repoRoot, cfg.mainnetExamples)),
    connect: deps?.connect ?? electrumConnect(cfg),
    now: deps?.now ?? (() => new Date()),
    ...(deps?.prevout ? { prevout: deps.prevout } : {}),
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
