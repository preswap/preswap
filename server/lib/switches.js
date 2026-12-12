// What can the owner still change? Function selectors found in the token's bytecode, matched to known admin switches.
import { toFunctionSelector } from 'viem';

/** Pure: every 4-byte value pushed by PUSH4 in the bytecode (function dispatch tables use PUSH4 <selector>). */
export function pushedSelectors(code) {
  const hex = (code || '0x').replace(/^0x/, '').toLowerCase();
  const out = new Set();
  for (let i = 0; i < hex.length; i += 2) {
    const op = parseInt(hex.substr(i, 2), 16);
    if (op === 0x63) out.add('0x' + hex.substr(i + 2, 8));
    if (op >= 0x60 && op <= 0x7f) i += (op - 0x5f) * 2;
  }
  return out;
}

// [group, plain-English power, severity, signatures]
const GROUPS = [
  ['tax', 'change the buy/sell tax', 'high', ['setFee(uint256)', 'setFees(uint256,uint256)', 'setTax(uint256)', 'setTaxes(uint256,uint256)', 'setBuyTax(uint256)', 'setSellTax(uint256)',
    'setBuyFee(uint256)', 'setSellFee(uint256)', 'setTaxFeePercent(uint256)', 'updateFees(uint256,uint256)', 'setSellFees(uint256,uint256,uint256)', 'setBuyFees(uint256,uint256,uint256)',
    'updateSellFees(uint256,uint256,uint256)', 'updateBuyFees(uint256,uint256,uint256)', 'setFee(uint256,uint256)', 'setTaxRates(uint256,uint256)']],
  ['blacklist', 'block specific wallets from selling', 'high', ['blacklist(address)', 'addToBlacklist(address)', 'setBlacklist(address,bool)', 'blacklistAddress(address,bool)',
    'addBots(address[])', 'setBots(address[],bool)', 'setBot(address,bool)', 'addBot(address)', 'blockBots(address[])', 'setSniper(address,bool)', 'manageBlacklist(address[],bool)',
    'updateBlacklist(address,bool)', 'addBlacklist(address)', 'setIsBlacklisted(address,bool)']],
  ['pause', 'pause or stop all trading', 'high', ['pause()', 'setTradingEnabled(bool)', 'setTrading(bool)', 'disableTrading()', 'setSwapEnabled(bool)', 'toggleTrading()',
    'setTradingOpen(bool)', 'stopTrading()']],
  ['mint', 'create new tokens', 'high', ['mint(address,uint256)', 'mint(uint256)', 'mintTo(address,uint256)']],
  ['limits', 'cap how much a wallet can sell or hold', 'medium', ['setMaxTxAmount(uint256)', 'setMaxWalletSize(uint256)', 'setMaxWallet(uint256)', 'setMaxTx(uint256)',
    'updateMaxTxnAmount(uint256)', 'updateMaxWalletAmount(uint256)', 'setMaxSellAmount(uint256)', 'setMaxTxPercent(uint256)', 'setCooldown(uint256)', 'setCooldownEnabled(bool)']],
  ['exempt', 'exempt chosen wallets from tax and limits', 'low', ['excludeFromFee(address)', 'excludeFromFees(address,bool)', 'setExcludedFromFee(address,bool)',
    'setIsFeeExempt(address,bool)', 'excludeFromMaxTransaction(address,bool)', 'setWhitelist(address,bool)', 'setIsTxLimitExempt(address,bool)']],
  ['trading-open', 'decide when trading opens (whitelist-only until then)', 'low', ['enableTrading()', 'openTrading()', 'startTrading()', 'launch()']],
];
const INDEX = GROUPS.map(([key, power, sev, sigs]) => ({ key, power, sev, sels: new Map(sigs.map((s) => [toFunctionSelector(`function ${s}`), s])) }));

/** Pure: which admin switches does this bytecode carry? */
export function findSwitches(...codes) {
  const sels = new Set(codes.flatMap((c) => [...pushedSelectors(c)]));
  return INDEX.map((g) => ({ key: g.key, power: g.power, sev: g.sev, functions: [...g.sels].filter(([sel]) => sels.has(sel)).map(([, sig]) => sig) }))
    .filter((g) => g.functions.length);
}

/** Pure: findings. Switches only matter while someone holds the keys. */
export function switchFindings(switches, owner) {
  const F = (level, code, title, detail) => ({ level, code, title, detail });
  if (!switches?.length) return [];
  const renounced = owner === '0x0000000000000000000000000000000000000000';
  const names = (g) => g.functions.map((f) => f.split('(')[0]).join(', ');
  if (renounced) return [F('info', 'switches-renounced', 'Admin functions exist, ownership renounced',
    `The code has ${switches.map((g) => g.key).join(', ')} controls, but owner() is the zero address. Other roles may still exist.`)];
  return switches.map((g) => F(owner ? g.sev : g.sev === 'high' ? 'medium' : 'low', `switch-${g.key}`, `The owner can ${g.power}`,
    `Found in the code: ${names(g)}. ${owner ? 'Ownership is not renounced.' : 'No standard owner() was found, so a different role may control it.'} Passing a sell test today does not stop this later.`));
}
