import { reduce, initialState } from './reducer'
import { reduce as reduceOld, initialState as initialOld } from './zzold_reducer'
import { keyOf } from './types'
import { etUnix } from './__fixtures__/seededSeries'
const T = (min) => etUnix('2026-11-10', min), NOW = T(612) * 1000 + 20_000, ctx = { nowMs: NOW, streamLive: true }
const K5 = keyOf({ sym: 'SIM', tf: '5' })
const bar = (t, o = {}) => ({ t, o: 100, h: 101, l: 99, c: 100.5, v: 500, ...o })
const answer = (dev, extra = {}) => ({ type: 'rest-full', payload: { bars: [bar(T(600)), bar(T(605))], contract: 1, grid: 'eth-clock', session: 'rth', cache_key: 'b1:SIM:5:eth-clock', series_rev: NOW, history_rev: 5, verified_through: T(612), tail_status: 'verified', complete_through: T(605), developing: dev && { ...bar(T(610)), ...dev }, ...extra } })
const frame = (o, t = T(610)) => ({ type: 'push-bar', event: { t, o: 100, h: 101, l: 99, c: 100.9, v: 180, trade_ts: NOW - 400, ...o } })
const OLD = answer({ c: 100.1, v: 90, rev: NOW - 60_000 }, { series_rev: NOW - 60_000, verified_through: T(611) })
const show = (s) => `${s.developing.c} v${s.developing.v} ${s.developing.src} rev ${s.developing.rev == null ? null : s.developing.rev - NOW}`
for (const [n, red, init] of [['new', reduce, initialState], ['old', reduceOld, initialOld]]) {
  const run = (...a) => a.reduce((s, x) => red(s, x, x.ctx ?? ctx), init(K5, ctx))
  const cold = answer({ c: 100.6, v: 160, rev: NOW })                         // written by the ask itself
  const covered = answer({ c: 100.6, v: 160, rev: T(612) * 1000 + 2000 }, { series_rev: T(612) * 1000 + 2000 })   // its last write, 18 s ago
  console.log(n, '| frame WITH a rev, then the cold answer   ', show(run(OLD, frame({ rev: NOW - 300 }), cold)))
  console.log(n, '| frame WITH a rev, then the covered answer', show(run(OLD, frame({ rev: NOW - 300 }), covered)))
  console.log(n, '| first frame, NO rev, then the cold answer   ', show(run(OLD, frame({}), cold)))
  console.log(n, '| first frame, NO rev, then the covered answer', show(run(OLD, frame({}), covered)))
  console.log(n, '| no copy before: first frame, NO rev, covered answer', show(run(answer(null), frame({}), covered)))
  console.log(n, '| the cold answer, then the first frame, NO rev, then a frame written before the answer', show(run(OLD, cold, frame({}), frame({ c: 100.95, v: 181, rev: NOW - 100, trade_ts: NOW - 150 }))))
}
