// app/src/components/chart/engine/ast/strategyRepaint.js
//
// ─── W9-T1 RULE 11: REPAINT-CLASS INPUTS REFUSE BROKER MODE BY NAME ─────────────
//
// A strategy's trades must be the same on every run. What this lane cannot say that of is refused in broker mode,
// `runtime:strategy-repaint`, naming the construct. Plots still draw: this is asked only of the broker retry
// (`pineRuntimeFrontend.js::buildRuntimeIr`), never of the indicator lane. Read off the SAME token stream the repaint
// classifier reads (`runtime/runtimeRepaint.js::lexRepaint`: comments and strings dropped), one lexer.
//
// ⭐⭐⭐ ENGINE 150 — READ ON TRADINGVIEW, every trade, fill and report number equal (NYSE:RDDT daily, 693 bars from the listing):
//   · a weekly or monthly value, with look-ahead off and on, own symbol and another (`hist-check-419`, `-420`, `-423`, `-424`);
//   · `barstate.islast`, `.islastconfirmedhistory`, `.isconfirmed`, `.isrealtime` (false on every finished bar), and `strategy.close_all()` on the last bar (`-421`);
//   · `timenow`, and `varip`, which is `var` in a strategy that runs once a bar (`-422`).
// ⚰️ All of them were refused wherever they stood, which refused 56 of 1,375 community scripts for that alone. An order that
// hangs on a requested value the newest bar cannot know yet is not placed from that bar (`vm.js`, `ordersUntil`).
// ⛔ Still refused: intraday lists, and `varip` in a strategy that runs more than once a bar.
import { lexRepaint } from '../runtime/runtimeRepaint.js'

export const STRATEGY_REPAINT_GUARD = 'runtime:strategy-repaint'

/** `strategy(…, calc_on_order_fills = true)`: the script runs again at a fill, or on every tick. */
const RUNS_AGAIN = new Set(['calc_on_order_fills', 'calc_on_every_tick'])

const isMark = (t, v) => !!t && t.k === 'p' && t.v === v

/** The first repaint-class construct in `source`, as a short name, or null. */
export function strategyRepaintConstruct(source) {
  let toks
  try { toks = lexRepaint(source) } catch { return 'an unreadable source' }
  const runsAgain = toks.some((t, i) => t.k === 'id' && RUNS_AGAIN.has(t.v) && isMark(toks[i + 1], '=')
    && !(toks[i + 2] && toks[i + 2].v === 'false'))
  for (let i = 0; i < toks.length; i += 1) {
    const t = toks[i]
    if (t.k !== 'id') continue
    if (t.v === 'varip' && runsAgain) return 'varip'
    if (t.v === 'request.security_lower_tf' && isMark(toks[i + 1], '(')) return t.v
  }
  return null
}
