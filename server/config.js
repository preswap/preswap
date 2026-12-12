// Loads .env (no dependency) and exposes all settings in one place.
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const envFile = join(ROOT, '.env');
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
const env = (k, d) => process.env[k] ?? d;

export const config = {
  port: Number(env('PORT', 5890)),
  host: env('HOST', '127.0.0.1'),
  siteUrl: env('SITE_URL', 'http://localhost:5890'),
  rpcUrl: env('RPC_URL', 'https://rpc.mainnet.chain.robinhood.com'),
  geckoBase: env('GECKO_BASE', 'https://api.geckoterminal.com/api/v2'),
  geckoNetwork: env('GECKO_NETWORK', 'robinhood'),
  radarInterval: Number(env('RADAR_INTERVAL', 90)),
  radarMinLiq: Number(env('RADAR_MIN_LIQ_USD', 500)),
  dbPath: resolve(ROOT, env('DB_PATH', 'data/cache.sqlite')), // absolute paths (VPS) stay absolute
  explorer: 'https://robinhoodchain.blockscout.com',
  trustProxy: env('TRUST_PROXY', '0') === '1', // set 1 only behind nginx on the same host
};

// Robinhood Chain mainnet + Uniswap v4 deployment
// Source: https://developers.uniswap.org/docs/protocols/v4/deployments (Robinhood Chain: 4663)
export const CHAIN_ID = 4663;
export const V4 = {
  poolManager: '0x8366a39cc670b4001a1121b8f6a443a643e40951',
  quoter: '0x8dc178efb8111bb0973dd9d722ebeff267c98f94',
  stateView: '0xf3334192d15450cdd385c8b70e03f9a6bd9e673b',
};
export const MAX_LOG_RANGE = 9_900_000n; // RPC allows 10M blocks per eth_getLogs

// Hooks we can name. Labels only — a label is not a safety verdict.
export const KNOWN_HOOKS = {
  '0x89c9fb50d1f03192230ffb1c279bb6e7d3fe6acc': 'Shared launch hook (verified)',
};
