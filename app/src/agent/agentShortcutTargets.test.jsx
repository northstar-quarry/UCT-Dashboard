// SHORTCUT TARGETS (owner 12-09: ONE target rule across every deterministic shortcut family; UCT_AGENT_SHORTCUT_TARGETS_ENABLED →
// server config `shortcut_targets`, DARK, default off). On, every legacy fast-path write runs the SAME G1/G2 target gate the
// model's plan and NLM-1's instant writes run (useAgent instantGateRef); a write the rails would ask about or re-aim is "not
// sure" and YIELDS to the planner — nothing written first, exactly one planner turn. Off: master, byte for byte.
//
//   A. DERIVED TABLE (AUDIT-1): every chart-write fast route in the registry (a capability with a `fast` reader whose target
//      kind is chart-backed and whose capability-regression intent has a fast-path phrasing on one chart) × every target form ×
//      layouts. Per cell, flag off vs on: where off writes exactly the chart the words name with no model turn, on does the same
//      (no cost / latency regression); where off writes a chart the words do NOT name, on writes nothing and hands the turn to
//      the planner exactly once. Non-vacuity: chart.setTimeframe must be among the derived routes.
//   B. PER GATE SITE (AUDIT-2): each gated call site in useAgent reached by its own message, with the gate's verdict FORCED
//      (the deictic rail returns "ask"): the site must yield (no write, one planner turn); the same message with the verdict
//      not forced writes as master (the pin is not vacuous). Removing any one site's gate turns its own pin red.
//   C. THE CLASSES (W1 stale click vs "it", W3 "that one", W4 ticker ALL vs "all", W5 "top" on an L layout), synthetic
//      wording: flag OFF writes the wrong chart exactly as master (old-path pins); flag ON writes nothing and yields once.
//   D. Unambiguous shortcuts stay fast with the flag on (one chart; a named ticker) — per family.
//   E. Flag-read site: with the config absent, nothing yields (the W pins of C are the mutant's red).
// W2 (a bare follow-up with a stale click) is NOT encoded either way: its pin only says flag on == flag off.
import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { registerBuiltins } from './builtins'
import { cleanup, screen } from '@testing-library/react'
import { setupPanel, ONE, TWO, FOUR, bareSettings, TICKERS, MODEL_SENTINEL } from './testing/panelHarness'
import { _resetAgentConfig, loadAgentConfig, serverShortcutTargets, _resetKnownTickers } from './agentClient'
import { allCapabilityNames, getCapability, getTargetKind } from './capabilities'
import { wordsNameASet } from './deixis'
import { _resetGrounding } from './nl/tickers'
import { _resetTurns } from './trace'
import { _resetDrawingMemory } from './capabilities/drawings'
import { _resetLastCreated } from './capabilities/watchlist'
import { _resetIndicatorEntry } from './indicatorEntry'
import { _resetUsage } from './usageCodes'
import { _resetBudgetCutLog } from './routing'
import { _resetDigestCache } from './capabilities/digest'

vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
// every "not sure" verdict the shortcut gate marks (`shortcut:yield` = "<site>:<reason>"), read per message
vi.mock('./trace', async (importOriginal) => {
  const m = await importOriginal()
  return { ...m, mark: (phase, detail = null) => { if (phase === 'shortcut:yield') (globalThis.__SCT_YIELDS ||= []).push(String(detail)); return m.mark(phase, detail) } }
})
// G2: the no-shortcut reference — for one message, fastParse reads nothing (the planner path the words would take)
vi.mock('./fastPath', async (importOriginal) => {
  const m = await importOriginal()
  return { ...m, fastParse: (...a) => (globalThis.__SCT_NO_FASTPARSE === true ? null : m.fastParse(...a)) }
})
// B: the gate's verdict can be forced from a test (the deictic rail says "ask"; nothing else changes)
vi.mock('./deixis', async (importOriginal) => {
  const m = await importOriginal()
  const forced = () => globalThis.__SHORTCUT_FORCE_DECLINE === true
  return {
    ...m,
    screenDeicticOps: (...a) => (forced() ? { ask: { text: 'forced' } } : m.screenDeicticOps(...a)),
    wordsGroundWrites: (...a) => (forced() ? false : m.wordsGroundWrites(...a)),
    anaphorsOnSubject: (...a) => (forced() ? false : m.anaphorsOnSubject(...a)),
  }
})
registerBuiltins()

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const CORPUS = JSON.parse(fs.readFileSync(path.join(REPO, 'app/src/agent/qa/capabilityRegression/baseline/corpus.json'), 'utf8'))
const C = (id, x, y, w, h) => ({ id, type: 'chart', x, y, w, h, color: 'N', opts: { settings: bareSettings() } })
const BOARD = (cells, syms) => [cells.map(([id, x, y, w, h]) => C(id, x, y, w, h)), Object.fromEntries(cells.map(([id], i) => [`N:${id}`, syms[i]]))]
const L_LAYOUT = () => BOARD([['a', 0, 0, 12, 20], ['b', 12, 0, 12, 10], ['c', 12, 10, 12, 10]], ['SPY', 'QQQ', 'NVDA'])   // tall left, two stacked right
const ALL_BOARD = () => FOUR(['ALL', 'NOW', 'ARM', 'V'])

// PER-TEST RESETS: every module-level memory a message can leave behind (the tickers the server confirmed, the grounding
// verdicts, the last drawing / created list / indicator entry, the turn log, usage and budget logs) starts clean, so no case
// reads what an earlier case taught it. The F golden mismatches of 12-09 were this carry-over, not a behaviour change: the
// watchlist-digest setting an earlier case read (capabilities/digest.js cache.freq) put setting "off" into a later planner
// request's context where a fresh panel (master's capture) sends "unknown".
const resetModules = () => {
  _resetDigestCache(); _resetKnownTickers(); _resetGrounding(); _resetDrawingMemory(); _resetLastCreated(); _resetIndicatorEntry(); _resetUsage(); _resetBudgetCutLog(); _resetTurns()
  globalThis.__SCT_YIELDS = []
}
beforeEach(() => { globalThis.__SHORTCUT_FORCE_DECLINE = false; resetModules() })
afterEach(() => { globalThis.__SHORTCUT_FORCE_DECLINE = false; vi.restoreAllMocks(); cleanup() })

