// app/src/components/chart/builder/builderInputs.symbolClosure.test.js
//
// ─── ⭐⭐ C0R: A DEFINITION MAY NOT REACH SAVE NAMING A SYMBOL NOBODY DECLARED ──
//
// ⚰️ WHAT THIS FILE EXISTS TO STOP, MEASURED ON THE FROZEN OOS CORPUS.
// Eight of the eighteen accepted scripts imported cleanly, applied cleanly,
// populated the builder — and could not be saved. Every one of them refused with
// the closed table's `sentence:name`, naming an identifier the member never
// typed: `mult`, `Multiplier`, `upLine`, `showMa`, `bandStdevMult`, `GateInp`,
// `showBand`, `lv3`.
//
// ⛔ TWO INDEPENDENT MECHANISMS, AND EACH NEEDED ITS OWN FIX.
//
//   A. THE DOOR DECLARED A NAME IT COULD NOT BACK. `memberInputTranslation`
//      chose what to declare from `e.name` alone, while a ROW additionally
//      requires the name to be a legal member-input KEY — `KEY_RE` *and*
//      lower-case-first. `Multiplier` and `GateInp` are uppercase-initial, so
//      they were declared into the formula and no row could ever exist for them.
//      Fixed by `memberInputKey`, the ONE predicate both sides now compose, plus
//      a measured closure loop that folds back anything still unbacked.
//
//   B. SIBLING OUTPUTS CARRIED FORMULAS WITHOUT THEIR INPUTS. `PineBox`'s
//      hand-back projected each non-selected output to `{source, title,
//      presentation}` and dropped `memberInputs`. Six scripts fail this way and
//      EVERY ONE fails on a sibling, never on output 0 — the selected column's
//      rows were the only ones that travelled.
//
// ⭐ `lv3` NAMES MECHANISM B EXACTLY. `mid_engagement__22-rsi-levels-regime-map`
// selects output 22, whose rows declare `lv1` and `lv2` — which is why the
// refusal could offer *"did you mean `lv1` or `lv2`?"* while `lv3`, named only by
// dropped siblings, was undeclared. It was never partial traversal, ternary
// handling or manifest pruning.
//
// ⛔ NO NAME IN THIS FILE IS VOCABULARY. The audit is `seriesNamesOf` over the
// tree plus the row set — it works for an arbitrary member's variable names, and
// the two mutation controls below fail if it is ever narrowed to a list.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { translatePine } from '../engine/ast/pine'
import {
  memberInputTranslation, memberInputKey, seriesNamesOf, unbackedDeclaredInputs,
} from './builderInputs'
import { pineFixtureDir } from '../engine/ast/__tests__/licenceHeld'

// ⛔ Several of these scripts are LICENCE-HELD (2026-11-15, docs/pine/vendor-harness/
// licence-held.json): read from the local store when present, and a case that needs an
// absent one is SKIPPED BY NAME, never passed.
const OOS = pineFixtureDir('tools/c0_oos_fixtures')

/** The eight C0 SAVE_BLOCKED scripts, with the identifier each refused on. */
const BLOCKED = [
  ['high_engagement__02-waddah-attar-explosion-lazybear', 'mult'],
  // ⚰ R-F (2026-09-12): this one REFUSES now (`pine:state` — its Supertrend band was
  // folding to a 250-bar rolling min), so every loop below passes VACUOUSLY for it: a
  // script with no carried formula reads no unbacked name. Kept because it is the
  // historical record of which eight were save-blocked, and the vacuity is asserted by
  // name in `⚰ one of the eight no longer translates` rather than left to be noticed.
  ['high_engagement__03-supertrend-kivancozbilgic', 'Multiplier'],
  ['high_engagement__12-cm-ultimate-rsi-mtf-chrismoody', 'upLine'],
  ['long_tail__13-volatility-of-returns', 'showMa'],
  ['mid_engagement__07-3way-bollinger-trend', 'bandStdevMult'],
  ['mid_engagement__13-spma-trend', 'GateInp'],
  ['mid_engagement__14-master-line-lite', 'showBand'],
  ['mid_engagement__22-rsi-levels-regime-map', 'lv3'],
]

