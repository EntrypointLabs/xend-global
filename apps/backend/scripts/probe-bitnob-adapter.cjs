/** Read-only Bitnob sandbox probe. Never opens accounts, trades or moves money. */
require('ts-node').register({
  transpileOnly: true,
  compilerOptions: { module: 'CommonJS', moduleResolution: 'node' },
});
const { createHmac, randomBytes } = require('node:crypto');
const { BitnobAdapter, BitnobError } = require('../src/fiat/banking/bitnob.adapter.ts');

const HOST = 'https://api.bitnob.com';
// An explicit allowlist: no later adapter change can turn this into a payment probe.
const READS = new Set([
  '/api/whoami',
  '/api/balances/NGN',
  '/api/balances/USDC',
  '/api/trading/pairs',
  '/api/addresses/supported-chains',
]);

async function main() {
  if (process.argv.includes('--help')) {
    console.log('From the repository root:\n  node --env-file=apps/backend/.env apps/backend/scripts/probe-bitnob-adapter.cjs');
    return;
  }
  const keys = ['BITNOB_SANDBOX_CLIENT_ID', 'BITNOB_SANDBOX_CLIENT_SECRET'];
  const missing = keys.filter((key) => !process.env[key]);
  if (missing.length) {
    console.log(JSON.stringify({ environment: 'sandbox', missing }));
    process.exitCode = 1;
    return;
  }
  const [clientId, clientSecret] = keys.map((key) => process.env[key]);
  const requests = [];
  const transport = async (url, init) => {
    const parsed = new URL(url);
    if (parsed.origin !== HOST || init.method !== 'GET' || !READS.has(parsed.pathname) || parsed.search)
      throw new Error('READ_ONLY');
    const response = await fetch(url, init);
    // Paths and statuses only: never headers, bodies, balances or error text.
    requests.push({ path: parsed.pathname, httpStatus: response.status });
    return response;
  };
  const adapter = new BitnobAdapter({ clientId, clientSecret }, transport);
  const observations = [];
  async function probe(operation, call, summarize) {
    try {
      observations.push({ operation, accepted: true, ...summarize(await call()) });
      return true;
    } catch (error) {
      observations.push({ operation, accepted: false, code: error instanceof BitnobError ? error.code : 'PROBE_FAILED' });
      return false;
    }
  }
  // The adapter confirms the keys are sandbox keys before either read.
  const naira = await probe('readNairaBalance', () => adapter.companyBalance('NGN'), (balance) => ({ currency: balance.currency }));
  const usdc = await probe('readUsdcBalance', () => adapter.companyBalance('USDC'), (balance) => ({ currency: balance.currency }));

  async function read(path) {
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const nonce = randomBytes(16).toString('hex');
    const response = await transport(`${HOST}${path}`, {
      method: 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
      headers: {
        'X-Auth-Client': clientId,
        'X-Auth-Timestamp': timestamp,
        'X-Auth-Nonce': nonce,
        'X-Auth-Signature': createHmac('sha256', clientSecret).update(`${clientId}:${timestamp}:${nonce}:`).digest('hex'),
      },
    });
    if (!response.ok) throw new BitnobError(`HTTP_${response.status}`);
    return (await response.json()).data ?? {};
  }
  let conversion = false;
  let solana = false;
  // These two only run once the keys are known to be sandbox keys.
  if (naira || usdc) {
    conversion = await probe('nairaToUsdcDirection', () => read('/api/trading/pairs'), (data) => {
      const pair = (data.pairs ?? []).find((entry) => entry.from_currency === 'NGN' && entry.to_currency === 'USDC');
      if (!pair) throw new BitnobError('DIRECTION_NOT_ENABLED');
      return { limits: pair.limits?.NGN ?? null };
    });
    solana = await probe('usdcOnSolana', () => read('/api/addresses/supported-chains'), (data) => {
      const chain = (data.chains ?? []).find((entry) => entry.chain === 'solana');
      if (!chain?.stablecoins?.some((coin) => coin.symbol === 'USDC')) throw new BitnobError('USDC_NOT_ON_SOLANA');
      return {};
    });
  }
  console.log(JSON.stringify({
    checkedAt: new Date().toISOString(), environment: 'sandbox', readOnly: true,
    observations, requests,
    verified: { sandboxCredentials: naira || usdc, nairaToUsdcEnabled: conversion, usdcOnSolana: solana, accountOpening: false, deposits: false, conversion: false, withdrawal: false },
  }, null, 2));
  if (!(naira || usdc)) process.exitCode = 1;
}
main().catch(() => {
  console.log(JSON.stringify({ environment: 'sandbox', error: 'PROBE_FAILED' }));
  process.exitCode = 1;
});