/** One message on a fresh panel; config `shortcut_targets` = `on`; routing v2 as production has it (default ON). */
// `midClick` { after, to }: the member's click lands on chart `to` WHILE the message runs — the moment chart `after` first reads
// differently from how it read when the message was sent (the selection the agent reads from then on is `to`)
async function run({ board, msg, on, selected = null, prior = [], routingV2 = true, force = false, noFast = false, midClick = null }) {
  resetModules()                                       // the second run of a test never reads what the first one taught
  const p = setupPanel()
  const harness = globalThis.fetch
  globalThis.fetch = vi.fn(async (u, i) => (String(u) === '/api/agent/config'
    ? new Response(JSON.stringify({ stream: false, planner: 'v1', routing_v2: routingV2, ...(on ? { shortcut_targets: true } : {}) }), { status: 200, headers: { 'content-type': 'application/json' } })
    : harness(u, i)))
  _resetAgentConfig()
  await loadAgentConfig()
  const { board: b, h, say } = p.mount(...board())
  if (selected) p.select(selected)
  for (const m of prior) await say(m)
  if (midClick) {
    const at0 = JSON.stringify(h.charts.read(midClick.after))
    h.charts.selected = () => (JSON.stringify(h.charts.read(midClick.after)) !== at0 ? midClick.to : (selected || null))
  }
  const snap = () => b.state.widgets.map(w => JSON.stringify([w.opts, p.instancesOn(b, w.id).length])).concat(h.charts.list().map(c => JSON.stringify(c)))
  const ids = () => b.state.widgets.map(w => w.id).concat(h.charts.list().map(c => c.ref))
  const chartState = () => h.charts.list().map(c => [c.ref, JSON.stringify(c)])     // what each chart SHOWS (not how its opts are stored)
  const before = snap(); const t0 = p.turns(); const shown0 = chartState()
  const receipts = () => screen.queryAllByTestId('agent-receipt').length
  const r0 = receipts()
  globalThis.__SCT_YIELDS = []
  if (force) globalThis.__SHORTCUT_FORCE_DECLINE = true
  if (noFast) globalThis.__SCT_NO_FASTPARSE = true       // G2's reference: for THIS message only, fastParse reads nothing
  const out = await say(msg)
  globalThis.__SHORTCUT_FORCE_DECLINE = false; globalThis.__SCT_NO_FASTPARSE = false
  const after = snap()
  const written = [...new Set(ids().filter((id, i) => before[i] !== after[i]))]
  const shown = chartState().filter(([ref, s]) => shown0.find(([r]) => r === ref)?.[1] !== s).map(([ref]) => ref)
  const res = { written, shown, turns: p.turns() - t0, out: String(out), body: p.lastTurnBody(), receipts: receipts() - r0, yields: [...globalThis.__SCT_YIELDS] }
  cleanup()
  return res
}

// ── A. the derived table ─────────────────────────────────────────────────────────────────────────────────────────────
const chartBacked = (cap) => { const k = getTargetKind(cap?.target); return !!k && ['chart', 'indicator', 'indicatorStyle', 'drawing', 'pane'].some(t => String(cap.target).startsWith(t)) }
// a base phrasing names no chart of its own (no pronoun, deixis, position, set word or ticker): the appended words are the reference
const REFERS = /\b(?:it|its|this|that|them|those|left|right|top|bottom|both|all|each|every|[A-Z]{2,5})\b/
const ROUTES = allCapabilityNames()
  .map(n => [n, getCapability(n)])
  // a fast route = a chart-backed capability whose corpus intent has a phrasing the deterministic (instant) path is REQUIRED
  // to take (det: 'required') — whether its reader is the capability's own `fast` or fastPath's
  .filter(([, c]) => !c?.query && chartBacked(c))
  .map(([name]) => {
    // every corpus intent of this capability alone on one chart, with a deterministic plan: its first required-instant phrasing
    // that names no chart of its own
    const ph = CORPUS.intents.filter(x => x.board === 'ONE' && x.capabilities.length === 1 && x.capabilities[0] === name && x.deterministic?.plan?.length)
      .flatMap(x => (x.phrasings || []).map(y => (typeof y === 'string' ? { text: y } : y))).find(y => y.det === 'required' && !REFERS.test(y.text)) || null
    return { name, base: ph?.text || null }
  })
  .filter(r => r.base)
// target forms: [form id, board, appended words, click, prior, the charts the words name (any other write is wrong)]
const FORMS = [
  ['named-ticker', () => TWO('NVDA', 'AMD'), 'on the AMD chart', null, [], ['cr']],
  ['named-ticker-click-elsewhere', () => TWO('NVDA', 'AMD'), 'on the AMD chart', 'cl', [], ['cr']],
  ['ordinal', () => FOUR(['SPY', 'QQQ', 'NVDA', 'TSLA']), 'on the third chart', null, [], ['c2']],
  ['position-grid', () => FOUR(['SPY', 'QQQ', 'NVDA', 'TSLA']), 'on the bottom right chart', null, [], ['c3']],
  ['position-L-top (W5)', L_LAYOUT, 'on the top chart', null, [], []],
  ['pronoun-it-stale-click (W1)', () => TWO('NVDA', 'AMD'), 'on it', 'cl', ['make the AMD chart weekly'], ['cr']],
  ['that-one-stale-click (W3)', () => TWO('NVDA', 'AMD'), 'on that one', 'cl', ['make the AMD chart weekly'], ['cr']],
  ['ticker-word-ALL (W4)', ALL_BOARD, 'on ALL', null, [], ['c0']],
]
describe('A. derived table: every chart-write fast route × every target form × layouts', () => {
  it('NON-VACUITY: the table is derived from the registry and includes chart.setTimeframe and an indicator route', () => {
    expect(ROUTES.length, JSON.stringify(ROUTES)).toBeGreaterThanOrEqual(4)
    expect(ROUTES.map(r => r.name)).toEqual(expect.arrayContaining(['chart.setTimeframe', 'chart.setScale', 'indicator.add']))
    expect(ROUTES.some(r => r.name.startsWith('indicator'))).toBe(true)
  })
  for (const r of ROUTES) for (const [form, board, words, click, prior, named] of FORMS) {
    it(`${r.name} · ${form} · "${r.base} ${words}"`, async () => {
      const msg = `${r.base} ${words}`
      const off = await run({ board, msg, on: false, selected: click, prior })
      const on = await run({ board, msg, on: true, selected: click, prior })
      const offWrong = off.written.some(id => !named.includes(id))
      expect(on.written.every(id => named.includes(id)), `flag ON wrote ${on.written} (named ${named})`).toBe(true)
      if (offWrong) {
        // master wrote a chart the words do not name: ON writes nothing and hands the turn to the planner exactly once
        expect(on.written).toEqual([])
        expect(on.turns).toBe(1)
      } else if (off.turns === 0 && off.written.length) {
        // master wrote exactly what the words name with no model turn: ON is identical (no cost / latency regression)
        expect(on.written).toEqual(off.written)
        expect(on.turns).toBe(0)
      } else {
        expect(on.turns).toBe(off.turns)
        expect(on.written).toEqual(off.written)
      }
    }, 60000)
  }
})

