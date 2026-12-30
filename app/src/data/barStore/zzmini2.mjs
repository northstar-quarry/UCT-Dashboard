import { reduce, initialState } from './zzone_reducer'
import { reduce as reduceOld, initialState as initialOld } from './zzold_reducer'
import { keyOf } from './types'
import { etUnix } from './__fixtures__/seededSeries'
const T = (min) => etUnix('2026-11-10', min), roll = T(610) * 1000
const K5 = keyOf({ sym: 'SIM', tf: '5' })
const bar = (t, o = {}) => ({ t, o: 100, h: 101, l: 99, c: 100.5, v: 500, ...o })
const at = (ms) => ({ nowMs: roll + ms, streamLive: true })
// an answer at the roll + 1.5 s: the market's newest stored minute is 10:09, this name's own is still 10:08. bars_live_store.proven_through_s:
// own = _own_last["5"] + 300 = the bucket's END although 10:09 is not in it, capped by the market's = 10:10:00
const asked = (row, through, o = {}) => ({ type: 'rest-full', ctx: at(o.at ?? 1500), payload: { bars: row ? [bar(T(600)), bar(T(605), row)] : [bar(T(600))], contract: 1, grid: 'eth-clock', session: 'rth', cache_key: 'b1:SIM:5:eth-clock',
  series_rev: roll + (o.rev ?? -57_000), history_rev: 5, verified_through: through, tail_status: 'current', complete_through: T(605), developing: o.dev ?? null } })
const before = asked(null, T(608), { rev: -90_000, at: -80_000, dev: { ...bar(T(605)), c: 100.1, v: 300, rev: roll - 90_000 } })
const fin = (o = {}) => ({ type: 'push-final', event: { t: T(605), o: 100, h: 101, l: 99, c: 100.9, v: 500, trade_ts: roll - 100, final: true, ...o }, ctx: at(300) })
const short = { c: 100.4, v: 400 }
const row = (s) => { const b = s.bars.find((x) => x.t === T(605)); return b ? `${b.c} v${b.v} ${b.src}` : 'absent' }
for (const [n, red, init] of [['new rule + trade time', reduce, initialState], ['today', reduceOld, initialOld]]) {
  const run = (...a) => a.reduce((s, x) => red(s, x, x.ctx), init(K5, at(-90_000)))
  console.log(n, '| covered answer (last write 57 s ago), short, "proven" to 10:10:00:')
  console.log('    the closed candle WITHOUT rev, then the answer:', row(run(before, fin(), asked(short, T(610)))))
  console.log('    the answer, then the closed candle WITHOUT rev:', row(run(before, asked(short, T(610)), fin())))
  console.log('    the closed candle with its rev, then the answer:', row(run(before, fin({ rev: roll + 200 }), asked(short, T(610)))))
  console.log(n, '| a cold name (rev = the ask):')
  console.log('    the closed candle with its rev, then the answer:', row(run(before, fin({ rev: roll + 200 }), asked(short, T(610), { rev: 1500 }))))
  console.log('    the answer, then the closed candle with its rev:', row(run(before, asked(short, T(610), { rev: 1500 }), fin({ rev: roll + 200 }))))
}
