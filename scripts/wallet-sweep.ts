// Sweep one role address of the test wallet, or one demo key (decision 0033), to an outside address (decision 0030).
// Run from the repository root:
//   node --import tsx scripts/wallet-sweep.ts [--tokens] --key-file <path> --role <role> --from <cashaddr> --to <cashaddr> [--dry-run]
// `--peranan` is an alias of `--role` and `--cuba` of `--dry-run` (the Malay words the owner uses). Exit codes:
// 0 swept (stdout = the txid alone) or dry run printed, 1 failed (network, broadcast, budget), 2 refused before any
// network call (arguments, key file, address mismatch, host), 3 nothing to sweep. Never prints the phrase or a key.
// A `demo-<role>` role reads `keys.<role>` from a JSON key file shaped like config/demo.json. `--tokens` moves the
// token coins instead, to a token-aware `--to` address (decision 0035).
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { Network, type NetworkProvider } from '@solidcash/solidcash';
import { ElectrumNetworkProvider } from '@solidcash/solidcash/network/electrum';
import { loadConfig, repoRoot, type JaminConfig } from '../src/config.js';
import { sweepTokens } from '../src/wallet/sweep-tokens.js';
import { EXIT, sweep, type Connection, type SweepDeps, type SweepRequest } from '../src/wallet/sweep.js';

/** Alias → canonical option name. */
const ALIASES: Record<string, string> = { '--peranan': '--role', '--cuba': '--dry-run' };

/** The request, or a usage line when an option is missing or unknown. */
export function parseSweepArgs(argv: string[]): SweepRequest | string {
  const args = argv.map((a) => {
    const [name = '', ...rest] = a.split('=');
    const canonical = ALIASES[name];
    return canonical ? [canonical, ...rest].join('=') : a;
  });
  let values: Record<string, string | boolean | undefined>;
  try {
    ({ values } = parseArgs({ args, strict: true, allowPositionals: false, options: {
      'key-file': { type: 'string' }, role: { type: 'string' }, from: { type: 'string' }, to: { type: 'string' },
      'dry-run': { type: 'boolean' }, 'tokens': { type: 'boolean' },
    } }));
  } catch (e) {
    return `refused: ${(e as Error).message.split('\n')[0] ?? ''}`;
  }
  const str = (k: string): string => (typeof values[k] === 'string' ? values[k] : '');
  const req = { keyFile: str('key-file'), role: str('role'), from: str('from'), to: str('to'), dryRun: values['dry-run'] === true,
    ...(values.tokens === true ? { tokens: true } : {}) };
  const missing = (['key-file', 'role', 'from', 'to'] as const).filter((k) => !str(k));
  if (missing.length > 0) {
    return `refused: missing ${missing.map((k) => `--${k}`).join(', ')}; usage: [--tokens] --key-file <path> --role|--peranan <role> ` +
      '--from <cashaddr> --to <cashaddr> [--dry-run|--cuba]';
  }
  return req;
}

/** Connection to the configured mainnet Electrum server. */
export function electrumConnect(cfg: JaminConfig): () => Promise<Connection> {
  return async () => {
    const server = cfg.electrum.mainnet;
    const electrum = new ElectrumNetworkProvider(Network.MAINNET,
      { hostname: server.hostname, port: server.port, encrypted: server.scheme === 'wss', manualConnectionManagement: true });
    await electrum.connect();
    return { provider: electrum as unknown as NetworkProvider, close: async () => { await electrum.disconnect(); } };
  };
}

export async function main(argv: string[], deps?: Partial<SweepDeps>): Promise<number> {
  const err = deps?.err ?? ((l: string) => { console.error(l); });
  const req = parseSweepArgs(argv);
  if (typeof req === 'string') { err(req); return EXIT.refused; }
  const cfg = deps?.cfg ?? loadConfig();
  return (req.tokens ? sweepTokens : sweep)(req, {
    cfg, err, out: deps?.out ?? ((l: string) => { console.log(l); }),
    ledgerFile: deps?.ledgerFile ?? join(repoRoot, cfg.mainnet.ledgerFile),
    connect: deps?.connect ?? electrumConnect(cfg),
    ...(deps?.prevout ? { prevout: deps.prevout } : {}),
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
