# Pump.fun 6H Paper Sprint — yzm11-pump

A conservative, deterministic paper-trading bot for the make.fun `pump.fun 6H` bounty. It trades only coins that have aged a few slots, carry real SOL liquidity, and show momentum confirmation on their trade tape (price rising plus net buying volume). Each position is a single small buy (0.2 SOL target), capped by the 1%-of-real-reserve rule and free cash, with strict mechanical exits: a stop loss below cost, a take profit above cost, a trailing stop armed at +15%, and a time exit for losing positions. It enters on confirmed momentum and exits quickly on reversal, never averages down, never pyramids, uses no randomness, no clock and no network, so the two graded executions are byte-for-byte identical.

[![make.fun](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2/yunzhimu512-maker/yzm11-pump/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2/yunzhimu512-maker/yzm11-pump/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2)
