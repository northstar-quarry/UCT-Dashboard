// Reads the records `afterTheListing.measure.test.js` wrote and prints the tables of
// docs/plans/2026-12-22-pine-after-the-listing.md.   node afterTheListing.summary.mjs <dir> <chart> [--cases]
import fs from 'node:fs'
import path from 'node:path'

const [dir, chart, flag] = process.argv.slice(2)
const parts = fs.readdirSync(dir).filter((f) => new RegExp(`^${chart.replace('.', '\\.')}-\\d+\\.json$`).test(f)).map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')))
const rows = parts.flatMap((p) => p.rows).sort((a, b) => (a.f < b.f ? -1 : 1))
const { n, starts } = parts[0]
const tally = (list, key) => list.reduce((o, r) => { const k = key(r); o[k] = (o[k] || 0) + 1; return o }, {})
console.log(chart, `${n} bars, starts ${starts.join(' ')}, ${rows.length} scripts`)
console.log('lane', tally(rows, (r) => `${r.lane}${r.history ? ` (${r.history})` : ''}`))
const ours = rows.filter((r) => r.history === 'listing')
const refused = ours
const kind = (r) => {
  const state = (r.vars || []).length > 0 || (r.carried || []).length > 0
  return state && r.objects ? 'both' : state ? 'carried state only' : r.objects ? 'drawings only' : 'neither (own functions / history of a plain name)'
}
console.log('late answer', tally(ours, (r) => `${r.lane}: ${r.late}`))
for (const lane of ['runtime', 'drawings-half']) {
  const l = refused.filter((r) => r.lane === lane)
  console.log(lane, 'refused', l.length, tally(l, kind), 'another form draws', l.filter((r) => r.otherForm).length, 'no other form', tally(l.filter((r) => !r.otherForm), kind))
}
console.log('truth', tally(refused, (r) => r.truth))
const ran = refused.filter((r) => r.truth === 'ran' && r.lateRuns)
console.log('could run', ran.length, 'late runs stopped', ran.flatMap((r) => r.lateRuns).filter((L) => L.err).length)
for (let i = 0; i < 3; i += 1) {
  const L = ran.map((r) => ({ r, L: r.lateRuns[i] })).filter((x) => !x.L.err)
  const plots = L.filter((x) => x.r.lane === 'runtime')
  const settledBy = (x, frac) => Object.values(x.L.perKey).every((m) => m.settled <= (n - x.L.K) * frac)
  console.log(`start ${starts[i + 1]}: ran ${L.length}; all series equal at the end ${plots.filter((x) => settledBy(x, 0.99)).length} of ${plots.length}, by half way ${plots.filter((x) => settledBy(x, 0.5)).length},`
    + ` parted again ${plots.filter((x) => Object.values(x.L.perKey).some((m) => m.left > 0)).length}; drawings the same at the end ${L.filter((x) => x.L.drawings === 'same').length} of ${L.filter((x) => x.L.drawings).length}, from half way or before ${L.filter((x) => x.L.drawFrom !== null && x.L.drawFrom - x.L.K <= (n - x.L.K) / 2).length};`
    + ` memory at the end ${JSON.stringify(tally(L, (x) => x.L.end))}`)
}
const RULES = ['outputs', 'stateExact', 'stateSoft']
const isWrong = (v) => Object.keys(v.wrong).length > 0 || (v.drawings && v.drawings !== 'right' && v.drawings !== 'withheld')
for (const [name, apart] of [['far apart', (p) => p.b - p.a !== 251], ['251 bars apart', (p) => p.b - p.a === 251]]) for (const rule of RULES) {
  const all = ran.flatMap((r) => r.pairs.filter(apart).map((p) => ({ r, p, v: p.rules[rule] })))
  // the switched-off check also refused a script whose two runs met only in the second half of the chart
  const v = all.filter((x) => x.v && x.v.from <= x.p.b + Math.floor((n - x.p.b) / 2))
  const bad = v.filter((x) => isWrong(x.v))
  console.log(`${name}, rule ${rule}: pairs ${all.length}, drawn ${v.length} (${new Set(v.map((x) => x.r.f)).size} scripts), wrong ${bad.length} (${new Set(bad.map((x) => x.r.f)).size} scripts)`)
  if (flag === '--cases') for (const x of bad) console.log(`   ${x.r.f} ${x.p.a}/${x.p.b} from ${x.v.from} ${Object.entries(x.v.wrong).slice(0, 3).map(([k, w]) => `${k}: ${w.bars} bars, first bar ${w.first[0]} ${w.first[1]} not ${w.first[2]}`).join('; ')} | drawings ${x.v.drawings}`)
}
const pr = ran.filter((r) => r.poisonRule)
const pbad = pr.filter((r) => isWrong({ wrong: r.poisonRule.wrong, drawings: r.poisonRule.drawings }))
console.log(`rule wrong-memory: released ${pr.length}, wrong ${pbad.length}: ${pbad.map((r) => r.f).join(', ')}`)
if (flag === '--cases') console.log('released by wrong-memory:', pr.map((r) => `${r.f} from ${r.poisonRule.from}`).join(', '))
if (flag === '--scripts') for (const r of refused) console.log(r.f, r.lane, kind(r), r.otherForm ? 'other form' : '', r.truth, (r.vars || []).join(','), JSON.stringify((r.lateRuns || []).map((L) => L.err || [Math.max(0, ...Object.values(L.perKey).map((m) => m.settled)), L.drawings === 'same' ? 'same' : L.drawings ? 'differ' : '-', L.end, L.endNames])))
for (let i = 0; i < 3; i += 1) {
  const g = ours.filter((r) => r.lane === 'runtime').map((r) => ({ r, p: r.production && r.production[i] })).filter((x) => x.p && !x.p.err)
  const real = (x) => Object.values(x.p.per).some((v) => !v.hidden && v.drawn && !v.flat)
  const seen = (x) => Object.values(x.p.per).filter((v) => !v.hidden && v.drawn)
  const whole = (x) => Object.values(x.p.per).filter((v) => !v.hidden && v.could).every((v) => v.drawn >= 0.5 * v.could)
  if (g.length) console.log(`production from ${starts[i + 1]}: draws ${g.length} (${g.filter(real).length} more than level lines; ${g.filter((x) => real(x) && !x.r.otherForm).length} of those with no other form), wrong ${g.filter((x) => Object.values(x.p.per).some((v) => v.wrong)).length}, bars ${g.reduce((c, x) => c + seen(x).reduce((d, v) => d + v.drawn, 0), 0)}, `
    + `every line for half its bars or more ${g.filter(whole).length}: ${g.map((x) => `${x.r.f.split('__')[0]}${!real(x) ? ' (level lines only)' : whole(x) ? '' : ' (part)'}${x.r.otherForm ? ' (other form)' : ''}`).join(', ')}`)
}
