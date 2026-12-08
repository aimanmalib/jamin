import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export interface ElectrumServer {
  hostname: string;
  port: number;
  scheme: 'wss' | 'ws';
  timeoutMs: number;
}

/** `arbitrator`, `arbiterB` and `arbiterC` are the arbitration panel, in contract key order. */
export type Role = 'seller' | 'buyer' | 'arbitrator' | 'arbiterB' | 'arbiterC' | 'feeRecipient';

/** Per-branch replacements of the mainnet run settings; a missing field keeps the default. */
export interface BranchTerms {
  tokenAmount?: number;
  genesisCoinSats?: number;
  partyFloatSats?: number;
  floatParties?: Array<'buyer' | 'arbitrator'>;
}

/** The link preview (decision 0031): image, card type and locales; the text comes from the lang files' meta block. */
export interface ShareConfig {
  siteName: string;
  image: string;
  imageWidth: number;
  imageHeight: number;
  imageMaxKb: number;
  twitterCard: string;
  appleTouchIcon: string;
  appleTouchIconSize: number;
  ogLocales: Record<string, string>;
}

export interface JaminConfig {
  site: { url: string; defaultLanguage: string; languages: string[]; share?: ShareConfig };
  electrum: { mainnet: ElectrumServer };
  explorer: { mainnetTx: string; mainnetAddress: string };
  wallet: {
    mnemonicEnv: string;
    envFile: string;
    derivationBase: string;
    roles: Record<Role, number>;
    receiveIndex: number;
  };
  /** Signing with a connected wallet (docs/decisions/0009). */
  walletSigning: {
    /** The message a wallet signs for a role key; fields {site}, {role} and {trade}. */
    roleKeyMessage: string;
  };
  /** The "Wallet" tab's trade (decision 0014): fixed amount and the demo panel's public keys. */
  walletTrade: { amountSats: number; minGenesisCoinSats: number; panel: string[]; feeRecipientPkh: string;
    relayUrls: string[];
    /** The connected wallet's address scan (decision 0027): gap limit, ceiling, round size, fee margin of a payer. */
    scan: { gapLimit: number; maxAddresses: number; batchSize: number; payerFeeMarginSats: number } };
  mainnet: {
    /** The third-party wallet of branch X: its own phrase in the env file, funded through the spending gate. */
    thirdPartyWallet: { mnemonicEnv: string; name: string; fundSats: number; maxFundSats: number; branch: string;
      /** Before a release: below `minCoins` plain coins or `minSats`, send `sats` in `coins` coins. */
      releaseTopUp: { minCoins: number; minSats: number; sats: number; coins: number } };
    budgetSats: number;
    ledgerFile: string;
    fundingRequest: { bchSats: number; pusd: string };
    escrowAmountSats: number;
    minFundingSats: number;
    /** Electrum servers a mainnet run may broadcast through; the run refuses any other. */
    broadcastHosts: string[];
    feeRateSatsPerByte: number;
    /** Satoshis each token output of a token sweep carries (decision 0035); any surplus goes to the first one. */
    sweepTokenOutputSats: number;
    /** Satoshis of the output-0 coin each deployment spends for its CashToken genesis; the change returns. */
    genesisCoinSats: number;
    /** Satoshis the buyer and the arbitrator keep for their own transaction fees and the dispute fee. */
    partyFloatSats: number;
    /** Token units traded in branch B (PUSD has two decimals: 100 = 1.00 PUSD). */
    tokenAmount: number;
    /**
     * Funding floors of branches that need less than `minFundingSats` (decisions 0012, 0016). A run whose branches
     * all have one starts at the highest of them; a run with any other branch keeps `minFundingSats`.
     */
    branchFloorSats: Record<string, number>;
    /** Settings a run of one branch uses instead of the defaults above (branch T: the units the wallet holds). */
    branchTerms: Record<string, BranchTerms>;
    /** Buying the branch B token from Cauldron pools (docs/decisions/0012). */
    tokenPurchase: {
      /** Active pool list of a token; {category} is replaced. The answer is checked against the chain. */
      indexerUrl: string;
      /** Most token units one purchase may buy (PUSD: 200 = 2.00). */
      maxUnits: number;
      /** Refuse a purchase when the pools ask more satoshis than this, trade fee included. */
      maxSupplySats: number;
    };
    /** Reading and sweeping what finished escrows leave at their contract addresses (scripts/contract-coins.ts). */
    contractCoins: {
      /** Blocks an event record waits before anyone may spend it (SolidCash event covenant, OP_CHECKSEQUENCEVERIFY). */
      eventRelativeBlocks: number;
      /** Blocks before branch W's deployment tried when its seller role key is derived again. */
      walletBranchSearchBlocks: number;
      /** Made-up satoshis per party coin on the mirror the entry points are tried on; they only pay fees. */
      mirrorFundingSats: number;
      /** Smallest plain seller coin an identity burn spends for its fee. */
      identityFeeCoinSats: number;
    };
    /** An escrow waiting for its seller-cancel time between runs. */
    pendingFile: string;
    outputDir: string;
  };
  regtest: {
    image: string;
    container: string;
    rpcPort: number;
    cpus: number;
    upgrade12ActivationTime: number;
    outputDir: string;
    /** Satoshis given to each party at the start of a regtest run. */
    partySats: number;
    /** Satoshis of the output-0 coin each deployment spends for its CashToken genesis. */
    genesisCoinSats: number;
    /** Token units traded in branch B (a two-decimal token: 200 = 2.00). */
    tokenAmount: number;
  };
  /** Every mainnet escrow and its transactions, in the shape the web app reads. */
  mainnetExamples: string;
  tokens: { pusd: { symbol: string; category: string; decimals: number } };
  escrow: {
    feeBps: number;
    disputeFeeSats: number;
    sellerWaitingTimeSeconds: number;
    minSellerWaitingTimeSeconds: number;
    /** Satoshis that open an escrow's single satoshi container at deployment; they stay when it closes. */
    containerReserveSats: number;
  };
  /** Public web server: security policy directives and the cache lifetime of hashed assets. */
  deploy: { contentSecurityPolicy: Record<string, string[]>; assetMaxAgeSeconds: number; mediaMaxAgeSeconds: number };
}

/** Absolute path of the repository root (this file lives in src/). */
export const repoRoot = fileURLToPath(new URL('..', import.meta.url));

export function loadConfig(path = new URL('../config/jamin.json', import.meta.url)): JaminConfig {
  return JSON.parse(readFileSync(path, 'utf8')) as JaminConfig;
}
