# Security

The checks are read-only. Preswap holds no funds and never signs anything. Trading and launching are optional: the server builds an unsigned transaction, simulates it from the visitor's address with `eth_simulateV1`, and the visitor's own wallet shows and signs it.

## Reporting a problem

Two kinds of reports matter most:

1. **A wrong grade.** A pool or token that Preswap grades A or B while it blocks sells, takes a hidden cut, or lets someone pull the liquidity. Send the pool id or token address and what you observed on chain.
2. **A transaction that differs from its review**: a trade or launch whose recipient, amount, minimum output, approval or value is not what the review screen showed.
3. **A bug in the site or server**, for example a way to make it crash, leak data or serve someone else's content.

Open a GitHub issue for wrong grades. For anything that could be abused before it is fixed, use GitHub's private vulnerability reporting on this repository instead of a public issue, or send a direct message to the project's X account.

Please do not run load tests against https://preswap.cloud. It shares a public RPC rate limit with every user.

## Scope notes

- The official X account is the only one listed on https://preswap.cloud. There is no Preswap token unless the site and this README say so with a full contract address.
- Preswap will never ask for a seed phrase or private key. The only signatures it asks for are the trade or launch transactions you start yourself, shown by your own wallet.
- Trades on launch-hook pools and token launches use a third-party launch protocol's contracts, which have no independent audit yet.
