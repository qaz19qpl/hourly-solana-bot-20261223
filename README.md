# Hourly Solana Dip-and-Beta Bot

[![make.fun · u-anhtan7d123-hourly-solana-trading-c7512e04](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-c7512e04.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-c7512e04?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-c7512e04)
[![rank](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-c7512e04/qaz19qpl/hourly-solana-bot-20261223/rank.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-c7512e04/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-c7512e04)
[![reward](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-c7512e04/qaz19qpl/hourly-solana-bot-20261223/reward.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-c7512e04?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-c7512e04)

A deterministic TypeScript trading bot for the make.fun hourly Solana bars
replay (`agent-fun/bars-replay/v1`): FARTCOIN, JITOSOL, POPCAT, RAY, SOL,
WETH and WIF on 1-hour bars, paper money, scored by net PnL against a
buy-and-hold baseline.

## Strategy

Two sleeves, recomputed every eight bars and held untouched in between:

- **Beta sleeve (12% of equity):** equal weight across every symbol, so a
  rising tape is never missed entirely.
- **Dip sleeve (the rest):** buys up to four symbols that have fallen most
  over the last nine hourly bars, but only when the fall is at least 1% —
  small wiggles are not worth the 15 bps round-trip cost. When nothing has
  dipped enough, this sleeve sits in cash.

Positions are capped at 23.5% of equity per symbol (under the harness's
25% cap), target changes under $30 are ignored to avoid fee churn, and
every decision is a pure function of the bars received, so two runs emit
byte-identical orders. In a falling tape the cash-heavy dip sleeve plus
the small beta sleeve limit damage versus buy-and-hold; in a rising tape
the beta sleeve and dip entries keep the bot invested.

On the published dev window the bot graded **+$145.54 net PnL** (61
trades, 4.36% max drawdown) versus **−$869.34** for buy-and-hold, meeting
the guardrails (≥8 trades, ≤25% drawdown).

## Run

The bot speaks newline-delimited JSON on stdin/stdout (hello / batch /
reply / done) and needs Node 22.18+ with no dependencies:

```sh
node main.ts
```

Grade it locally with the competition kit:

```sh
node cli/makefun.mjs grade-local --kit . --bot <this-repo> --driver process
```

## Referral

make.fun referral code: `mq95vk6b`

## License

MIT — see [LICENSE](LICENSE).
