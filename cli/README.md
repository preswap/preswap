# preswap

Check a Robinhood Chain token or Uniswap v4 pool before you swap, from the terminal or from Node.
Same checks as [preswap.cloud](https://preswap.cloud): can you sell it back, does it tax you, how much the owner holds,
what each pool's hook is allowed to do, a simulated buy and sell, and an A–F grade.

Read-only. Nothing is signed or sent on chain. Not financial advice.

## Terminal

```sh
npx preswap 0x378A50eaC56f45Fb74e4cE7F1962dbCA33515c14     # token: first answers, then the full check
npx preswap https://www.geckoterminal.com/robinhood/pools/0x…  # links work too
npx preswap quick 0x…                                       # first answers only (a few seconds)
npx preswap wallet 0x…                                      # EIP-7702 delegation check
```

| Option | |
|---|---|
| `--json` | print the raw API answer |
| `--fail-on <A-F>` | exit with code 2 when the grade is this or worse, or `?` (for bots and scripts) |
| `--api <url>` | another Preswap server (default `https://preswap.cloud`, or `PRESWAP_API`) |

Exit codes: `0` done, `1` error, `2` grade hit `--fail-on`.

## Node (18+)

```js
import { quick, check, wallet, atOrWorse } from 'preswap';

const q = await quick('0x378A50eaC56f45Fb74e4cE7F1962dbCA33515c14');
console.log(q.answers.sell.label);      // "Sell: works"

const r = await check('0x378A50eaC56f45Fb74e4cE7F1962dbCA33515c14');
console.log(r.grade.letter);            // A–F, or "?" when a check could not finish
if (atOrWorse(r.grade.letter, 'D')) console.log('skip this one');
```

`check` takes up to about a minute on busy tokens; `quick` answers in a few seconds.
The public API is rate-limited per IP, so space out bulk checks.

## What a grade means

A grade sums up what the code is able to do and what a simulation returned at that moment.
It cannot read intent or see off-chain plans. A good grade is not a promise.

Source: [github.com/preswap/preswap](https://github.com/preswap/preswap) · MIT
