# Preswap

**Check the token. Then trade it.** Free safety checks for Uniswap v4 pools and tokens on Robinhood Chain, with optional trading and token launches signed in your own wallet.

Live: https://preswap.cloud

Paste a token address, a v4 pool id, or a GeckoTerminal / DexScreener / explorer link. In a few seconds Preswap answers *can I sell it back*, *does it tax me* and *how much does the creator hold*; the full check follows.

## What it checks

| Check | How |
|---|---|
| First answers | Sell-back and tax from the token's own transfer code in `eth_simulateV1`, creator or owner share, top-pool liquidity. A few seconds. |
| Hook X-ray | Decodes the 14 permission bits in the hook address, reads proxy slots and `owner()`, checks Sourcify verification. |
| Buy-and-sell cost | Quotes a tiny buy and sell through the official V4Quoter at two sizes, so price impact is separated from a hidden cut. |
| Real swap vs quote | Sends the same trade through the Universal Router in `eth_simulateV1`. A hook that quotes well and executes badly shows up here. |
| Token transfer test | Runs the token's own transfer code (pool → fresh wallet → pool) to catch blacklists and transfer taxes, then sells again with the clock moved forward 1 hour, 1 day and 7 days. |
| Who can pull the liquidity | Reads every v4 LP position and its owner: burned, a contract, the pool creator, or a plain wallet. |
| Who holds the supply | Top holders from Transfer logs plus live balances, including the pool creator and wallets that bought in the launch window. |
| Admin switches | Matches function selectors in the token bytecode: tax, blacklist, pause, mint, limits. |
| Launch buyers | First swaps after pool creation: launch-block buys, the creator buying its own pool, quick flips. |
| Wallet check | Flags EIP-7702 delegations (the pattern sweeper bots use on hijacked wallets). |
| Launch Radar | New Robinhood Chain pools every 90 seconds, hook flags read automatically. |
| Size simulator | Quotes a buy and sell-back from $10 to $50,000 and finds the largest size under 1%, 3% and 10% cost. |
| Pons launch intel | For Pons v2 tokens: wallets exempted from the snipe tax, their holdings, the creator's other launches. |
| Launch-hook pools | Reads the frozen Launch Blocks of pools on the shared launch hook and lists every charge in plain words. |

## Command line and Node

```sh
npx preswap 0x378A50eaC56f45Fb74e4cE7F1962dbCA33515c14   # first answers, then the full check
npx preswap 0x… --fail-on D --json                      # for bots: exit 2 on D, F or ?
```