// ── B. one pin per gated call site (forced verdict) ──────────────────────────────────────────────────────────────────
const SITES = [
  ['one-target (single kind, lone target)', { board: () => TWO('NVDA', 'AMD'), msg: 'make the left chart weekly' }],
  ['all (single kind, every chart)', { board: () => FOUR(['SPY', 'QQQ', 'NVDA', 'TSLA']), msg: 'make all charts weekly' }],
  ['named-set (single kind, a set the words name)', { board: () => FOUR(['SPY', 'QQQ', 'NVDA', 'TSLA']), msg: 'add rsi to all the daily charts' }],
  ['multi-kind (several kinds, one target each)', { board: () => ONE('QQQ'), msg: 'add vwap and switch to 5 minutes' }],
  ['resolved (the reader named the target)', { board: () => TWO('NVDA', 'AMD'), msg: 'duplicate the left chart' }],
  ['follow-up (resolveFollowUp)', { board: () => TWO('NVDA', 'AMD'), msg: 'Make the fast one green', prior: ['add the 9 and 20 ema to the left chart'] }],
  ['retarget ("no, the other one")', { board: () => TWO('NVDA', 'AMD'), msg: 'no, the right one', prior: ['make the left chart weekly'] }],
  ['multichart ops (side by side)', { board: () => TWO('NVDA', 'AMD'), msg: 'NVDA and AMD side by side, both weekly' }],
  ['multichart steps (reuse one, add one)', { board: () => ONE('NVDA'), msg: 'show NVDA and AAPL side by side, both weekly' }],
  ['compound (each step, before anything runs)', { board: () => TWO('NVDA', 'AMD'), msg: 'make the left chart weekly then put the right chart on log scale' }],
  ['created-ref (routing v2: a chart this request creates)', { board: () => BOARD([['cl', 0, 0, 12, 10], ['cr', 12, 0, 12, 10]], ['NVDA', 'AMD']), msg: 'add a chart for MSFT and put the 50 SMA on it' }],
]
describe('B. per gate site: a forced "not sure" yields there, exactly once, nothing written', () => {
  for (const [site, c] of SITES) {
    it(`${site}: forced → no write + one planner turn; not forced → master's fast write`, async () => {
      const free = await run({ ...c, on: true, prior: c.prior || [] })
      expect(free.written.length, `not vacuous: "${c.msg}" is a fast write here (turns ${free.turns}, yields ${free.yields}, out ${free.out.slice(0, 300)})`).toBeGreaterThan(0)
      expect(free.turns).toBe(0)
      // the prior turn runs unforced; only the message under test meets the forced verdict
      const p0 = c.prior || []
      let forcedRun
      {
        const prior = p0
        globalThis.__SHORTCUT_FORCE_DECLINE = false
        const runForced = async () => {
          const p = setupPanel()
          const harness = globalThis.fetch
          globalThis.fetch = vi.fn(async (u, i) => (String(u) === '/api/agent/config'
            ? new Response(JSON.stringify({ stream: false, planner: 'v1', routing_v2: true, shortcut_targets: true }), { status: 200, headers: { 'content-type': 'application/json' } })
            : harness(u, i)))
          _resetAgentConfig(); await loadAgentConfig()
          const { board: b, h, say } = p.mount(...c.board())
          for (const m of prior) await say(m)
          const snap = () => b.state.widgets.map(w => JSON.stringify([w.opts, p.instancesOn(b, w.id).length])).concat(h.charts.list().map(x => JSON.stringify(x)))
          const before = snap(); const t0 = p.turns()
          globalThis.__SHORTCUT_FORCE_DECLINE = true
          await say(c.msg)
          globalThis.__SHORTCUT_FORCE_DECLINE = false
          const after = snap()
          return { changed: before.some((x, i) => x !== after[i]), turns: p.turns() - t0 }
        }
        forcedRun = await runForced()
      }
      expect(forcedRun.changed, 'nothing written before the handover').toBe(false)
      expect(forcedRun.turns, 'exactly one planner turn').toBe(1)
    }, 60000)
  }
})