const read = OOS.read
const translate = (src) => memberInputTranslation(translatePine, src, { paramManifest: true })

describe('memberInputKey — the one predicate both sides compose', () => {
  it('admits a lower-case-first identifier', () => {
    expect(memberInputKey('showMa')).toBe('showMa')
    expect(memberInputKey('lv3')).toBe('lv3')
    expect(memberInputKey('bandStdevMult')).toBe('bandStdevMult')
  })

  it('⭐ admits an UPPERCASE-initial name — the `Multiplier`/`GateInp` class (engine 162; ⚰️ refused until then)', () => {
    for (const n of ['Multiplier', 'GateInp', 'Zephyr', 'MA', 'A']) expect(memberInputKey(n)).toBe(n)
  })

  it('⛔ refuses a name TC2000 would read as its own: the save door reads a formula of such names as TC2000\'s', () => {
    for (const n of ['C', 'H', 'V', 'AVGC20']) expect(memberInputKey(n), n).toBeNull()
  })

  it('refuses a name that is not an identifier at all', () => {
    expect(memberInputKey('')).toBeNull()
    expect(memberInputKey('has space')).toBeNull()
    expect(memberInputKey('3lv')).toBeNull()
    expect(memberInputKey(null)).toBeNull()
  })
})

describe('seriesNamesOf — shape-driven, no vocabulary', () => {
  it('reaches every series name at every depth', () => {
    const tree = { type: 'op', name: '+', args: [
      { type: 'series', name: 'alpha' },
      { type: 'call', name: 'sma', args: [
        { type: 'series', name: 'beta' }, { type: 'num', value: 3 }] },
    ] }
    expect([...seriesNamesOf(tree)].sort()).toEqual(['alpha', 'beta'])
  })

  it('is empty for a tree with no names', () => {
    expect([...seriesNamesOf({ type: 'num', value: 1 })]).toEqual([])
  })
})

describe('⭐⭐ the invariant — every declared name a formula reads is backed by a row', () => {
  for (const [script, identifier] of BLOCKED) {
    OOS.it([script], `${script} closes over its own symbols (was: \`${identifier}\`)`, () => {
      const t = translate(read(script))
      const unbacked = unbackedDeclaredInputs(t.outputs, t.declared)
      expect([...unbacked.keys()]).toEqual([])
    })
  }

  it('holds for the multi-plot fixtures too', () => {
    const dir = path.resolve(__dirname, '../../../../../tests/fixtures/pine_multiplot')
    for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.pine'))) {
      const t = translate(fs.readFileSync(path.join(dir, f), 'utf8'))
      expect([...unbackedDeclaredInputs(t.outputs, t.declared).keys()], f).toEqual([])
    }
  })
})

const UPPERCASE_INITIAL = `//@version=5
indicator("Upper", overlay = false)
Multiplier = input.float(2.0, "Multiplier")
plot(ta.atr(14) * Multiplier, title = "X")
`
const TC2000_NAME = UPPERCASE_INITIAL.replaceAll('Multiplier', 'AVGC20')

