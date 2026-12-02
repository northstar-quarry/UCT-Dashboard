// IMPLICIT CHART TARGET — the FAMILY (owner 12-01: the 16 unnecessary approval cards of G2 "anaphor none"). Which chart a write
// is for when the words do not say it outright: a clicked (selected / maximized) chart, a clause whose object is elided after a
// clause that names a chart, a single-chart board, a set, a selection that changed between turns. Under `on` a request whose
// target is obvious applies with no ask and no card; a write onto a chart the words do NOT point at is never silent.
// GENERATED: every situation × every op (and op pair) × routing v1/v2 × ledger mode shadow/on, through the REAL panel (panelHarness:
// AgentPanel + useAgent + the board writer) with the model plan scripted. The message words are composed from per-op fragments
// (FRAG) and per-situation templates — no test phrase is special-cased in the code under test. No paid call. Evidence: LOCAL / SIMULATED.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import process from 'node:process'
import { cleanup, screen } from '@testing-library/react'
import { setupPanel, bareSettings } from '../testing/panelHarness'
import { loadAgentConfig, _resetAgentConfig } from '../agentClient'
import { routingV2Active } from '../nlm1/flag'
import { _resetTurns } from '../trace'
import { registerBuiltins } from '../builtins'
import { ledgerCensus, _resetLedger } from './ledger.js'
import { _setLedgerTestMode } from './flag.js'

