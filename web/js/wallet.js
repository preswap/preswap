// Browser wallet (EIP-1193: MetaMask, Rabby, OKX, Coinbase…). The site never sees keys: the wallet shows and signs each step.
const CHAIN = {
  chainId: '0x1237', // 4663
  chainName: 'Robinhood Chain',
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: ['https://rpc.mainnet.chain.robinhood.com'],
  blockExplorerUrls: ['https://robinhoodchain.blockscout.com'],
};
// Contracts a prepared step may call. Anything else is refused in the browser, even if the server says otherwise.
const ALLOWED_TO = new Set([
  '0x8876789976decbfcbbbe364623c63652db8c0904', // Uniswap Universal Router (Robinhood Chain)
  '0x000000000022d473030f116ddee9f6b43ac78ba3', // Permit2
  '0xc2bc9a3fe6c4ce8c2f7eb4655b0869b01d8c93c9', // HookrRouter
  '0x70a66adf39b5c9ffee4a9f081c182edfbb7dbd0c', // HookrLauncher (core)
  '0x1cf2748a6670572425eabf9ab9e5bc4eb2eb8ef4', // HookrLauncher (release)
]);
// an ERC-20 approve to any token is fine only when the spender is one of these
const ALLOWED_SPENDER = new Set(['0x000000000022d473030f116ddee9f6b43ac78ba3', '0xc2bc9a3fe6c4ce8c2f7eb4655b0869b01d8c93c9', '0x70a66adf39b5c9ffee4a9f081c182edfbb7dbd0c', '0x1cf2748a6670572425eabf9ab9e5bc4eb2eb8ef4']);
const APPROVE = '0x095ea7b3';

const listeners = new Set();
export const wallet = { account: null, chainId: null };
const eth = () => window.ethereum ?? null;
const emit = () => listeners.forEach((f) => { try { f(wallet); } catch { /* ignore */ } });
export const onWallet = (f) => { listeners.add(f); return () => listeners.delete(f); };
export const hasWallet = () => Boolean(eth());

// wallet messages are third-party text: keep them short and plain
export const say = (e) => String(e?.message || e || 'Wallet error').replace(/\s+/g, ' ').slice(0, 160);
export const rejected = (e) => e?.code === 4001 || /reject|denied|cancel/i.test(String(e?.message));
const same = (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase();

export async function connect() {
  const p = eth();
  if (!p) throw new Error('No browser wallet found. Install MetaMask, Rabby or another wallet, then reload.');
  try {
    const [a] = await p.request({ method: 'eth_requestAccounts' });
    wallet.account = a ?? null;
    wallet.chainId = await p.request({ method: 'eth_chainId' });
  } catch (e) { throw new Error(rejected(e) ? 'You cancelled the connection in your wallet.' : say(e)); }
  emit();
  return wallet.account;
}

export async function ensureChain() {
  const p = eth();
  const id = await p.request({ method: 'eth_chainId' });
  if (id?.toLowerCase() === CHAIN.chainId) return;
  try {
    await p.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: CHAIN.chainId }] });
  } catch (e) {
    if (e?.code !== 4902 && !/unrecognized|not added|unknown chain/i.test(String(e?.message))) throw new Error(rejected(e) ? 'You kept your wallet on another network. Switch to Robinhood Chain to continue.' : say(e));
    await p.request({ method: 'wallet_addEthereumChain', params: [CHAIN] });
  }
  const now = await p.request({ method: 'eth_chainId' });
  if (now?.toLowerCase() !== CHAIN.chainId) throw new Error('Your wallet is not on Robinhood Chain. Switch to it and try again.');
  wallet.chainId = CHAIN.chainId;
  emit();
}

/** Pure: is this prepared step one the site is allowed to ask for? */
export function stepAllowed(s) {
  const to = String(s?.to || '').toLowerCase();
  if (ALLOWED_TO.has(to)) return true;
  const data = String(s?.data || '').toLowerCase();
  if (data.startsWith(APPROVE) && data.length === 138 && (!s.value || BigInt(s.value) === 0n)) {
    return ALLOWED_SPENDER.has('0x' + data.slice(34, 74));
  }
  return false;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function receipt(hash, timeoutMs = 300_000) {
  const p = eth();
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const r = await p.request({ method: 'eth_getTransactionReceipt', params: [hash] }).catch(() => null);
    if (r) return r;
    await sleep(1500);
  }
  return null; // still pending: never treated as failed, never re-sent
}

/**
 * Send prepared steps in order. Each step waits for its receipt before the next (an approval must be mined before the swap).
 * plan: { from }. Refuses if the connected account is not the one the steps were built for; the chain is re-checked before each step.
 * onStep(i, state, info) with state: 'sign' | 'pending' | 'done' | 'failed' | 'stuck'.
 * A thrown error carries `sent` (how many transactions went out). Once anything is sent the caller must never offer a resend.
 */
export async function sendSteps(steps, onStep = () => {}, plan = {}) {
  const p = eth();
  if (!p) throw Object.assign(new Error('No browser wallet found.'), { sent: 0 });
  if (!wallet.account) await connect();
  if (steps.some((s) => !stepAllowed(s))) throw Object.assign(new Error('A step calls a contract this site does not trade through. Nothing was sent.'), { sent: 0 });
  let sent = 0;
  const hashes = [];
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i];
    try { await ensureChain(); } catch (e) { throw Object.assign(e, { sent, step: i }); }
    const [acct] = await p.request({ method: 'eth_accounts' }).catch(() => [null]);
    if (!acct || (plan.from && !same(acct, plan.from))) {
      throw Object.assign(new Error(`This was built for ${String(plan.from).slice(0, 6)}…${String(plan.from).slice(-4)}, but your wallet is on another account now. Review it again.`), { sent, step: i, stale: true });
    }
    onStep(i, 'sign');
    let hash;
    try {
      hash = await p.request({ method: 'eth_sendTransaction', params: [{ from: acct, to: s.to, data: s.data, value: s.value || '0x0', chainId: CHAIN.chainId, ...(s.gas ? { gas: s.gas } : {}) }] });
    } catch (e) {
      onStep(i, 'failed', { error: rejected(e) ? 'You cancelled this step in your wallet.' : say(e) });
      throw Object.assign(new Error(rejected(e) ? 'Cancelled in wallet.' : say(e)), { step: i, sent, cancelled: rejected(e) });
    }
    sent++;
    onStep(i, 'pending', { hash });
    const r = await receipt(hash);
    if (!r) { onStep(i, 'stuck', { hash }); throw Object.assign(new Error('Still pending after 5 minutes. Check it in the explorer and do not send it again.'), { step: i, sent, hash }); }
    if (r.status !== '0x1') { onStep(i, 'failed', { hash, error: 'Reverted on chain.' }); throw Object.assign(new Error('The transaction reverted on chain.'), { step: i, hash, sent }); }
    onStep(i, 'done', { hash });
    hashes.push(hash);
  }
  return hashes;
}

// keep the button and forms in step with the wallet
if (eth()) {
  eth().request({ method: 'eth_accounts' }).then(([a]) => { if (a) { wallet.account = a; emit(); } }).catch(() => {});
  eth().on?.('accountsChanged', (a) => { wallet.account = a?.[0] ?? null; emit(); });
  eth().on?.('chainChanged', (c) => { wallet.chainId = c; emit(); });
}