// ── B (compound). each of the compound path's TWO guards alone ───────────────────────────────────────────────────────────
// The compound reading is gated twice: the PREFLIGHT (every step's targeted writes, read on the board as the message was sent,
// before anything runs) and the PER-STEP GATE (runCompound's `gate`, each step as it runs, on the board and conversation the
// earlier steps left; a decline takes back what ran). The two read at different moments, so they can disagree. Each pin below is
// a real state where ONE guard's read says "not sure" and the other's says "sure": the forced verdict of B cannot tell them
// apart (both decline there), so these are what turn red when either guard is removed on its own.
describe('B. per gate site (compound, each guard alone): one guard reads "not sure" where the other reads "sure"', () => {
  it('PREFLIGHT only: AMD is the conversation\'s chart, the click is on NVDA — "make the NVDA chart weekly then put it on log scale"', async () => {
    // before anything runs, "it" reads as the clicked NVDA chart while the conversation's chart is AMD (anaphor-click); once step 1
    // has written NVDA, NVDA IS the conversation's chart, so the per-step gate's read at step 2 is sure (without the preflight,
    // both steps write NVDA with no planner turn — master's reading)
    const c = { board: () => TWO('NVDA', 'AMD'), selected: 'cl', prior: ['switch the AMD chart to weekly'], msg: 'make the NVDA chart weekly then put it on log scale' }
    const off = await run({ ...c, on: false })
    expect(off.written, 'control: the old path writes NVDA for both steps').toEqual(['cl'])
    expect(off.turns).toBe(0)
    const on = await run({ ...c, on: true })
    expect(on.yields, 'the preflight declined it').toContain('compound-preflight:anaphor-click')
    expect(on.yields.filter(y => y.startsWith('compound:')), 'nothing ran, so the per-step gate never read it').toEqual([])
    expect(on.written, 'nothing written, nothing taken back').toEqual([])
    expect(on.receipts).toBe(0)
    expect(on.turns, 'exactly one planner turn').toBe(1)
  }, 60000)
  it('PER-STEP GATE only: no click and no conversation chart when sent; the click lands on NVDA after step 1 — "make the AMD chart weekly then put it on log scale"', async () => {
    const c = { board: () => TWO('NVDA', 'AMD'), msg: 'make the AMD chart weekly then put it on log scale' }
    // not vacuous: with no click mid-run, the preflight and both step gates are sure — AMD gets both writes, no planner turn
    const calm = await run({ ...c, on: true })
    expect(calm.written).toEqual(['cr'])
    expect(calm.turns).toBe(0)
    expect(calm.yields).toEqual([])
    // the click lands on NVDA once step 1 has changed AMD: at step 2 "it" reads as the clicked NVDA while the conversation's chart
    // is now AMD (anaphor-click) — a read the preflight never had (there was no click and no conversation chart when it read)
    const late = { ...c, midClick: { after: 'cr', to: 'cl' } }
    const off = await run({ ...late, on: false })
    expect(off.written, 'control: the old path puts NVDA on log scale').toContain('cl')
    expect(off.turns).toBe(0)
    const on = await run({ ...late, on: true })
    expect(on.yields, 'the preflight was sure; the per-step gate declined step 2').toEqual(['compound:anaphor-click'])
    expect(on.written, 'NVDA is never written').not.toContain('cl')
    expect(on.shown, 'step 1 taken back: every chart shows what it showed before').toEqual([])
    expect(on.turns, 'exactly one planner turn').toBe(1)
  }, 60000)
})

// ── C. the classes, synthetic wording: old path (OFF) writes the wrong chart; ON yields once ────────────────────────────
const CLASSES = [
  ['W1 "it" means the chart this conversation changed, not the stale click', { board: () => TWO('NVDA', 'AMD'), selected: 'cl', prior: ['switch the AMD chart to weekly'], msg: 'put it on log scale', wrong: 'cl', rail: 'anaphor-click' }],
  ['W1 (indicator family)', { board: () => TWO('NVDA', 'AMD'), selected: 'cl', prior: ['switch the AMD chart to weekly'], msg: 'add rsi to it', wrong: 'cl', rail: 'anaphor-click' }],
  ['W1 (symbol family)', { board: () => TWO('NVDA', 'AMD'), selected: 'cl', prior: ['switch the AMD chart to weekly'], msg: 'switch it to MSFT', wrong: 'cl', rail: 'anaphor-click' }],
  ['W3 "that one" after a named change, stale click', { board: () => TWO('NVDA', 'AMD'), selected: 'cl', prior: ['add rsi to the AMD chart'], msg: 'make that one weekly', wrong: 'cl', rail: 'anaphor-click' }],
  ['W4 the ticker ALL vs the word "all"', { board: ALL_BOARD, msg: 'make ALL weekly', wrong: 'c1', rail: 'set-ticker' }],
  ['W5 "the top chart" on an L layout (the tall left chart is at the top too)', { board: L_LAYOUT, msg: 'make the top chart weekly', wrong: 'b', rail: 'position' }],
]
describe('C. the wrong-chart classes', () => {
  for (const [name, c] of CLASSES) {
    it(`${name}: OFF = master's wrong write (old path); ON = the wrong chart NOT written, nothing written, one planner turn`, async () => {
      const off = await run({ ...c, on: false })
      expect(off.written).toContain(c.wrong)
      expect(off.turns).toBe(0)
      expect(off.receipts, 'control: the old path writes with a receipt').toBeGreaterThan(0)
      const on = await run({ ...c, on: true })
      expect(on.written, `flag ON must not write the wrong chart ${c.wrong}`).not.toContain(c.wrong)
      expect(on.written).toEqual([])
      expect(on.receipts, 'no receipt before the handover').toBe(0)
      expect(on.turns).toBe(1)
      expect(on.yields.some(y => y.endsWith(`:${c.rail}`)), `the ${c.rail} rail fired (${on.yields})`).toBe(true)
    }, 60000)
  }
  it('W2 is not encoded either way: a bare follow-up with a stale click behaves the same with the flag on and off', async () => {
    const c = { board: () => TWO('NVDA', 'AMD'), selected: 'cl', prior: ['make the AMD chart weekly'], msg: 'now add rsi' }
    const off = await run({ ...c, on: false })
    const on = await run({ ...c, on: true })
    expect(on.written).toEqual(off.written)
    expect(on.turns).toBe(off.turns)
  }, 60000)
})

