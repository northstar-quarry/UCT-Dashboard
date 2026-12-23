// app/src/components/chart/engine/__tests__/generatedParity/pineHunt.js
//
// One generated Pine script, every question asked of it. A finding is `{ask, ...}`:
//   engines        the two engines disagree
//   reference      an engine breaks a rule Pine's reference states (`pineReference.js`)
//   later-bar      a bar added at the end changed the answer of an earlier, closed bar
//   longer-history a script that does not depend on its start answers differently on a longer history
//   spelling       the same script with other names, or with blank lines and comments, answers differently
//   crash          an engine threw instead of answering or refusing by name
import { answerOf, compareEngines, definitionOn, differences, sameValue } from './twoEngines.js'
import { dependsOnStart, printPine, walk } from './pineGen.js'
import { referenceAnswer, referenceDifferences } from './pineReference.js'
import { makeBars } from './barSets.js'

export const ASKS = Object.freeze(['engines', 'reference', 'later-bar', 'longer-history', 'spelling'])

/** @returns {{findings: object[], bars: number, tally: Record<string, number>}} */
export function askPine(tree, sets, { asks = ASKS } = {}) {
  const source = printPine(tree)
  const findings = []
  const tally = {}
  let bars = 0
  const count = (k, n = 1) => { tally[k] = (tally[k] || 0) + n }
  const found = (ask, engine, set, diffs) => findings.push({ ask, engine, set, differences: diffs })
  const built = { host: definitionOn('host', source), run: definitionOn('runtime', source) }
  for (const d of [built.host, built.run]) if (d.threw) { found('crash', '', sets[0], [{ reason: d.reason }]); return { findings, bars, tally } }
  // each engine's document once: production may already be the bar-by-bar one
  const engines = []
  if (built.host.ok && built.host.kind === 'ast') engines.push(['formula', built.host.definition])
  if (built.run.ok) engines.push(['bar-by-bar', built.run.definition])
  else if (built.host.ok && built.host.kind === 'runtime') engines.push(['bar-by-bar', built.host.definition])
  count(engines.length === 2 ? 'both' : engines.length ? `only ${engines[0][0]}` : 'refused')
  if (!engines.length) return { findings, bars, tally }

  for (const set of sets) {
    const rows = makeBars(set.kind, set.n, set.seed)
    if (asks.includes('engines') && engines.length === 2) {
      const r = compareEngines(source, rows, {}, built)
      if (r.status === 'crash') found('crash', '', set, [{ reason: r.reason }])
      bars += r.bars || 0
      if (r.bars) count('engine bars', r.bars)
      if (r.drew) count('drawings compared')
      if (r.status === 'differ') found('engines', '', set, r.differences)
    }
    const ref = asks.includes('reference') ? referenceAnswer(tree, rows) : null
    for (const [engine, def] of engines) {
      const full = answerOf(def, rows)
      if (full.threw) { found('crash', engine, set, [{ reason: full.reason }]); continue }
      if (!full.ok) { count(`stopped ${full.guard}`); continue }
      if (ref) {
        const d = referenceDifferences(ref, full, sameValue)
        bars += d.bars
        count('reference bars', d.bars)
        if (d.differences.length) found('reference', engine, set, d.differences)
      }
      if (asks.includes('later-bar') && rows.length > 2) {
        // a drawing or a table may be rewritten on the newest bar: the question is about the plotted values.
        // ⭐ Cut near the end AND well inside: what a gap in the middle erases is seen only from before the gap
        const n = rows.length
        for (const cut of new Set([Math.max(1, n - 1 - (set.seed % Math.min(20, n - 1))), Math.max(1, Math.floor(n / 2)), Math.max(1, Math.floor(n / 5))])) {
          const early = answerOf(def, rows.slice(0, cut))
          if (!early.ok || readsLast(tree)) continue
          // the newest bar of a higher timeframe is not known yet: a blank there is an answer that waits, not one that changed
          if (/"k":"security"/.test(JSON.stringify(tree.body))) for (const p of Object.values(early.plots)) if (p.values[cut - 1] === null || Number.isNaN(p.values[cut - 1])) p.skip[cut - 1] = 1
          const d = differences(early, full, { drawings: false })
          count('later-bar bars', d.bars)
          if (d.differences.length) { found('later-bar', engine, set, d.differences); break }
        }
      }
      if (asks.includes('longer-history') && rows.length >= 160 && !dependsOnStart(tree)) {
        const drop = 37
        const late = answerOf(def, rows.slice(drop))
        if (late.ok) {
          // past the longest reach the generator writes: windows inside windows inside a function
          const d = differences(late, full, { shift: drop, from: 100, drawings: false })
          if (d.differences.length) found('longer-history', engine, set, d.differences)
          count('longer-history bars', d.bars)
        }
      }
    }
  }
  if (asks.includes('spelling')) {
    const set = sets[0]
    const rows = makeBars(set.kind, set.n, set.seed)
    for (const how of [{ rename: (n) => `my_${n}_x` }, { spaced: true }]) {
      const other = printPine(tree, how)
      for (const [engine, def] of engines) {
        const lane = engine === 'formula' ? 'host' : 'runtime'
        const d2 = definitionOn(lane, other)
        const label = how.spaced ? 'blank lines' : 'renamed'
        if (!d2.ok) { found('spelling', engine, set, [{ how: label, refused: d2.reason }]); continue }
        const a = answerOf(def, rows)
        const b = answerOf(d2.definition, rows)
        if (a.ok !== b.ok) { found('spelling', engine, set, [{ how: label, a: a.reason || 'answers', b: b.reason || 'answers' }]); continue }
        if (!a.ok) continue
        const d = differences(a, b)
        if (d.differences.length) found('spelling', engine, set, d.differences.map((q) => ({ how: label, ...q })))
      }
    }
  }
  return { findings, bars, tally }
}

