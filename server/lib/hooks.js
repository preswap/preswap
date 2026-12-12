// Pure helpers: decode v4 hook permission bits, scan EVM bytecode.
// Bit layout: https://github.com/Uniswap/v4-core/blob/main/src/libraries/Hooks.sol

export const FLAGS = [
  // bit, key, short label, what it means for a trader, severity for a trader
  [13, 'beforeInitialize', 'Before initialize', 'Runs code when the pool is created.', 'info'],
  [12, 'afterInitialize', 'After initialize', 'Runs code right after the pool is created.', 'info'],
  [11, 'beforeAddLiquidity', 'Before add liquidity', 'Can check or refuse new liquidity.', 'info'],
  [10, 'afterAddLiquidity', 'After add liquidity', 'Runs code after liquidity is added.', 'info'],
  [9, 'beforeRemoveLiquidity', 'Before remove liquidity', 'Can refuse or delay liquidity withdrawals.', 'low'],
  [8, 'afterRemoveLiquidity', 'After remove liquidity', 'Runs code after liquidity is withdrawn.', 'info'],
  [7, 'beforeSwap', 'Before swap', 'Can refuse a swap (for example only sells) or change the fee first.', 'medium'],
  [6, 'afterSwap', 'After swap', 'Runs code after every swap (rewards, burns, tracking).', 'info'],
  [5, 'beforeDonate', 'Before donate', 'Runs code before donations to LPs.', 'info'],
  [4, 'afterDonate', 'After donate', 'Runs code after donations to LPs.', 'info'],
  [3, 'beforeSwapReturnsDelta', 'Before swap returns delta', 'Can change how much you pay or receive — a hidden cut is possible.', 'high'],
  [2, 'afterSwapReturnsDelta', 'After swap returns delta', 'Can take part of your output after the swap — a hidden cut is possible.', 'high'],
  [1, 'afterAddLiquidityReturnsDelta', 'After add liquidity returns delta', 'Can change amounts when liquidity is added.', 'low'],
  [0, 'afterRemoveLiquidityReturnsDelta', 'After remove liquidity returns delta', 'Can take part of what LPs withdraw.', 'low'],
];

export const ZERO = '0x0000000000000000000000000000000000000000';
export const isAddress = (s) => typeof s === 'string' && /^0x[0-9a-fA-F]{40}$/.test(s);
export const isPoolId = (s) => typeof s === 'string' && /^0x[0-9a-fA-F]{64}$/.test(s);

/** Decode the lowest 14 bits of a hook address into permission flags. */
export function decodeFlags(hook) {
  if (!isAddress(hook)) throw new Error('bad hook address');
  const bits = parseInt(hook.slice(-4), 16) & 0x3fff;
  const flags = FLAGS.filter(([bit]) => (bits >> bit) & 1).map(([bit, key, label, plain, severity]) => ({
    bit, key, label, plain, severity,
  }));
  return { bits, hex: '0x' + bits.toString(16).padStart(4, '0'), none: hook.toLowerCase() === ZERO, flags };
}

/**
 * Walk EVM bytecode opcode by opcode (skipping PUSH data) and report risky opcodes.
 * DELEGATECALL (0xf4) lets a contract run someone else's code with its own storage;
 * SELFDESTRUCT (0xff) and CALLCODE (0xf2) are legacy footguns.
 */
export function analyzeBytecode(code) {
  const hex = (code || '0x').replace(/^0x/, '').toLowerCase();
  const out = { size: hex.length / 2, delegatecall: false, selfdestruct: false, callcode: false,
    minimalProxy: null, eip7702: null };
  if (!hex.length) return out;
  if (hex.startsWith('ef0100') && hex.length === 46) { out.eip7702 = '0x' + hex.slice(6); return out; }
  // EIP-1167 minimal proxy: 363d3d373d3d3d363d73<addr>5af43d82803e903d91602b57fd5bf3
  const mp = hex.match(/^363d3d373d3d3d363d73([0-9a-f]{40})5af43d82803e903d91602b57fd5bf3$/);
  if (mp) out.minimalProxy = '0x' + mp[1];
  for (let i = 0; i < hex.length; i += 2) {
    const op = parseInt(hex.substr(i, 2), 16);
    if (op >= 0x60 && op <= 0x7f) { i += (op - 0x5f) * 2; continue; } // PUSH1..PUSH32
    if (op === 0xf4) out.delegatecall = true;
    else if (op === 0xff) out.selfdestruct = true;
    else if (op === 0xf2) out.callcode = true;
  }
  return out;
}

/** Convert a v4 lpFee (hundredths of a bip, 1e6 = 100%) to a percent number. */
export const feePct = (fee) => Number(fee) / 10_000;
export const DYNAMIC_FEE = 0x800000;

/** Price of currency1 in currency0 units, per whole token, from sqrtPriceX96. */
export function priceFromSqrt(sqrtPriceX96, dec0, dec1) {
  const s = Number(BigInt(sqrtPriceX96)) / 2 ** 96;
  return s * s * 10 ** (dec0 - dec1); // token1 per token0
}