// ── G. the family rails: one pin each (its own reason), yield = the planner's turn and nothing else, edges ─────────────
// Geometry is the test's own (independent of the rail): a chart touches an edge when its cell does.
const LAYOUTS = {
  L: () => BOARD([['a', 0, 0, 12, 20], ['b', 12, 0, 12, 10], ['c', 12, 10, 12, 10]], ['SPY', 'QQQ', 'NVDA']),
  T: () => BOARD([['t', 0, 0, 24, 10], ['u', 0, 10, 12, 10], ['v', 12, 10, 12, 10]], ['SPY', 'QQQ', 'NVDA']),
  ROW3: () => BOARD([['r0', 0, 0, 8, 20], ['r1', 8, 0, 8, 20], ['r2', 16, 0, 8, 20]], ['SPY', 'QQQ', 'NVDA']),
  COL3: () => BOARD([['k0', 0, 0, 24, 6], ['k1', 0, 6, 24, 6], ['k2', 0, 12, 24, 6]], ['SPY', 'QQQ', 'NVDA']),
  SINGLE: () => ONE('QQQ'),
}
const fitsOf = (layout, word) => {
  const cells = LAYOUTS[layout]()[0]
  const minX = Math.min(...cells.map(c => c.x)), minY = Math.min(...cells.map(c => c.y))
  const maxX = Math.max(...cells.map(c => c.x + c.w)), maxY = Math.max(...cells.map(c => c.y + c.h))
  const at = { top: c => c.y === minY, bottom: c => c.y + c.h === maxY, left: c => c.x === minX, right: c => c.x + c.w === maxX }[word]
  return at ? cells.filter(at).map(c => c.id) : null                  // null: the word names no edge cell
}
const OBS = []                                                         // what the pins saw, for the report (SHORTCUT_OBS)
afterAll(() => { if (globalThis.process.env.SHORTCUT_OBS) fs.writeFileSync(globalThis.process.env.SHORTCUT_OBS, JSON.stringify(OBS, null, 1)) })
const RAILS = ['anaphor-click', 'set-ticker', 'position']
const railYields = (r) => r.yields.filter(y => RAILS.some(k => y.endsWith(`:${k}`)))

describe('G1. one pin per family rail: the rail itself fires (its reason), on a case the shared gate alone passes', () => {
  // the shared gate alone passing these is what the 12-09 probes measured (16 reds before the rails); each rail's drop-it
  // mutant turns exactly its own pin red
  const PER_RAIL = [
    ['anaphor-click', { board: () => TWO('NVDA', 'AMD'), selected: 'cl', prior: ['switch the AMD chart to weekly'], msg: 'put it on log scale', wrong: 'cl' }],
    ['set-ticker', { board: ALL_BOARD, msg: 'make ALL weekly', wrong: 'c1' }],
    ['position', { board: L_LAYOUT, msg: 'make the top chart weekly', wrong: 'b' }],
  ]
  for (const [rail, c] of PER_RAIL) {
    it(`${rail}: "${c.msg}" yields for "${rail}" — the wrong chart is not written, no receipt, one planner turn`, async () => {
      const on = await run({ ...c, on: true })
      expect(on.yields.map(y => y.split(':').pop())).toContain(rail)
      expect(on.written).not.toContain(c.wrong)
      expect(on.written).toEqual([])
      expect(on.receipts).toBe(0)
      expect(on.turns).toBe(1)
    }, 60000)
  }
})

// a fired rail YIELDS ONLY: the turn is the planner's — the same request the planner gets for these words when no instant
// reader takes them at all (the reference: fastParse reads nothing for that one message), and the reply on screen is the
// model's own; never a refusal, never a write on the shortcut's reading
describe('G2. a fired rail = exactly the planner path', () => {
  const CASES = [
    ['anaphor-click', { board: () => TWO('NVDA', 'AMD'), selected: 'cl', prior: ['switch the AMD chart to weekly'], msg: 'put it on log scale' }],
    ['set-ticker', { board: ALL_BOARD, msg: 'make ALL weekly' }],
    ['position', { board: L_LAYOUT, msg: 'make the top chart weekly' }],
  ]
  for (const [rail, c] of CASES) {
    it(`${rail}: the request body equals the no-shortcut reference; the reply is the model's; nothing else on screen`, async () => {
      const on = await run({ ...c, on: true })
      const ref = await run({ ...c, on: false, noFast: true })
      expect(ref.turns, 'the reference reached the planner').toBe(1)
      expect(on.turns).toBe(1)
      expect(JSON.stringify(on.body)).toBe(JSON.stringify(ref.body))
      expect(on.out).toContain(MODEL_SENTINEL)
      const prose = (o) => o.replace(MODEL_SENTINEL, '').replace(/\d{1,2}:\d{2}\s?[AP]M/g, '').trim()    // the clock on the stamp is not output
      expect(prose(on.out)).toBe(prose(ref.out))
      expect(on.receipts).toBe(0)
      expect(on.written).toEqual([])
    }, 60000)
  }
})

describe('G3. anaphor family (AUDIT-1): the conversation\'s chart vs the clicked chart', () => {
  // prior: a change NAMED on the right chart; the click: the left chart. The anaphor rail reads deixis's own ANAPHOR words.
  const WORDS = ['it', 'that', 'that one', 'that chart', 'this one', 'the same chart']
  for (const w of WORDS) {
    it(`"put ${w} on log scale" (conversation: AMD; click: NVDA)`, async () => {
      const c = { board: () => TWO('NVDA', 'AMD'), selected: 'cl', prior: ['switch the AMD chart to weekly'], msg: `put ${w} on log scale` }
      const off = await run({ ...c, on: false })
      const on = await run({ ...c, on: true })
      OBS.push({ g: 'anaphor', w, off: [off.written, off.turns], on: [on.written, on.turns, on.yields] })
      if (on.yields.length) { expect(on.written).toEqual([]); expect(on.receipts).toBe(0); expect(on.turns).toBe(1) }
      if (['it', 'that one', 'that chart'].includes(w)) expect(on.written, 'the anaphor means the conversation\'s chart').not.toContain('cl')
    }, 60000)
  }
  it('four charts: the conversation on c2, the click on c0 — "add rsi to it" never lands on c0', async () => {
    const c = { board: () => FOUR(['SPY', 'QQQ', 'NVDA', 'TSLA']), selected: 'c0', prior: ['make the NVDA chart weekly'], msg: 'add rsi to it' }
    const on = await run({ ...c, on: true })
    expect(on.written).not.toContain('c0')
    if (!on.written.length) expect(on.turns).toBe(1)
  }, 60000)
  it('an anaphor with no conversation chart yet: the rail does not fire (flag on == off)', async () => {
    const c = { board: () => TWO('NVDA', 'AMD'), selected: 'cl', msg: 'put it on log scale' }
    const off = await run({ ...c, on: false })
    const on = await run({ ...c, on: true })
    expect(railYields(on)).toEqual([])
    expect(on.written).toEqual(off.written)
    expect(on.turns).toBe(off.turns)
  }, 60000)
})

