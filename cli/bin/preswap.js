#!/usr/bin/env node
import { quick, check, wallet, parseTarget, atOrWorse, clean, DEFAULT_API } from '../index.js';

const HELP = `preswap: check a Robinhood Chain token or Uniswap v4 pool before you swap

Usage
  preswap <token | pool id | link>     first answers, then the full check
  preswap quick <token | link>         first answers only (a few seconds)
  preswap wallet <address>             EIP-7702 delegation check

Options
  --json            print the raw API answer
  --fail-on <A-F>   exit with code 2 when the grade is this or worse (also when it is "?")
  --api <url>       use another Preswap server (default ${DEFAULT_API})
  -h, --help        this help
  -v, --version     version

Read-only: nothing is signed or sent on chain. Not financial advice.`;

const args = process.argv.slice(2);
const flag = (name) => { const i = args.indexOf(name); if (i < 0) return undefined; const v = args[i + 1]; args.splice(i, 2); return v; };
const has = (...names) => { let hit = false; for (const n of names) { const i = args.indexOf(n); if (i >= 0) { args.splice(i, 1); hit = true; } } return hit; };

const color = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code) => (s) => (color ? `\x1b[${code}m${s}\x1b[0m` : String(s));
const dim = paint('2'), bold = paint('1'), red = paint('31'), green = paint('32'), yellow = paint('33'), cyan = paint('36');
const byGrade = (l) => (l === 'A' || l === 'B' ? green : l === 'C' ? yellow : l === '?' ? dim : red);
const byState = (s) => (s === 'ok' ? green : s === 'warn' ? yellow : s === 'bad' ? red : dim);
const byLevel = (l) => (l === 'high' ? red : l === 'medium' ? yellow : l === 'low' ? cyan : dim);
const usd = (n) => (Number.isFinite(n) ? `$${Math.round(n).toLocaleString('en-US')}` : '—');

async function main() {
  if (has('-v', '--version')) {
    const { readFile } = await import('node:fs/promises');
    const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
    return console.log(pkg.version);
  }
  const json = has('--json');
  const failOn = flag('--fail-on');
  const api = flag('--api') || process.env.PRESWAP_API || DEFAULT_API;
  if (has('-h', '--help') || !args.length) { console.log(HELP); return; }
  if (failOn) atOrWorse('A', failOn); // validates the letter early
  const opts = { api };

  if (args[0] === 'wallet') {
    const w = await wallet(args[1], opts);
    if (json) return console.log(JSON.stringify(w, null, 2));
    console.log(`${bold(clean(w.address))}`);
    if (w.eip7702) console.log(red(`EIP-7702 delegation to ${clean(w.delegate)}. If you did not set this, treat the wallet as compromised.`));
    else console.log(green(w.isContract ? 'Contract address (no EIP-7702 delegation).' : 'No EIP-7702 delegation.'));
    console.log(dim(`nonce ${clean(w.nonce)}`));
    return;
  }

  const onlyQuick = args[0] === 'quick';
  if (onlyQuick && failOn) throw new Error('--fail-on needs a grade, which only the full check gives: drop "quick".');
  const target = parseTarget(onlyQuick ? args[1] : args[0]);

  // first answers (tokens only; a pool id goes straight to the full check)
  if (target.length === 42) {
    try {
      const q = await quick(target, opts);
      if (json && onlyQuick) return console.log(JSON.stringify(q, null, 2));
      if (!json) {
        console.log(`${bold(clean(q.name || q.symbol || target))} ${dim(clean(q.symbol))}`);
        console.log(Object.values(q.answers || {}).map((a) => byState(a.state)(clean(a.label))).join(dim('  ·  ')));
      }
    } catch (e) { if (onlyQuick) throw e; if (!json) console.log(dim(`First answers unavailable: ${clean(e.message)}`)); }
    if (onlyQuick) return;
  } else if (onlyQuick) throw new Error('quick takes a token address; pass a pool id without "quick" for the full check.');

  if (!json) process.stdout.write(dim('Running the full check (up to a minute)…\n'));
  const r = await check(target, opts);
  if (json) console.log(JSON.stringify(r, null, 2));
  else {
    const g = r.grade?.letter ?? '?';
    if (r.kind === 'pool') {
      // a single pool: its own grade and findings
      console.log(`\n${byGrade(g)(bold(` ${clean(g)} `))}  ${bold(clean(r.pool?.name || target))}  ${dim(usd(r.pool?.liquidityUsd) + ' liquidity')}`);
      for (const f of (r.findings || []).filter((x) => x.level !== 'info')) console.log(`  ${byLevel(f.level)(clean(f.level).toUpperCase().padEnd(6))} ${clean(f.title)}`);
    } else {
    const name = r.token?.name ? `${clean(r.token.name)} ${dim(clean(r.token.symbol))}` : target;
    console.log(`\n${byGrade(g)(bold(` ${clean(g)} `))}  ${bold(name)}`);
    const main = (r.pools || []).find((p) => p.pool?.address === r.headlinePool);
    if (main) console.log(dim(`Grade set by ${clean(main.pool.name)} (${usd(main.pool.liquidityUsd)} liquidity)`));
    const tf = (r.tokenFindings || []).filter((f) => f.level !== 'info');
    if (tf.length) { console.log(`\n${bold('Token')}`); for (const f of tf) console.log(`  ${byLevel(f.level)(clean(f.level).toUpperCase().padEnd(6))} ${clean(f.title)}`); }
    if ((r.pools || []).length) {
      console.log(`\n${bold('Pools')}`);
      for (const p of r.pools.slice(0, 8)) {
        const l = p.grade?.letter ?? '?';
        const top = (p.findings || []).find((f) => f.level === 'high') || (p.findings || []).find((f) => f.level === 'medium');
        console.log(`  ${byGrade(l)(clean(l))}  ${clean(p.pool?.name).padEnd(22)} ${usd(p.pool?.liquidityUsd).padStart(12)}  ${top ? dim(clean(top.title)) : ''}`);
      }
    }
    }
    const link = `${api.replace(/\/+$/, '')}/?q=${target}`;
    console.log(`\n${dim('Full report:')} ${link}\n${dim('Not financial advice.')}`);
  }
  if (failOn && atOrWorse(r.grade?.letter ?? '?', failOn)) process.exitCode = 2;
}

main().catch((e) => { console.error(red(`preswap: ${clean(e.message)}`)); process.exitCode = 1; });
