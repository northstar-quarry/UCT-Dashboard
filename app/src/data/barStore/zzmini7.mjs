import * as head from './reducer'
import * as one from './zzone_reducer'
import * as two from './zztwo_reducer'
import * as old from './zzold_reducer'
import { world } from './zzrule.shared'
const VS = { old, head, one, two }
const [, , tf, seed, bucketAgo, from, to] = process.argv
const W = world(Number(seed) * 31 + Number(tf), tf)
const st = { old: old.initialState(W.key, { nowMs: W.events[0].at }), one: one.initialState(W.key, { nowMs: W.events[0].at }) }
const cur = W.start(W.open / 1000)
let T0 = cur; for (let i = 0; i > Number(bucketAgo); i--) T0 = W.start(T0 - 1); for (let i = 0; i < Number(bucketAgo); i++) T0 = W.end(T0)
const f = (b) => b ? `${b.src ?? ''} o${b.o?.toFixed(3)} h${b.h?.toFixed(3)} l${b.l?.toFixed(3)} c${b.c?.toFixed(4)} v${b.v} r${b.rev == null ? null : Math.round(b.rev - W.open)}` : '-'
console.log(JSON.stringify(W.info), 'bucket', new Date(T0 * 1000).toISOString(), 'ends at', W.end(T0) * 1000 - W.open, 'truth', f(W.truth(T0)))
let was = {}
for (const { at, a, ctx } of W.events) {
  const line = {}
  for (const v in st) {
    st[v] = VS[v].reduce(st[v], { ...a, key: W.key }, { nowMs: Math.floor(at), streamLive: ctx.live === true || (ctx.live !== false && W.isLive(at)) })
    const d = st[v].developing
    line[v] = d?.t === T0 ? 'DEV ' + f(d) : 'row ' + f(st[v].bars.find((b) => b.t === T0))
  }
  const ms = Math.round(at - W.open)
  if (ms < Number(from) || ms > Number(to)) { was = line; continue }
  const p = a.payload
  const inc = p ? (p.developing?.t === T0 ? 'dev ' + f(p.developing) : 'row ' + f(p.bars.find((b) => b.t === T0))) + ` srev ${p.series_rev - W.open} through ${p.verified_through == null ? null : p.verified_through * 1000 - W.open}` : a.event.t === T0 ? f({ ...a.event, src: a.type }) : null
  if (inc && (p || line.old !== was.old || line.one !== was.one)) console.log(ms, p ? 'ANSWER' : '', inc, '\n        old', line.old, '\n        one', line.one)
  was = line
}