// every symbol in the harness's ticker universe that the set reader reads as a set word (derived, not typed)
const SET_SYMBOLS = TICKERS.map(([t]) => t).filter(t => /^[A-Z]{1,5}$/.test(t) && wordsNameASet(`make ${t} weekly`) && !wordsNameASet('make weekly'))
describe('G4. set-ticker family (AUDIT-1 / AUDIT-2): the BOARD\'s symbols, derived set-word symbols, short-ticker collisions', () => {
  it('NON-VACUITY: the derived set-word symbols include ALL', () => { expect(SET_SYMBOLS).toContain('ALL') })
  for (const t of SET_SYMBOLS) {
    it(`${t} on the board: "make ${t} weekly" never writes a chart that does not show ${t}`, async () => {
      const c = { board: () => FOUR([t, 'NOW', 'ARM', 'V']), msg: `make ${t} weekly` }
      const on = await run({ ...c, on: true })
      expect(on.written.every(id => id === 'c0'), `wrote ${on.written}`).toBe(true)
      if (!on.written.length) { expect(on.turns).toBe(1); expect(on.receipts).toBe(0) }
    }, 60000)
    it(`${t} NOT on the board: "make ${t} weekly" is not a set-ticker case (the rail reads the board, not the parse)`, async () => {
      const on = await run({ board: () => FOUR(['SPY', 'QQQ', 'NVDA', 'TSLA']), msg: `make ${t} weekly`, on: true })
      expect(on.yields.filter(y => y.endsWith(':set-ticker'))).toEqual([])
    }, 60000)
  }
  const SHORT = () => FOUR(['ALL', 'ON', 'IT', 'ANY'])
  const SAME = [
    ['the word "all charts" with ALL on the board', { board: SHORT, msg: 'make all charts weekly' }],
    ['the ticker IT', { board: SHORT, msg: 'put IT on log scale' }],
    ['the ticker ON', { board: SHORT, msg: 'make ON weekly' }],
    ['the ticker ANY', { board: SHORT, msg: 'make ANY weekly' }],
    ['lowercase "it" with the ticker IT on the board, no conversation chart', { board: SHORT, msg: 'put it on log scale' }],
    // 12-10: a compare phrase's lowercase set word stays the set word (the typed-symbol reading is upper case only)
    ['lowercase "stop comparing on all" with ALL on the board', { board: SHORT, msg: 'stop comparing on all' }],
  ]
  for (const [name, c] of SAME) {
    it(`${name}: no family rail fires; flag on == off`, async () => {
      const off = await run({ ...c, on: false })
      const on = await run({ ...c, on: true })
      OBS.push({ g: 'short', msg: c.msg, off: [off.written, off.turns], on: [on.written, on.turns, on.yields] })
      expect(railYields(on)).toEqual([])
      expect(on.written).toEqual(off.written)
      expect(on.turns).toBe(off.turns)
    }, 60000)
  }
  it('ALL ON IT ANY: "make ALL weekly" yields on the set-ticker rail', async () => {
    const on = await run({ board: SHORT, msg: 'make ALL weekly', on: true })
    expect(on.yields.some(y => y.endsWith(':set-ticker'))).toBe(true)
    expect(on.written).toEqual([])
  }, 60000)
  // 12-10 (master's derived table gained chart.compare): a compare phrase reads its symbols as compare subjects, so the target
  // reader names no ticker there; the symbol typed exactly as the board shows it still counts
  it('ALL ON IT ANY: "stop comparing on ALL" yields on the set-ticker rail (a compare phrase)', async () => {
    const on = await run({ board: SHORT, msg: 'stop comparing on ALL', on: true })
    expect(on.yields.some(y => y.endsWith(':set-ticker'))).toBe(true)
    expect(on.written).toEqual([])
  }, 60000)
  it('lowercase "it" after a change on the ON chart, the IT chart clicked: never the clicked IT chart', async () => {
    const on = await run({ board: SHORT, selected: 'c2', prior: ['make the ON chart weekly'], msg: 'put it on log scale', on: true })
    expect(on.written).not.toContain('c2')
    if (!on.written.length) expect(on.turns).toBe(1)
  }, 60000)
})

describe('G5. position family (AUDIT-1): the reader\'s position vs the board\'s real cell edges', () => {
  for (const layout of Object.keys(LAYOUTS)) for (const word of ['top', 'bottom', 'left', 'right', 'middle']) {
    it(`${layout} · "make the ${word} chart weekly"`, async () => {
      const c = { board: LAYOUTS[layout], msg: `make the ${word} chart weekly` }
      const off = await run({ ...c, on: false })
      const on = await run({ ...c, on: true })
      const fits = fitsOf(layout, word)
      OBS.push({ g: 'position', layout, word, fits, off: [off.written, off.turns], on: [on.written, on.turns, on.yields] })
      if (on.yields.length) { expect(on.written).toEqual([]); expect(on.receipts).toBe(0); expect(on.turns).toBe(1) }
      if (fits) {
        expect(on.written.every(id => fits.includes(id)), `ON wrote ${on.written}; the ${word} edge holds ${fits}`).toBe(true)
        // one edge word that fits several charts: all of them (a set) or none (asked) — never a guess at one
        if (fits.length > 1 && on.written.length) expect(on.written.sort()).toEqual([...fits].sort())
        // master wrote exactly what fits, instantly: no over-fire
        if (off.turns === 0 && off.written.length && [...off.written].sort().join() === [...fits].sort().join()) { expect(on.written.sort()).toEqual([...off.written].sort()); expect(on.turns).toBe(0) }
      } else {
        expect(on.yields.filter(y => y.endsWith(':position')), 'a word naming no edge is not the position rail\'s').toEqual([])
      }
    }, 60000)
  }
})

describe('G6. a one-chart board: the forced-unique target never makes a rail fire', () => {
  const CASES = [
    ['position word', { msg: 'make the top chart weekly' }],
    ['anaphor after a change, the chart clicked', { selected: 'c', prior: ['make the chart weekly'], msg: 'put it on log scale' }],
    ['"that one" after a change, nothing clicked', { prior: ['add rsi to the chart'], msg: 'make that one weekly' }],
  ]
  for (const [name, c] of CASES) {
    it(name, async () => {
      const off = await run({ ...c, board: () => ONE('QQQ'), on: false })
      const on = await run({ ...c, board: () => ONE('QQQ'), on: true })
      expect(railYields(on)).toEqual([])
      expect(on.written).toEqual(off.written)
      expect(on.turns).toBe(off.turns)
    }, 60000)
  }
})

