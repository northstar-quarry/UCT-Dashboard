// The tables of `everythingDrawn.measure.test.js`: how many of the committed scripts draw everything, something or
// nothing, the reasons of the rest, and (with a second directory) every script whose picture moved between two runs.
//   node everythingDrawn.summary.mjs <dir> [<later dir>] [--why]
import fs from 'node:fs'
import path from 'node:path'

const dirs = process.argv.slice(2).filter((a) => !a.startsWith('--'))
const WHY = process.argv.includes('--why')
const read = (d) => new Map(fs.readdirSync(d).filter((f) => /^rows-.*\.json$/.test(f)).sort()
  .flatMap((f) => JSON.parse(fs.readFileSync(path.join(d, f), 'utf8'))).map((r) => [r.f, r]))

/** What one row does not draw, in words; `[]` = everything it writes is drawn on this chart. */
export function missing(r) {
  if (r.threw) return ['the door threw']
  if (!r.attached) return [`refused ${(r.declined && r.declined.code) || (r.refusal && r.refusal.guard)}`]
  const out = []
  if (r.runThrew) out.push(`run ${r.runThrew}`)
  for (const e of new Set(Object.values(r.errors || {}))) out.push(`column ${e.slice(0, 110)}`)
  if (r.objects && r.objects.status !== 'ok') out.push(`drawings ${r.objects.guard}`)
  if (r.objects && r.objects.held.length) out.push(`drawings held ${r.objects.held}`)
  const half = r.half && r.half.state === 'served'
  if (!half && r.host && (r.host.unknown || Object.keys(r.host.by).length)) out.push(`host drawings ${Object.keys(r.host.by)} ${r.host.unknown || ''}`)
  const named = r.notes.filter(([, note]) => /^`fill`.* is not drawn/.test(note)).length
  if (r.bands && r.bands.said > r.bands.drawn + named) out.push(`SILENT: ${r.bands.said - r.bands.drawn - named} of ${r.bands.said} bands not drawn and not named`)
  if (r.bands && r.bands.tinted) out.push(`${r.bands.tinted} band colours not reproduced`)
  for (const [name, note] of r.notes) {
    if (name === 'alertcondition') continue   // ruling D1: an alert draws nothing on TradingView either
    if (name === 'Drawings') {
      if (!half && !/^Its lines, labels, boxes and tables are made by the same/.test(note)) out.push('host drawings lost')
    } else if (name === 'Strategy backtest') out.push('no backtest')
    else if (/^`fill`.*: colour not reproduced/.test(note)) continue   // counted above, in both runs
    else if (/ is not drawn|not reproduced|does not draw here|with one difference/.test(note)) out.push(note.slice(0, 120))
  }
  return [...new Set(out)]
}
const marks = (r) => {
  if (!r.attached) return 0
  const hidden = new Set((r.plots || []).filter((p) => p.hidden).map((p) => p.key))
  let n = 0
  for (const [k, c] of Object.entries(r.cols || {})) if (!hidden.has(k)) n += c.drawn
  for (const o of [r.objects, r.host]) for (const c of Object.values((o && o.n) || {})) n += c
  return n
}
const klass = (r) => (!missing(r).length ? 'everything' : marks(r) > 0 ? 'something' : 'nothing')
const tally = (m) => { const t = { everything: 0, something: 0, nothing: 0 }; for (const r of m.values()) t[klass(r)] += 1; return t }

const A = read(dirs[0])
console.log(`${A.size} scripts ${JSON.stringify(tally(A))}`)
if (WHY) for (const r of A.values()) if (klass(r) !== 'everything') console.log(`  ${klass(r)}  ${r.f}  ${missing(r).join(' ; ')}`)
if (dirs[1]) {
  const B = read(dirs[1])
  console.log(`${B.size} scripts ${JSON.stringify(tally(B))}`)
  for (const [f, a] of A) {
    const b = B.get(f)
    if (!b) { console.log(`  ONLY BEFORE ${f}`); continue }
    const said = []
    if (klass(a) !== klass(b)) said.push(`${klass(a)} -> ${klass(b)}`)
    if (a.lane !== b.lane) said.push(`lane ${a.lane} -> ${b.lane}`)
    // a column is the same line when its name and its values are the same, whatever key it stands under
    const bag = (r) => { const m = new Map(); for (const p of r.plots || []) { const c = (r.cols || {})[p.key]; if (c && !p.hidden) m.set(`${p.title}`, [...(m.get(`${p.title}`) || []), c]) } return m }
    const [pa, pb] = [bag(a), bag(b)]
    for (const [t, cs] of pa) {
      const rest = (pb.get(t) || []).map((c) => c.sha)
      for (const c of cs) { const i = rest.indexOf(c.sha); if (i < 0) said.push(`VALUES of ${t} moved or left (${c.drawn} bars)`); else rest.splice(i, 1) }
    }
    for (const o of ['objects', 'host']) if (a[o] && (!b[o] || a[o].sha !== b[o].sha)) said.push(`${o.toUpperCase()} drawings moved ${JSON.stringify(a[o].n)} -> ${JSON.stringify(b[o] && b[o].n)}`)
    const [ma, mb] = [missing(a), missing(b)]
    const gone = ma.filter((x) => !mb.includes(x)); const came = mb.filter((x) => !ma.includes(x))
    if (gone.length) said.push(`now drawn: ${gone.join(' ; ')}`)
    if (came.length) said.push(`NOW NAMED: ${came.join(' ; ')}`)
    if (said.length || a.docSha !== b.docSha) console.log(`  ${f}: ${said.join(' | ') || 'document text only'}  [${a.ms} -> ${b.ms} ms]`)
  }
  const slow = [...B.values()].filter((r) => r.ms).sort((x, y) => y.ms - x.ms).slice(0, 5)
  console.log('slowest runs:', slow.map((r) => `${r.f.slice(0, 40)} ${r.ms} ms (was ${(A.get(r.f) || {}).ms})`).join(' ; '))
}