const readsLast = (tree) => JSON.stringify(tree.body.filter((s) => s.k !== 'draw')).includes('"islast"')

/** ⛔ THE FINDINGS THAT WAIT: a wrong answer whose cause is known, named here so the hunt goes on past it. Never a
 *  tolerance: each entry recognises ONE cause by the script AND the place it shows, and the pull request that added it says
 *  what would settle or fix it. Returns the cause's name, or null for a new finding. */
export function openCauseOf(tree, finding) {
  const ds = finding.differences || []
  // THE VALUE A `var` ENTERS THE CHART WITH. The formula engine keeps `x` as one recurrence, and a read of it from before the
  // first bar as `x[k]` of that column: there is no such bar, so it is unknown there. Pine knows it: a `var` read ABOVE the line
  // that writes it holds its initialiser on the first bar (`prev = x`, then `x := …`), and a history read holds `na`.
  // A comparison, a crossing or a drawing's condition that reads the blank answers false there; a recursive average started
  // from it starts one bar late. Only that engine, only from the first three bars.
  const formula = finding.ask === 'engines' ? 'a' : finding.ask === 'reference' && finding.engine === 'formula' ? 'b' : null
  const recursive = /"f":"(ta\.(ema|rma|rsi|atr|macd|dmi|cum)|fixnan)"/.test(JSON.stringify(tree.body))
  if (formula && ds.length && readsStateFromBefore(tree.body)
    && ds.every((d) => (d.drawing ? true : d.bar <= 2 && (d.count <= 3 || recursive)))) {
    return 'first bars: what a `var` holds before the chart began'
  }
  const text = JSON.stringify(tree.body)
  const has = (re) => re.test(text)
  const runBlank = finding.ask === 'engines' && ds.length > 0 && ds.every((d) => !d.drawing && d.b === null && d.a !== null)
  // IS `x / 0` ALREADY `na` INSIDE THE BAR? The bar-by-bar engine carries the infinity to the plot (a gap), so `nz(1 / x)` of a
  // name keeps it; the formula engine reads it as `na` there (0). Reading: capture queue 2026-10-31, row I1.
  if (runBlank && has(/"op":"\/"/) && has(/"f":"(nz|fixnan)"/)) return 'a division by zero inside the bar'
  // A `ta.*` CALL IN A `?:` ARM THAT A DRAWING READS (its condition, or a name in its price). From v4 an arm runs only on the bars
  // it is taken (captured: `vw-arm-history`, `vw-cs2-v4-ternary-lazy`). The formula engine's plots carry that rule
  // (`pine.js::stampTernaryArms`), its drawings do not yet: they read the every-bar number.
  if (finding.ask === 'engines' && ds.every((d) => d.drawing) && armCall(tree.body)) return 'a `ta.*` call in a `?:` arm, read by a drawing'
  // `ta.hma(src, n)` OVER A SOURCE WITH GAPS, `n` a function's parameter: the bar-by-bar engine's average of averages reads the
  // values it has, the column says `na`. Reading: `plot(ta.hma(bar_index % 3 == 2 ? na : close, 2))`.
  if (finding.ask === 'engines' && has(/"f":"ta\.hma"/) && ds.every((d) => !d.drawing && d.a === null)) return '`ta.hma` over a source with gaps'
  return null
}

const armCall = (body) => {
  let yes = false
  walk(body, (n) => { if (n.k === 'cond' && /"f":"ta\.|"k":"ufn"/.test(JSON.stringify([n.a, n.b]))) yes = true })
  return yes
}

/** Is a `var` with a value of its own read, in the order the lines run, before the first line that writes it, or read from an
 *  earlier bar (by an offset, or through a function's parameter)? */
function readsStateFromBefore(body) {
  const waiting = new Set()
  let yes = false
  const states = new Set()
  walk(body, (n) => { if (n.k === 'decl' && n.mode === 'var' && n.e.k !== 'na') states.add(n.n) })
  // `x := nz(x, 2)`: the same read, of the name by itself
  walk(body, (n) => { if (n.k === 'set' && states.has(n.n) && JSON.stringify(n.e).includes(`"f":"nz","args":[{"k":"name","n":"${n.n}"}`)) yes = true })
  walk(body, (n) => {
    if ((n.k === 'hist' && n.e.k === 'name' && states.has(n.e.n)) || (n.k === 'ufn' && n.args.some((a) => a.k === 'name' && states.has(a.n)))) yes = true
  })
  const visit = (n) => {
    if (n.k === 'name' && waiting.has(n.n)) yes = true
  }
  const line = (s) => {
    if (s.k === 'set') { walk(s.e, (n) => { if (n.k === 'name' && n.n !== s.n) visit(n) }); waiting.delete(s.n) } else if (s.k === 'if') {
      walk(s.c, visit)
      for (const b of [s.then, s.els, s.elif && s.elif.then]) (b || []).forEach(line)
    } else if (s.k === 'many' || s.k === 'func') s.body.forEach(line)
    else walk(s, visit)
    if (s.k === 'decl' && s.mode === 'var' && s.e.k !== 'na') waiting.add(s.n)
  }
  body.forEach(line)
  return yes
}
