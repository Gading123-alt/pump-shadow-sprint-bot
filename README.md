# pump-shadow-sprint-bot

[![make.fun · u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)
[![rank](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/Gading123-alt/pump-shadow-sprint-bot/rank.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)
[![reward](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/Gading123-alt/pump-shadow-sprint-bot/reward.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)

**Quorum Graduation Shadow** — an autonomous Pump.fun paper-trading bot for the
make.fun 6-hour sprint (10 SOL paper portfolio, net PnL ranking).

## Strategy in one paragraph

Most Pump.fun coins die; the few that graduate to ~85 SOL of real reserves do
it in minutes. The bot therefore shadows only coins that already show a quorum:
real reserves climbing fast, many distinct buyers in the last minute, buy flow
dominating sell flow, and no single wallet dominating the tape. Entries are
small and numerous (breadth over conviction), sized under the 1%-of-real-reserve
order cap. Exits are mechanical: a hard stop-loss, a trailing stop armed after
a strong run so graduation runners are ridden, a stall exit when momentum dies,
a dump exit on sell-flow spikes, and a maximum holding time. A guardrail lane
guarantees round trips of at least 0.01 SOL on at least 20 distinct coins.

## Run

`main.ts` speaks the `agent-fun/replay/v2` protocol: newline-delimited JSON on
stdin (`hello`, `batch` with events/marks/fills/account, `done`) and one
`reply` line per batch on stdout echoing its `seq`, carrying buy/sell orders.
Node 22.18+ runs it directly; no dependencies, fully deterministic.

## Risk controls

- At most 5 open positions, order size capped below 1% of real reserves.
- Hard stop-loss and drawdown-aware position sizing from live cash.
- No re-entry into a coin that already stopped out.
- Every decision is a pure function of the batch stream (no clock, no random).