describe('⛔ MUTATION CONTROLS — the audit must be able to FAIL', () => {
  // ⭐⭐ WITHOUT THESE THE SUITE ABOVE PASSES WITH THE FIX DELETED. Each control
  // re-implements one half of the old behaviour and asserts the audit catches it,
  // so a future "simplification" back to either shape goes red here first.

  it('a name that can be no key is declared by neither mechanism, though the translator would have declared it', () => {
    // ⚠️ THIS IS NOT THE GUARD: the closure loop below removes such a name on its next round, and the test that
    // matters is the next one. (Until engine 162 the class was every UPPERCASE-initial name, `GateInp` its witness.)
    const probe = translatePine(TC2000_NAME, { paramManifest: true, declareInputs: 'all' })
    const folded = (probe.outputs || []).filter((o) => !o.refusal && o.formula).flatMap((o) => o.inputsFolded || []).map((e) => e.name)
    expect(folded).toContain('AVGC20')
    expect(memberInputKey('AVGC20')).toBeNull()
    expect(translate(TC2000_NAME).declared).not.toContain('AVGC20')
  })

  // ⭐⭐ THE CLOSURE LOOP'S OWN WITNESS, AND IT TOOK THREE TRIES TO FIND ONE.
  //
  // ⚰️ MEASURED WHILE WRITING THIS FILE: on the eight OOS scripts the loop and
  // the `memberInputKey` predicate are REDUNDANT — deleting either leaves all
  // eight green, because the key rule already stops the only two offenders that
  // corpus contains. A guard whose deletion changes no test is not covered, and
  // saying "belt and braces" is not evidence.
  //
  // This is the case that separates them: an input the author happens to name
  // `lineWidth`. It is a perfectly legal member-input key, so the predicate
  // admits it — and then `inputsFromFolded` refuses the ROW because every
  // document already declares `lineWidth` as its line-width control.
  //
  // ⛔ AND THE FAILURE IS WORSE THAN THE ONE C0R WAS OPENED FOR. Without the
  // loop the formula reads `close * lineWidth` and it RESOLVES — against the
  // chrome input — so there is no refusal at all: the plot's VALUE silently
  // becomes a function of its own line width, and turning the width knob moves
  // the data. A wrong number that saves beats a right number that will not.
  const COLLIDES_WITH_CHROME = `//@version=5
indicator("Collide", overlay = false)
lineWidth = input.float(2.0, "Mult")
plot(close * lineWidth, title = "X")
`

  it('⛔ THE LOOP IS THE GUARD — a key that collides with a chrome input folds back', () => {
    const t = memberInputTranslation(translatePine, COLLIDES_WITH_CHROME, {})
    // It is a legal key, so the predicate alone would let it through…
    expect(memberInputKey('lineWidth')).toBe('lineWidth')
    // …and no row can exist for it, so the loop must have withdrawn it.
    expect(t.declared).not.toContain('lineWidth')
    const out = (t.outputs || []).find((o) => o && o.formula)
    expect(out.formula).toBe('close * 2')
    expect(seriesNamesOf(out.ast).has('lineWidth')).toBe(false)
    expect([...unbackedDeclaredInputs(t.outputs, t.declared).keys()]).toEqual([])
    // And the member is told which knob did not come across, and why.
    expect((out.skippedInputs || []).some(
      (s) => s.name === 'lineWidth' && /already a name this builder declares/.test(s.reason),
    )).toBe(true)
  })

  it('⛔⛔ a capitalised number that stands in a value keeps the numbered address saved copies hold it by', () => {
    const t = memberInputTranslation(translatePine, read('mid_engagement__13-spma-trend'), { paramManifest: true })
    expect(t.inputParams.map((p) => p.sourceName)).toContain('GateInp')
    expect(t.declared).not.toContain('GateInp')
    expect([...unbackedDeclaredInputs(t.outputs, t.declared).keys()]).toEqual([])
  })

  it('⭐ `Multiplier` keeps its witness — a numbered parameter where the document has those, a named setting where it has none', () => {
    const at = (opts) => {
      const t = memberInputTranslation(translatePine, UPPERCASE_INITIAL, opts)
      expect([...unbackedDeclaredInputs(t.outputs, t.declared).keys()]).toEqual([])
      return [t.declared, (t.outputs || []).find((o) => o && o.formula).formula]
    }
    expect(at({ paramManifest: true })).toEqual([[], 'atrPine(high, low, close, 14) * 2'])
    expect(at({})).toEqual([['Multiplier'], 'atrPine(high, low, close, 14) * Multiplier'])
  })

  it('the skip reason names the KEY rule, not a missing hand-back — and the column is still right', () => {
    // ⚰️ The old sentence said *"no bound name on the folded entry … TO UNBLOCK: `usedInputs[]` gaining `name`"* for a
    // name that was RIGHT THERE. A refusal that names the wrong cause is worse than a vague one.
    const t = translate(TC2000_NAME)
    const out = (t.outputs || []).find((o) => o && o.formula)
    expect(out.formula).toBe('atrPine(high, low, close, 14) * 2')
    const hit = (out.skippedInputs || []).find((x) => x && x.name === 'AVGC20')
    expect(hit, 'AVGC20 must be reported as skipped').toBeTruthy()
    expect(hit.reason).toMatch(/not a legal member-input key/)
    expect(hit.reason).not.toMatch(/no bound name/)
  })

  OOS.it(['high_engagement__03-supertrend-kivancozbilgic'], '⭐ the one of the eight that once carried nothing carries its plots again (wave 15, H1)', () => {
    // ⚰ This was `one of the eight now carries NOTHING — and that is ruling 1.2
    // working`: under R-F `…03-supertrend` kept only the author's hidden `ohlc4` fill
    // edge, ruling 1.2 refused that too, and every loop over BLOCKED visited a script
    // that declared nothing. H1 admits the band's ratchet (graded on
    // `pivot-point-supertrend`, `vendorHarness.h1Ratchet`; host and runtime agree on
    // all six rows of this script on RDDT's listing bars), so the loops learn from it
    // again. The fill anchor stays what ruling 1.2 made it: hidden, never selected.
    const t = translate(read('high_engagement__03-supertrend-kivancozbilgic'))
    const carried = (t.outputs || []).filter((o) => o && o.formula && !o.hidden)
    expect(carried.length).toBeGreaterThan(2)
    expect(t.selected).toBeGreaterThanOrEqual(0)
    expect(carried.map((o) => o.label || o.title).filter(Boolean)).toContain('Up Trend')
    const anchor = (t.outputs || []).find((o) => o && o.handle === 'mPlot')
    expect(anchor && anchor.hidden).toBe(true)
    expect(anchor.hiddenReason).toBe('fill-anchor')
    const guards = (t.outputs || []).filter((o) => o.refusal).map((o) => o.refusal.guard)
    expect(guards).not.toContain('pine:state')
  })

  it('an output whose rows are stripped IS reported unbacked — control for the audit', () => {
    const t = translate(read('mid_engagement__22-rsi-levels-regime-map'))
    expect([...unbackedDeclaredInputs(t.outputs, t.declared).keys()]).toEqual([])
    // Strip the rows from every output but keep the formulas: the audit must
    // notice. A probe that cannot see this cannot see mechanism B either.
    const stripped = (t.outputs || []).map((o) => ({ ...o, memberInputs: [] }))
    const missed = unbackedDeclaredInputs(stripped, t.declared)
    expect(missed.size).toBeGreaterThan(0)
    expect([...missed.keys()]).toContain('lv3')
  })
})

