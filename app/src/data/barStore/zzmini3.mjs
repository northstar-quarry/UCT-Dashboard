import * as head from './reducer'
import * as one from './zzone_reducer'
import * as two from './zztwo_reducer'
import * as old from './zzold_reducer'
import { world, play } from './zzrule.shared'
const VS = { old: [old, 0], head: [head, 0], one: [one, 0], two: [two, 0], onejust: [one, 1], twojust: [two, 1] }
const N = Number(process.argv[2] || 12)
for (const tf of ['1', '5', '60']) {
  const sum = {}; let ends = {}, shown = 0
  for (let seed = 1; seed <= N; seed++) {
    const W = [world(seed * 31 + Number(tf), tf), world(seed * 31 + Number(tf), tf, { just: true })], r = {}
    for (const v in VS) { const x = r[v] = play(VS[v][0], W[VS[v][1]]); sum[v] ??= { back: 0, wrong: 0, short: 0, missing: 0 }; for (const k in sum[v]) sum[v][k] += x[k]; if (x.end.length) ends[v] = (ends[v] || 0) + 1 }
    if (shown < 2 && r.two.end.length) { shown++; console.log('END', JSON.stringify(W[0].info), JSON.stringify(r.two.end[0])) }
    if (seed <= 1) console.log(tf, 'events', W[0].events.length, W[1].events.length, 'kinds', JSON.stringify(W[0].events.reduce((q, e) => { q[e.a.type] = (q[e.a.type] || 0) + 1; return q }, {})), JSON.stringify(W[0].info))
  }
  for (const v in sum) console.log(tf, v.padEnd(8), Object.entries(sum[v]).map(([k, x]) => `${k} ${Math.round(x)}`).join('  '), 'end wrong', ends[v] || 0)
}