On npm as [`preswap`](https://www.npmjs.com/package/preswap). The source is in [cli/](cli/) (no dependencies, Node 18+) and calls the same API as the site.

## Act on it (optional, signed in your wallet)

- **Trade.** Buy or sell from a pool card. Pools on the shared launch hook go through that protocol's own router (built with its official MIT-licensed SDK); other v4 pools through Uniswap's Universal Router. The exact transaction is simulated from your wallet first and the minimum you receive is set from that simulation. Buys into a pool whose sell test failed are refused; D, F and unfinished grades need an explicit confirmation; sells are never blocked. Approvals are for the exact amount.
- **Launch.** `/launch` builds a token launch with Launch Blocks through a third-party launch contract on Robinhood Chain, simulates it from your wallet and lists every charge before you sign. Those contracts have no independent audit yet.
- **Watchlist.** Watch a token and Preswap re-runs the first answers every 5 minutes while a tab is open, alerting when selling breaks, tax rises, liquidity halves or the creator sells. The list stays in your browser.
- **Share card.** A 1200×675 PNG of the result, drawn in your browser.

Preswap never asks for a seed phrase or private key and never holds funds.

Grades run from A to F. A check that could not finish is shown as **?**, never as a pass. For a token, the headline grade is the worst of its biggest pools with real liquidity, so a clean side pool cannot hide a bad main one.

## Claims and the code behind them

Every claim on the site, and where to check it. Paths are in this repository.

| Claim on preswap.cloud | Where it runs |
|---|---|
| First answers in a few seconds: sell works, tax, owner/creator share, liquidity | `server/lib/quick.js` → `quickCheck`, `quickAnswers` |
| Sell and tax come from the token's own transfer code, simulated | `server/lib/chain.js` → `tokenTransferTest` (`eth_simulateV1`); `server/lib/scan.js` → `transferFindings` |
| Sell-back tested again after +1 hour, +1 day, +7 days | `server/lib/chain.js` → `tokenTransferTest` (block time moved forward with `blockOverrides`) |
| Hook X-ray: the 14 permission bits, proxy, owner, verified source | `server/lib/hooks.js` → `decodeFlags`, `analyzeBytecode`; `server/lib/scan.js` → `hookFindings` |
| Buy and sell cost at two sizes: price impact separated from a hidden cut | `server/lib/scan.js` → `feeTest`, `feeFindings` |
| Real swap through the Universal Router compared with the quote | `server/lib/exec.js` → `realSwap`, `execGap`; `server/lib/scan.js` → `execFindings` |
| Owner switches found in the bytecode (mint, blacklist, pause, fees…) | `server/lib/switches.js` → `findSwitches`, `switchFindings` |
| Who can pull the liquidity: owner of each v4 LP position | `server/lib/lp.js` → `lpOwnership`, `lpFindings` |
| Holder concentration, creator share, launch-window wallets | `server/lib/holders.js` → `holders`, `holderFindings` |
| Launch buyers: first swaps, creator self-buy, quick flips | `server/lib/scan.js` → `launchBuyers`, `launchFindings` |
| Pons v2 launch data (snipe-tax exempt wallets) | `server/lib/pons.js` → `ponsIntel`, `ponsFindings` |
| How much you can trade under a price impact | `server/lib/sizes.js` → `sizeCurve`, `maxSizeUnder` |
| A–F grade: the deepest pool sets it, a liquid trap pool pulls it down | `server/lib/scan.js` → `gradeOf`, `headlineOf` |
| New pools graded live (every 90 s) | `server/lib/radar.js` → `radarTick` |
| EIP-7702 wallet check | `server/lib/chain.js` → `walletInfo` (`/api/wallet`) |
| Buy is refused when the sell-back test fails; selling is never blocked | `server/lib/swap.js` → `gate`, `prepareAnySwap` |
| Nothing is signed by Preswap: your wallet signs every step | `web/js/wallet.js` (EIP-1193, chain 4663 only) |
| Watchlist alerts while the tab is open | `web/js/watch.js` |
| Share card drawn in your browser, no upload | `web/js/card.js` |
| Terminal and Node client | `cli/` (npm: `preswap`) |

What the site does **not** claim: a grade is not a promise, it cannot read intent, and simulations describe the moment of the check.

## Limits

- A hook can change behaviour after you check it. A grade describes the moment of the check.
- Watchlist alerts only run while a Preswap tab is open.
- Everything uses a public RPC and GeckoTerminal. Busy tokens can take about a minute for the deep check, and holder figures for tokens with long histories are lower bounds (the page says how much of the supply it could trace).
- Not financial advice. Stock tokens on Robinhood Chain are not available to US persons.

## Run it locally

Requires Node.js 22.13 or newer (uses the built-in `node:sqlite`).

```bash
npm install
cp .env.example .env      # set SITE_URL=http://localhost:5890 for local use
npm run local             # http://localhost:5890
npm test                  # unit tests
npm run test:live         # tests against Robinhood Chain mainnet (read-only)
```

No keys are needed to run it. The checks are read-only; trades and launches are only signed by the visitor's own wallet.

## API

Same-origin JSON endpoints used by the page (rate limited per IP):

- `GET /api/quick?q=<token>`: first answers (sell, tax, creator share, liquidity)
- `GET /api/scan?q=<token | pool id>`: quick check
- `GET /api/deep?q=<token | pool id>`: quick check plus LP owners, holders and real-swap test
- `GET /api/launch?q=<pool id>`: launch buyers
- `GET /api/wallet?q=<address>`: EIP-7702 check
- `GET /api/sizes?q=<pool id>&usd=<amount>`: size simulator
- `GET /api/radar`: newest pools
- `POST /api/swap`, `POST /api/launch-plan`, `POST /api/claims`: build unsigned, pre-simulated transactions for the caller's wallet (JSON body, same-origin only)

## Data sources

Robinhood Chain RPC, GeckoTerminal (network `robinhood`), Sourcify. No paid indexer.

## Credits

Data from GeckoTerminal, Sourcify and Robinhood Chain's public RPC. Open-source libraries are listed in `package.json`, each under its own license. Preswap is an independent project and is not affiliated with Robinhood.

## License

MIT