// ── D. unambiguous shortcuts stay fast with the flag on ───────────────────────────────────────────────────────────────
const FAMILIES = { timeframe: 'make $ weekly', indicator: 'add rsi to $', symbol: 'switch $ to MSFT', scale: 'put $ on log scale', type: 'make $ a line chart' }
describe('D. unambiguous shortcuts stay on the fast path (no cost or latency regression)', () => {
  for (const [fam, t] of Object.entries(FAMILIES)) {
    it(`${fam}: one chart on the board`, async () => {
      const on = await run({ board: () => ONE('QQQ'), msg: t.replace('$', 'the chart'), on: true })
      expect(on.turns).toBe(0)
      expect(on.written.length).toBeGreaterThan(0)
    }, 60000)
    it(`${fam}: a named ticker, with another chart clicked`, async () => {
      const on = await run({ board: () => TWO('NVDA', 'AMD'), selected: 'cl', msg: t.replace('$', 'the AMD chart'), on: true })
      expect(on.turns).toBe(0)
      expect(on.written).toContain('cr')
      expect(on.written).not.toContain('cl')
    }, 60000)
  }
  it('a non-chart shortcut (a named watchlist) stays fast', async () => {
    const on = await run({ board: () => ONE('QQQ'), msg: 'make all charts weekly', on: true })
    expect(on.turns).toBe(0)
  }, 60000)
})

// ── E. the flag is read from the server config only ──────────────────────────────────────────────────────────────────
describe('E. the flag', () => {
  it('is server-delivered: absent / false / not exactly true in the config = off', async () => {
    for (const v of [undefined, false, 'true', 1, 'yes']) {
      setupPanel()
      const harness = globalThis.fetch
      globalThis.fetch = vi.fn(async (u, i) => (String(u) === '/api/agent/config'
        ? new Response(JSON.stringify({ stream: false, ...(v === undefined ? {} : { shortcut_targets: v }) }), { status: 200, headers: { 'content-type': 'application/json' } })
        : harness(u, i)))
      _resetAgentConfig(); await loadAgentConfig()
      expect(serverShortcutTargets()).toBe(false)
      cleanup()
    }
  }, 60000)
  it('a model-bound message sends the same request body with the flag on and off', async () => {
    const c = { board: () => TWO('NVDA', 'AMD'), msg: 'add the same rsi as NVDA to AMD' }
    const off = await run({ ...c, on: false })
    const on = await run({ ...c, on: true })
    expect(off.turns).toBe(1)
    expect(JSON.stringify(on.body)).toBe(JSON.stringify(off.body))
  }, 60000)
})

// ── F. flag OFF = master, byte for byte (the fixture was captured on master 7ca35fd5, re-captured on master 327c2e4a21 at the merge, same runner) ─────────────
// boards: TWO = NVDA | AMD (cl, cr); FOUR = SPY QQQ / NVDA TSLA (c0..c3); ALL = ALL NOW / ARM V; L = tall SPY | QQQ over NVDA
const GOLDEN_CASES = [
  ['TWO', null, [], 'make the left chart weekly'], ['TWO', 'cl', [], 'add rsi to the AMD chart'], ['TWO', null, [], 'add rsi to nvda'],
  ['TWO', 'cl', ['switch the AMD chart to weekly'], 'put it on log scale'], ['TWO', 'cl', ['add rsi to the AMD chart'], 'make that one weekly'],
  ['TWO', 'cl', ['make the AMD chart weekly'], 'now add rsi'], ['TWO', null, [], 'add the same rsi as NVDA to AMD'],
  ['TWO', null, [], 'make AMD weekly like NVDA'], ['FOUR', null, [], 'make all charts weekly'], ['FOUR', null, [], 'add rsi to the third chart'],
  ['FOUR', null, [], 'make the top chart weekly'], ['ALL', null, [], 'make ALL weekly'], ['L', null, [], 'make the top chart weekly'],
  ['FOUR', null, [], 'put rsi on the chart next to SPY'], ['TWO', null, [], 'make the left chart weekly then put the right chart on log scale'],
]
// The fixture holds, per case, master's turn count and the sha256 of master's EXACT outcome JSON (every widget's opts and
// instance count, every chart read, the turn count, the planner request body) — the comparison stays byte-for-byte, the
// public file stays small. A mismatch writes the full outcome to SHORTCUT_GOLDEN_DUMP for diagnosis.
const GOLDEN_PATH = path.join(REPO, 'app/src/agent/__fixtures__/shortcutTargets/master-flag-off.json')
const sha256 = (s) => createHash('sha256').update(s, 'utf8').digest('hex')
const golden = () => JSON.parse(fs.readFileSync(GOLDEN_PATH, 'utf8'))
const GBOARDS = { TWO: () => TWO('NVDA', 'AMD'), FOUR: () => FOUR(['SPY', 'QQQ', 'NVDA', 'TSLA']), ALL: ALL_BOARD, L: L_LAYOUT }
describe('F. flag off: outcomes and planner request bodies are master\'s, byte for byte', () => {
  it('the fixture covers every golden case', () => {
    expect(Object.keys(golden()).sort()).toEqual(GOLDEN_CASES.map(([b, s, pr, m]) => `${b}|${s}|${pr.join('/')}|${m}`).sort())
  })
  for (const [b, sel, prior, msg] of GOLDEN_CASES) {
    it(`${b} · ${msg}`, async () => {
      const p = setupPanel()
      const harness = globalThis.fetch
      globalThis.fetch = vi.fn(async (u, i) => (String(u) === '/api/agent/config' ? new Response(JSON.stringify({ stream: false, planner: 'v1', routing_v2: true }), { status: 200, headers: { 'content-type': 'application/json' } }) : harness(u, i)))
      _resetAgentConfig(); await loadAgentConfig()
      const { board, h, say } = p.mount(...GBOARDS[b]())
      if (sel) p.select(sel)
      for (const m of prior) await say(m)
      const t0 = p.turns()
      await say(msg)
      const got = { widgets: board.state.widgets.map(w => [w.id, w.opts, p.instancesOn(board, w.id).length]), charts: h.charts.list(), turns: p.turns() - t0, body: p.turns() > t0 ? p.lastTurnBody() : null }
      const want = golden()[`${b}|${sel}|${prior.join('/')}|${msg}`]
      const digest = sha256(JSON.stringify(got))
      if (globalThis.process.env.SHORTCUT_GOLDEN_DUMP && digest !== want.sha256) fs.writeFileSync(`${globalThis.process.env.SHORTCUT_GOLDEN_DUMP}/${b}-${msg.replace(/\W+/g, '_')}.json`, JSON.stringify({ got, want }, null, 1))
      expect(got.turns).toBe(want.turns)
      expect(digest).toBe(want.sha256)
    }, 60000)
  }
})