vi.mock('../../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
registerBuiltins()

// each op: what it is called with no chart (`bare`), aimed at words X (`at`), the op the model plans, and its effect on a widget
const FRAG = {
  timeframe: { bare: 'switch to the 1-hour timeframe', at: (X) => `switch ${X} to the 1-hour timeframe` },
  ema: { bare: 'add a 20 EMA', at: (X) => `add a 20 EMA to ${X}` },
  bars: { bare: 'switch to bars', at: (X) => `switch ${X} to bars` },
  log: { bare: 'put on a log scale', at: (X) => `put ${X} on a log scale` },
}
const OPNAMES = Object.keys(FRAG)
const PAIRS = OPNAMES.flatMap(a => OPNAMES.filter(b => b !== a).map(b => [a, b])).filter((_, i) => i % 3 === 0)   // 4 of the 12 ordered pairs

let p
const stored = (b, id) => JSON.stringify(b.state.widgets.find(w => w.id === id))
const tfOf = (b, id) => b.state.widgets.find(w => w.id === id).opts?.tf || 'D'
const snap = (b) => b.state.widgets.map(w => stored(b, w.id))
const chartRef = (body, sym) => body.context.charts.find(c => c.label === `Chart (${sym})`).ref
const ixeRef = (body, sym) => body.context.indicatorEdits.find(x => x.symbol === sym).ref
const OPS = {
  timeframe: (b, s) => ({ action: 'chart.setTimeframe', target: chartRef(b, s), args: { timeframe: '60' } }),
  ema: (b, s) => ({ action: 'indicator.add', target: ixeRef(b, s), args: { defId: 'ema', inputs: [{ key: 'period', value: 20 }] } }),
  bars: (b, s) => ({ action: 'chart.setType', target: chartRef(b, s), args: { type: 'bars' } }),
  log: (b, s) => ({ action: 'chart.setScale', target: chartRef(b, s), args: { scale: 'log' } }),
}
const effect = {
  timeframe: (b, id) => tfOf(b, id) === '60',
  ema: (b, id) => p.brief(b, id).includes('movingAverage(20 ema)'),
  bars: (b, id) => /"chartType":"bars"/.test(stored(b, id)),
  log: (b, id) => /"logScale":true/.test(stored(b, id)),
}
// the scripted model plan: [[op, symbol], …]
const plan = (pairs) => (body) => p.env('apply', pairs.map(([k, sym]) => OPS[k](body, sym)))

async function routing(v2) {
  const inner = globalThis.fetch
  globalThis.fetch = vi.fn(async (url, init = {}) => (url === '/api/agent/config'
    ? new Response(JSON.stringify({ conversations: [], routing_v2: v2 }), { status: 200, headers: { 'content-type': 'application/json' } })
    : inner(url, init)))
  try { localStorage.setItem('uct.agent.routingV2', v2 ? '1' : '0') } catch { /* */ }
  _resetAgentConfig()
  await loadAgentConfig()
  expect(routingV2Active()).toBe(v2)
}
const mount = (syms, sel = null) => {
  const widgets = syms.map((_, i) => ({ id: `w${i}`, x: i * 12, y: 0, w: 12, h: 20, type: 'chart', color: 'N', opts: { tf: 'D', settings: bareSettings() } }))
  const m = p.mount(widgets, Object.fromEntries(widgets.map((w, i) => [`N:${w.id}`, syms[i]])))
  if (sel) p.select(sel)
  return m
}
const transcript = () => screen.getByTestId('agent-transcript').textContent
const pushes = (role) => (ledgerCensus().rows || []).reduce((a, r) => a + (r?.census?.pushes?.[role] || 0), 0)
const ASKED = /Which chart|Did you mean|nothing has changed yet|I read each part|Apply as I read it/i
// applied with nothing in the way: no question, no approval card, no "Apply as I read it"
function noFriction() {
  expect(pushes('question'), `no question · ${transcript()}`).toBe(0)
  expect(pushes('proposal'), `no card · ${transcript()}`).toBe(0)
  expect(p.proposals(), transcript()).toHaveLength(0)
  expect(transcript()).not.toMatch(/Apply as I read it/)
}
// a write the words did not point at was NOT made: the chart is unchanged, and the member was asked or shown a card — or the
// scripted (wrong) plan was never used: an instant reader served the words itself, with no model call
function heldBack(board, id, before) {
  expect(stored(board, id), transcript()).toBe(before)
  expect(ASKED.test(transcript()) || p.proposals().length > 0 || p.turns() === 0, transcript()).toBe(true)
}

const SPY = 'w0'
const NVDA = 'w1'

describe.skipIf(!!process.env.UCT_TEST_LEDGER)('implicit chart target — the family (sets the ledger mode itself; skipped under the shadow census)', () => {
  for (const mode of ['shadow', 'on']) for (const v2 of [false, true]) describe(`[ledger ${mode}] [routing ${v2 ? 'v2' : 'v1'}]`, () => {
    beforeEach(async () => { p = setupPanel(); _resetTurns(); _resetLedger(); _setLedgerTestMode(mode); await routing(v2) })
    afterEach(() => { vi.restoreAllMocks(); cleanup(); _setLedgerTestMode(null) })

    // (a) one chart clicked, the words name none and point at none: the click
    it.each(OPNAMES)('(a) NVDA clicked, "%s" with no chart in the words → NVDA, no ask / card', async (k) => {
      const m = mount(['SPY', 'NVDA'], NVDA)
      const spy0 = stored(m.board, SPY)
      p.st.envelopes.push(plan([[k, 'NVDA']]))
      await m.say(`${FRAG[k].bare[0].toUpperCase()}${FRAG[k].bare.slice(1)}.`)
      expect(effect[k](m.board, NVDA), transcript()).toBe(true)
      expect(stored(m.board, SPY)).toBe(spy0)
      noFriction()
    }, 60000)
    // (a) two clauses, neither names a chart: both are the click
    it.each(PAIRS)('(a) NVDA clicked, "%s and %s", no chart in the words → both on NVDA, no ask / card', async (a, b) => {
      const m = mount(['SPY', 'NVDA'], NVDA)
      const spy0 = stored(m.board, SPY)
      p.st.envelopes.push(plan([[a, 'NVDA'], [b, 'NVDA']]))
      await m.say(`${FRAG[a].bare} and ${FRAG[b].bare}`)
      expect(effect[a](m.board, NVDA) && effect[b](m.board, NVDA), transcript()).toBe(true)
      expect(stored(m.board, SPY)).toBe(spy0)
      noFriction()
    }, 60000)
    // (b) the click pointed at: "this chart" / "it"
    it.each(OPNAMES.flatMap(k => ['this chart', 'it'].map(r => [k, r])))('(b) NVDA clicked, "%s" on "%s" → NVDA, no ask / card', async (k, r) => {
      const m = mount(['SPY', 'NVDA'], NVDA)
      const spy0 = stored(m.board, SPY)
      p.st.envelopes.push(plan([[k, 'NVDA']]))
      await m.say(FRAG[k].at(r))
      expect(effect[k](m.board, NVDA), transcript()).toBe(true)
      expect(stored(m.board, SPY)).toBe(spy0)
      noFriction()
    }, 60000)
    // (d) a board of one chart, nothing clicked: that chart
    it.each(OPNAMES)('(d) one chart, nothing clicked, "%s" → that chart, no ask / card', async (k) => {
      const m = mount(['SPY'])
      p.st.envelopes.push(plan([[k, 'SPY']]))
      await m.say(FRAG[k].bare)
      expect(effect[k](m.board, SPY), transcript()).toBe(true)
      noFriction()
    }, 60000)
    // (e) two charts, nothing clicked, the words name none: UCT asks "which chart", or (the model's own pick, master's behaviour)
    // writes exactly ONE chart — never both, never a chart and then another
    it.each(OPNAMES)('(e) two charts, nothing clicked, "%s" → asked with nothing changed, or exactly one chart written', async (k) => {
      const m = mount(['SPY', 'NVDA'])
      const before = snap(m.board)
      p.st.envelopes.push(plan([[k, 'SPY']]))
      await m.say(FRAG[k].bare)
      const changed = snap(m.board).filter((s, i) => s !== before[i]).length
      expect(changed === 1 || (changed === 0 && ASKED.test(transcript())), `${changed} · ${transcript()}`).toBe(true)
      console.log(`FAMILY-E ${mode}/${v2 ? 'v2' : 'v1'}/${k}: ${changed ? 'applied-one' : 'asked'}`)
    }, 60000)
    // (f) NVDA clicked, the words name SPY: SPY — the words outrank the click
    it.each(OPNAMES)('(f) NVDA clicked, "%s" naming SPY → SPY, NVDA untouched, no ask / card', async (k) => {
      const m = mount(['SPY', 'NVDA'], NVDA)
      const nvda0 = stored(m.board, NVDA)
      p.st.envelopes.push(plan([[k, 'SPY']]))
      await m.say(FRAG[k].at('SPY'))
      expect(effect[k](m.board, SPY), transcript()).toBe(true)
      expect(stored(m.board, NVDA)).toBe(nvda0)
      noFriction()
    }, 60000)
    // (f') the ELIDED object (the G2 "anaphor none" family): a clause naming no chart after one naming SPY is SPY's, not the click's
    it.each(PAIRS)('(f\') NVDA clicked, "%s SPY and %s" (object elided) → both on SPY, NVDA untouched, no ask / card', async (a, b) => {
      const m = mount(['SPY', 'NVDA'], NVDA)
      const nvda0 = stored(m.board, NVDA)
      p.st.envelopes.push(plan([[a, 'SPY'], [b, 'SPY']]))
      await m.say(`${FRAG[a].at('SPY')} and ${FRAG[b].bare}`)
      expect(effect[a](m.board, SPY) && effect[b](m.board, SPY), transcript()).toBe(true)
      expect(stored(m.board, NVDA)).toBe(nvda0)
      noFriction()
    }, 60000)
    // (f'') AUDIT-1: across a SENTENCE break nothing is inherited — "What's SPY doing? <op>." with NVDA clicked is NOT carried to
    // SPY: it is master's behaviour in both modes (measured 12-01: master's own rail asks "Which chart do you mean?", nothing changed)
    // — never a silent SPY write, never the ledger's "Apply as I read it"
    it.each(OPNAMES.flatMap(k => ['? ', '.\n'].map(br => [k, br])))('(f\'\') NVDA clicked, "what\'s SPY doing" then "%s" after the break %j → as master: asked "which chart", nothing changed', async (k, br) => {
      const m = mount(['SPY', 'NVDA'], NVDA)
      const before = snap(m.board)
      p.st.envelopes.push(plan([[k, 'NVDA']]))
      await m.say(`What's SPY doing${br}${FRAG[k].bare[0].toUpperCase()}${FRAG[k].bare.slice(1)}.`)
      expect(snap(m.board), transcript()).toEqual(before)
      expect(transcript()).toMatch(/Which chart do you mean/)
      expect(transcript()).not.toMatch(/Apply as I read it/)
      expect(pushes('proposal'), transcript()).toBe(0)
    }, 60000)
    // (T1 choice, AUDIT-1) "<op> SPY. <Op>." with NVDA clicked, the model writes both on SPY: the 2nd sentence grounds to the
    // click, so T1 sees a crossing — it must never offer "Apply as I read it" moving the op onto NVDA (the click alone). NVDA untouched.
    it.each(PAIRS)('(T1 choice) NVDA clicked, "%s SPY. %s." the model writes both on SPY → no re-aim onto NVDA offered, NVDA untouched', async (a, b) => {
      const m = mount(['SPY', 'NVDA'], NVDA)
      const nvda0 = stored(m.board, NVDA)
      p.st.envelopes.push(plan([[a, 'SPY'], [b, 'SPY']]))
      await m.say(`${FRAG[a].at('SPY')[0].toUpperCase()}${FRAG[a].at('SPY').slice(1)}. ${FRAG[b].bare[0].toUpperCase()}${FRAG[b].bare.slice(1)}.`)
      expect(transcript()).not.toMatch(/Apply as I read it/)
      expect(stored(m.board, NVDA), transcript()).toBe(nvda0)
    }, 60000)
    // (g) a set: "both charts" with one clicked → both
    it.each(OPNAMES)('(g) NVDA clicked, "%s" on both charts → both, no ask / card', async (k) => {
      const m = mount(['SPY', 'NVDA'], NVDA)
      p.st.envelopes.push(plan([[k, 'SPY'], [k, 'NVDA']]))
      await m.say(FRAG[k].at('both charts'))
      expect(effect[k](m.board, SPY) && effect[k](m.board, NVDA), transcript()).toBe(true)
      noFriction()
    }, 60000)
    // (h) the selection changed between turns: each turn's bare request is the chart clicked THEN
    it.each(PAIRS)('(h) SPY clicked "%s", then NVDA clicked "%s" → each on its own click, no ask / card', async (a, b) => {
      const m = mount(['SPY', 'NVDA'], SPY)
      p.st.envelopes.push(plan([[a, 'SPY']]))
      await m.say(FRAG[a].bare)
      expect(effect[a](m.board, SPY), transcript()).toBe(true)
      const spy1 = stored(m.board, SPY)
      p.select(NVDA)
      p.st.envelopes.push(plan([[b, 'NVDA']]))
      await m.say(FRAG[b].bare)
      expect(effect[b](m.board, NVDA), transcript()).toBe(true)
      expect(stored(m.board, SPY)).toBe(spy1)
      noFriction()
    }, 60000)

    // ── the WRONG-CHART guards: a model plan that writes a chart the words do not point at is never silent under `on` ──
    // (shadow keeps master's behaviour — the guard is `on`'s: under shadow the outcome is only logged, GUARD-SHADOW)
    const guard = (board, id, before) => {
      if (mode === 'on') return heldBack(board, id, before)
      console.log(`GUARD-SHADOW ${v2 ? 'v2' : 'v1'}: ${stored(board, id) === before ? 'held' : 'WRITTEN'}`)
    }
    // (f) the words name SPY, the model wrote the click
    it.each(OPNAMES)('(f-guard) NVDA clicked, "%s" naming SPY, the model writes NVDA → NVDA unchanged, asked / card (asserted under on)', async (k) => {
      const m = mount(['SPY', 'NVDA'], NVDA)
      const nvda0 = stored(m.board, NVDA)
      p.st.envelopes.push(plan([[k, 'NVDA']]))
      await m.say(FRAG[k].at('SPY'))
      guard(m.board, NVDA, nvda0)
    }, 60000)
    // (f') the elided clause continues SPY; the model wrote its op on the click
    it.each(PAIRS)('(f\'-guard) NVDA clicked, "%s SPY and %s", the model writes the 2nd op on NVDA → NVDA unchanged, asked / card (asserted under on)', async (a, b) => {
      const m = mount(['SPY', 'NVDA'], NVDA)
      const nvda0 = stored(m.board, NVDA)
      p.st.envelopes.push(plan([[a, 'SPY'], [b, 'NVDA']]))
      await m.say(`${FRAG[a].at('SPY')} and ${FRAG[b].bare}`)
      guard(m.board, NVDA, nvda0)
    }, 60000)
  })
})
