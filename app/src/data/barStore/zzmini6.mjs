import * as head from './reducer'
import * as one from './zzone_reducer'
import * as two from './zztwo_reducer'
import * as old from './zzold_reducer'
import { world, play } from './zzrule.shared'
const VS = { old, head, one, two }
const [, , tf, from, to, kind = 'wrong', ver = 'one'] = process.argv
const rows = []
for (let seed = Number(from); seed <= Number(to); seed++) {
  const W = world(seed * 31 + Number(tf), tf), r = {}
  for (const v in VS) r[v] = play(VS[v], W)
  const d = r[ver][kind] - r.old[kind]
  if (Math.abs(d) > 50) rows.push([Math.round(d), seed, W.info.place, 'liq ' + W.info.liq, W.info.cold ? 'cold' : '', W.info.covered ? '' : 'uncovered', 'breaks ' + W.info.breaks, Object.fromEntries(Object.keys(VS).map((v) => [v, Math.round(r[v][kind])])), kind === 'back' ? r[ver].first : kind === 'px' ? r[ver].firstPx : r[ver].firstWrong])
}
rows.sort((a, b) => b[0] - a[0])
for (const x of rows.slice(0, 8)) console.log(JSON.stringify(x))
console.log('...', rows.length, 'differ; better', rows.filter((x) => x[0] < 0).length, 'worse', rows.filter((x) => x[0] > 0).length)