describe('⭐ every carried output brings its own inputs — mechanism B, at the source', () => {
  it('a sibling output that reads an input reports it in `memberInputs`', () => {
    const t = translate(read('mid_engagement__22-rsi-levels-regime-map'))
    const byTitle = (title) => (t.outputs || []).find((o) => o && o.title === title)
    const lv3Out = byTitle('Rung 3 — equilibrium')
    expect(lv3Out).toBeTruthy()
    expect(seriesNamesOf(lv3Out.ast).has('lv3')).toBe(true)
    expect((lv3Out.memberInputs || []).map((r) => r.key)).toContain('lv3')
    // ⛔ AND IT IS NOT THE SELECTED OUTPUT — which is the whole point. If this
    // ever becomes output 0 the case stops testing the sibling path, so the
    // assertion names the condition rather than the index.
    expect(t.outputs[t.selected]).not.toBe(lv3Out)
    expect((t.outputs[t.selected].memberInputs || []).map((r) => r.key)).not.toContain('lv3')
  })

  OOS.it(BLOCKED.map(([script]) => script), 'the union over carried outputs covers every name any carried formula reads', () => {
    for (const [script] of BLOCKED) {
      const t = translate(read(script))
      const carried = (t.outputs || []).filter((o) => o && o.formula && !o.hidden).slice(0, 12)
      const union = new Set(carried.flatMap((o) => (o.memberInputs || []).map((r) => r.key)))
      const declaredSet = new Set(t.declared)
      for (const o of carried) {
        for (const n of seriesNamesOf(o.ast || {})) {
          if (declaredSet.has(n)) expect(union.has(n), `${script}: ${n}`).toBe(true)
        }
      }
    }
  })
})
