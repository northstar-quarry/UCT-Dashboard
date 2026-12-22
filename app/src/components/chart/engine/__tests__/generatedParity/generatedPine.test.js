// app/src/components/chart/engine/__tests__/generatedParity/generatedPine.test.js
//
// ─── GENERATED PINE SCRIPTS, BOTH ENGINES, THE SAME ANSWERS ─────────────────────────────────
//
// Two engines answer a pasted Pine script. They were compared on a fixed list of scripts; this compares them on scripts
// nobody wrote (`pineGen.js`, from a seed), and asks three questions that need no second engine (`pineHunt.js`). Every
// wrong answer the long hunt found is kept here, shrunk (`foundCases.json`).
//
// A RED HERE NAMES ITS SEED: `node tools/generated_script_parity.mjs --seed <n>` shows the script, shrinks it, and says
// both answers. More seeds, by hand: `node tools/generated_script_parity.mjs --from 1 --count 5000`.
// ⛔ Never widen `twoEngines.js::REL` for a red: a difference between two engines is a wrong number in one of them.
import { describe, it, expect, vi, beforeAll } from 'vitest'
import { askPine, ASKS, openCauseOf } from './pineHunt.js'
import { generatePine, printPine, walk } from './pineGen.js'
import { BAR_KINDS, barSetsFor, makeBars } from './barSets.js'
import { definitionOn, answerOf } from './twoEngines.js'
import FOUND from './foundCases.json'
import ATR_TREND from '../../../../../../../tests/fixtures/vendor/harness/atr-trend-bands-misu-rddt-1d-2026-11-15.json'

const FIRST = 7001
const SEEDS = 72
const GROUPS = 6
const tally = {}
const constructs = new Set()

beforeAll(() => {
  vi.stubEnv('VITE_PINE_RUNTIME_PANE_ENABLED', '1')
  vi.stubEnv('VITE_PINE_OBJECTS_ONLY_PANE_ENABLED', '1')
  return () => vi.unstubAllEnvs()
})

const say = (seed, tree, f) => `seed ${seed}, ${f.ask}${f.engine ? ` (${f.engine} engine)` : ''} on ${JSON.stringify(f.set)}: ${JSON.stringify(f.differences).slice(0, 300)}\n${printPine(tree)}`

describe('generated Pine scripts are answered the same by both engines, and by neither against Pine', () => {
  it.each(Array.from({ length: GROUPS }, (_, g) => [g]))('group %i', (g) => {
    const wrong = []
    for (let s = FIRST + g; s < FIRST + SEEDS; s += GROUPS) {
      const tree = generatePine(s)
      walk(tree.body, (n) => constructs.add(n.k === 'call' ? n.f : n.k === 'decl' && n.mode ? n.mode : n.k))
      // four of the six lengths: the first bars, a short and a long history
      const got = askPine(tree, barSetsFor(s).filter((_, i) => i !== 0 && i !== 4))
      for (const [k, n] of Object.entries(got.tally)) tally[k] = (tally[k] || 0) + n
      for (const f of got.findings) if (!openCauseOf(tree, f)) wrong.push(say(s, tree, f))
    }
    expect(wrong).toEqual([])
  }, 60000)

  it('the seeds asked something: both engines, a drawing, a longer history, and what real scripts are made of', () => {
    expect(tally.both).toBeGreaterThan(SEEDS / 5)
    for (const k of ['engine bars', 'reference bars', 'later-bar bars']) expect(tally[k], k).toBeGreaterThan(5000)
    expect(tally['drawings compared']).toBeGreaterThan(0)
    expect(tally['longer-history bars']).toBeGreaterThan(0)
    for (const k of ['cond', 'if', 'set', 'var', 'func', 'ufn', 'for', 'while', 'array', 'tuple', 'switch', 'hist', 'security', 'draw', 'nz', 'na', 'ta.sma', 'ta.ema', 'ta.highest', 'ta.atr', 'math.max']) {
      expect(constructs.has(k), k).toBe(true)
    }
  })

  it('a seed is its script, on every machine', () => {
    expect(printPine(generatePine(1))).toBe(printPine(generatePine(1)))
    expect(printPine(generatePine(1))).not.toBe(printPine(generatePine(2)))
    expect(makeBars('gaps', 3, 5)).toEqual(makeBars('gaps', 3, 5))
    expect(new Set(BAR_KINDS).size).toBe(6)
  })
})

describe('every wrong answer the hunt found stays right', () => {
  it.each(FOUND.fixed.map((c) => [c.cause, c]))('%s', (_, c) => {
    expect(printPine(c.tree), 'the source beside the tree is the script that is asked').toBe(c.source)
    const built = { formula: definitionOn('host', c.source), 'bar-by-bar': definitionOn('runtime', c.source) }
    for (const engine of c.engines) expect(built[engine].ok, `${engine}: ${built[engine].reason}`).toBe(true)
    for (const set of c.sets) {
      const got = askPine(c.tree, [set], { asks: ASKS })
      expect(got.findings, JSON.stringify(set)).toEqual([])
      // …and the value itself, by hand, where the finding was a value
      if (c.want) {
        for (const engine of c.engines) {
          const a = answerOf(built[engine].definition, makeBars(set.kind, set.n, set.seed))
          for (const [title, want] of Object.entries(c.want)) expect(a.plots[title].values.slice(0, want.length), `${engine} ${title}`).toEqual(want)
        }
      }
    }
  }, 60000)
})

describe('against TradingView: a call in a label\'s own price, in an `if`', () => {
  it('ta.atr(30) that ran three times has no value, on either engine (atr-trend-bands-misu, NYSE:RDDT 1D)', () => {
    const labels = ATR_TREND.objects.records.labels
    expect(labels.map((l) => [l.t, l.y])).toEqual([['S', null], ['L', null], ['S', null], ['L', null], ['S', null]])
    // the bars they are on: where that script's trend colour turns
    const colour = ATR_TREND.plotValues.rows.map((r) => r[1])
    const at = colour.flatMap((c, i) => (i > 1 && c !== colour[i - 1] ? [i] : []))
    expect(at).toEqual([241, 341, 468, 570, 655])
    const rows = ATR_TREND.bars.rows.map(([t, o, h, l, c, v]) => ({ t: new Date(t * 1000).toISOString().slice(0, 10), o, h, l, c, v }))
    const when = (bars) => bars.map((b) => `bar_index == ${b}`).join(' or ')
    const source = `//@version=5\nindicator("t", overlay = true)\nplot(close, "c")\nif ${when([341, 570])}\n    label.new(x = bar_index, y = low - (ta.atr(30) * 0.3), text = "L")\n`
      + `else if ${when([241, 468, 655])}\n    label.new(x = bar_index, y = high + (ta.atr(30) * 0.3), text = "S")\n`
    const formula = answerOf(definitionOn('host', source).definition, rows)
    const run = answerOf(definitionOn('runtime', source).definition, rows)
    expect(formula.drawings, 'the formula engine does not draw them').toBe(null)
    expect(run.drawings.labels.map((l) => [l.text, l.bx, l.y])).toEqual(at.map((b, i) => [labels[i].t, b, undefined]))
  })
})