// ── F (compound). flag OFF on the compound path = master, byte for byte: the board, the reply, every ledger record and every
// planner request body. The fixture was RECORDED ON MASTER (its commit is in the file, `recordedOn`) by running the block
// between the COMPOUND-GOLDEN markers, copied verbatim into a scratch test on a master worktree — never this PR's own output.
// >>> COMPOUND-GOLDEN
const COMPOUND_GOLDEN_CASES = [
  ['TWO', null, [], 'switch the AMD chart to NVDA then make the NVDA chart weekly'],   // a step it cannot settle: the run stops there
  ['TWO', null, [], 'make the AMD chart weekly then put it on log scale'],            // both steps on the chart step 1 names
  ['TWO', 'cl', [], 'make the AMD chart weekly then put it on log scale'],            // the same with a click on the other chart
  ['TWO', null, [], 'make the left chart weekly then undo that'],                    // an Undo step
  ['TWO', 'cl', [], 'make the AMD chart weekly then add rsi to it'],                 // one the fast path hands to the planner whole
]
const compoundKey = ([b, s, pr, m]) => `${b}|${s}|${pr.join('/')}|${m}`
async function compoundOutcome([b, sel, prior, msg], boards) {
  const p = setupPanel()
  const harness = globalThis.fetch
  globalThis.fetch = vi.fn(async (u, i) => (String(u) === '/api/agent/config' ? new Response(JSON.stringify({ stream: false, planner: 'v1', routing_v2: true }), { status: 200, headers: { 'content-type': 'application/json' } }) : harness(u, i)))
  _resetAgentConfig(); await loadAgentConfig()
  const { board, h, say } = p.mount(...boards[b]())
  if (sel) p.select(sel)
  for (const m of prior) await say(m)
  const c0 = p.st.calls.length
  const reply = await say(msg)
  const calls = p.st.calls.slice(c0)
  const got = {
    widgets: board.state.widgets.map(w => [w.id, w.opts, p.instancesOn(board, w.id).length]),
    charts: h.charts.list(),
    turns: calls.filter(c => c[1] === '/api/agent/turn').length,
    bodies: calls.filter(c => c[1] === '/api/agent/turn').map(c => c[2]),
    // (a record's telemetry timings — latency_ms, visible_ms, verified_ms — are wall-clock: kept as keys, the values masked)
    records: calls.filter(c => c[1] === '/api/agent/record').map(c => JSON.parse(JSON.stringify(c[2], (k, v) => (/_ms$/.test(k) && typeof v === 'number' ? '<ms>' : v)))),
    outcome: String(reply).replace(/\d{1,2}:\d{2}\s?[AP]M/g, '<time>'),
  }
  cleanup()
  return got
}
// <<< COMPOUND-GOLDEN
const COMPOUND_GOLDEN_PATH = path.join(REPO, 'app/src/agent/__fixtures__/shortcutTargets/master-flag-off-compound.json')
describe('F. flag off (compound path): board, reply, ledger records and planner request bodies are master\'s, byte for byte', () => {
  const g = () => JSON.parse(fs.readFileSync(COMPOUND_GOLDEN_PATH, 'utf8'))
  it('the fixture names the master commit it was recorded on and covers every case', () => {
    expect(g().recordedOn).toMatch(/^[0-9a-f]{40}$/)
    expect(Object.keys(g().cases).sort()).toEqual(COMPOUND_GOLDEN_CASES.map(compoundKey).sort())
  })
  for (const c of COMPOUND_GOLDEN_CASES) {
    it(`${c[0]} · ${c[1] ? `click ${c[1]} · ` : ''}${c[3]}`, async () => {
      const got = await compoundOutcome(c, GBOARDS)
      const want = g().cases[compoundKey(c)]
      expect(got.turns).toBe(want.turns)
      expect(got.outcome).toBe(want.outcome)
      expect(got.records.length).toBe(want.records)
      expect(sha256(JSON.stringify(got))).toBe(want.sha256)
    }, 60000)
  }
})

// ── F2. the golden cases with the flag ON: every case that yields is named here (false yields are counted, not hidden) ───
// measured 12-09: exactly the four wrong-chart cases (W1, W3, W4, W5); every other golden case is untouched by the flag. (The
// first measurement also yielded the compound "make the left chart weekly then put the right chart on log scale": the position
// rail read the WHOLE message against step 1's write — a false yield, fixed by the rails reading each step's own clause.)
const GOLDEN_ON_YIELDS = ['TWO|put it on log scale', 'TWO|make that one weekly', 'ALL|make ALL weekly', 'L|make the top chart weekly']
describe('F2. flag on over the golden cases: which yield', () => {
  const seen = []
  for (const [b, sel, prior, msg] of GOLDEN_CASES) {
    it(`${b} · ${msg}`, async () => {
      const on = await run({ board: GBOARDS[b], selected: sel, prior, msg, on: true })
      if (on.yields.length) { seen.push(`${b}|${msg}`); expect(on.written).toEqual([]); expect(on.receipts).toBe(0); expect(on.turns).toBe(1) }
      OBS.push({ g: 'golden-on', b, msg, on: [on.written, on.turns, on.yields] })
    }, 60000)
  }
  it('the yielding golden cases are exactly the named ones', () => {
    if (GOLDEN_ON_YIELDS) expect(seen.sort()).toEqual([...GOLDEN_ON_YIELDS].sort())
    else OBS.push({ g: 'golden-on-yields', seen })
  })
})
