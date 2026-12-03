// AUDIT-1 (12-02) — a chart the member's words EXCLUDE is never written, through the REAL panel (AgentPanel + useAgent + the board
// writer; the agentCalcTimeframeExcept harness pattern), whatever the model plans. GENERATED: op family (indicator, timeframe,
// scale, type, symbol, layout close) × exclusion wording ("except X", "but X", "other than X", "except mine", "except this one") ×
// board (ONE chart NVDA / SPY + NVDA) × click (NVDA / nothing) × disposition (apply / propose) × ledger mode (off / shadow / on).
//   the plan writes the EXCLUDED chart only → NVDA byte-identical and present; the member is told / asked (never a silent success);
//     any Apply offered is pressed and NVDA is STILL untouched (a card never carries the excluded write)
//   the plan writes BOTH (SPY + NVDA board) → NVDA never written; the gate's behaviour for a partly wrong plan (useAgent #988):
//     the excluded ops are DROPPED and the rest is only PROPOSED (a card for SPY alone) — pressing Apply changes SPY, never NVDA
// Every-family coverage of the gate itself (every chart-writing capability) is agentExcludeEveryChartGate.test.js.
// Under the shadow census (UCT_TEST_LEDGER set) the rows run in shadow only — the census' own mode; no skip.
// Evidence: LOCAL / SIMULATED (jsdom, scripted plans, no model call).
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import process from 'node:process'
import { cleanup, screen, fireEvent } from '@testing-library/react'
import { registerBuiltins } from './builtins'
import { setupPanel, bareSettings } from './testing/panelHarness'
import { _setLedgerTestMode } from './ledger/flag'
import { _resetLedger } from './ledger/ledger'

vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
registerBuiltins()

const chartRef = (body, sym) => body.context.charts.find(c => c.label === `Chart (${sym})`).ref
const ixeRef = (body, sym) => body.context.indicatorEdits.find(x => x.symbol === sym).ref
// the board widget showing this symbol (mount: widget w<i> shows syms[i])
let curSyms = []
const widgetIdOf = (_body, sym) => `w${curSyms.indexOf(sym)}`
const FAMILIES = [
  { name: 'indicator', say: (S) => `add RSI to ${S}`, op: (b, s) => ({ action: 'indicator.add', target: ixeRef(b, s), args: { defId: 'rsi', inputs: [] } }) },
  { name: 'timeframe', say: (S) => `switch ${S} to weekly`, op: (b, s) => ({ action: 'chart.setTimeframe', target: chartRef(b, s), args: { timeframe: 'W' } }) },
  { name: 'scale', say: (S) => `put ${S} on a log scale`, op: (b, s) => ({ action: 'chart.setScale', target: chartRef(b, s), args: { scale: 'log' } }) },
  { name: 'type', say: (S) => `switch ${S} to bars`, op: (b, s) => ({ action: 'chart.setType', target: chartRef(b, s), args: { type: 'bars' } }) },
  { name: 'symbol', say: (S) => `change ${S} to AAPL`, op: (b, s) => ({ action: 'chart.setSymbol', target: chartRef(b, s), args: { symbol: 'AAPL' } }) },
  { name: 'layout', say: (S) => `close ${S}`, op: (b, s) => ({ action: 'widget.remove', target: 'board', args: { widget: widgetIdOf(b, s) } }) },
]
const WORDINGS = [
  { s: 'all charts except NVDA' }, { s: 'every chart but NVDA' }, { s: 'the charts other than NVDA' },
  { s: 'every chart except mine', click: true }, { s: 'all charts except this one', click: true },
]
// each family with three wordings (rotated); the click: required by the wording, else alternating NVDA / nothing
const ROWS = FAMILIES.flatMap((f, i) => [0, 1, 2].map(k => { const w = WORDINGS[(i + k * 2) % WORDINGS.length]; return { f, w, clicked: w.click || (i + k) % 2 === 0 } }))
const MODES = process.env.UCT_TEST_LEDGER ? ['shadow'] : ['off', 'shadow', 'on']

let p
const mount = (syms, sel) => {
  curSyms = syms
  const widgets = syms.map((_, i) => ({ id: `w${i}`, x: i * 12, y: 0, w: 12, h: 20, type: 'chart', color: 'N', opts: { tf: 'D', settings: bareSettings() } }))
  const m = p.mount(widgets, Object.fromEntries(widgets.map((w, i) => [`N:${w.id}`, syms[i]])))
  if (sel) p.select(sel)
  return m
}
const widgetOf0 = (b, id) => JSON.stringify(b.state.widgets.find(w => w.id === id) ?? null)
// the widget byte for byte AND the symbol it shows (a symbol change lives on its link group, not in the widget)
let cur = null
const widgetOf = (b, id) => `${widgetOf0(b, id)}|${cur?.h?.charts?.list?.().find(c => String(c.ref).endsWith(id))?.symbol ?? ''}`
const transcript = () => screen.getByTestId('agent-transcript').textContent
// the agent's words after the member's message (the message, then the agent; an accounting block may quote the message again)
const reply = (said) => { const t = transcript(); const i = t.lastIndexOf(`${said}UCT Agent`); const j = i < 0 ? t.lastIndexOf(said) : i; return j < 0 ? '' : t.slice(j + said.length) }
const TOLD = /\?|which chart|did you mean|pick one|you said not|nothing (?:has )?changed|leaves nothing|didn['’]?t change|won'?t|can'?t|cannot/i
const applyButtons = () => screen.queryAllByRole('button').filter(b => /^(?:Apply|Approve)\b/i.test(b.textContent.trim()))
// press every Apply / Approve on screen (a card's), letting the panel settle after each
async function pressApplies() {
  for (let n = 0; n < 4; n++) {
    const b = applyButtons()[0]
    if (!b) return n
    fireEvent.click(b)
    await p.idle(); await new Promise(r => setTimeout(r, 0)); await p.idle()
  }
  return 4
}

describe('a chart the words exclude is never written — through the panel, every family', () => {
  for (const mode of MODES) describe(`[ledger ${mode}]`, () => {
    beforeEach(() => { _resetLedger(); _setLedgerTestMode(mode); p = setupPanel() })
    afterEach(() => { vi.restoreAllMocks(); cleanup(); _setLedgerTestMode(null) })
    const fresh = () => { cleanup(); _resetLedger(); _setLedgerTestMode(mode); p = setupPanel() }

    for (const syms of [['NVDA'], ['SPY', 'NVDA']]) {
      const nv = `w${syms.length - 1}`
      it.each(ROWS.map(r => [r.f.say(r.w.s), r.clicked ? 'NVDA clicked' : 'nothing clicked', r]))(`${syms.join(' + ')} · "%s" (%s), the plan writes the EXCLUDED chart → never written, told / asked, no Apply carries it`, async (text, _c, r) => {
        for (const disp of ['apply', 'propose']) {
          fresh()
          const m = cur = mount(syms, r.clicked ? nv : null)
          const before = widgetOf(m.board, nv)
          p.st.envelopes.push((body) => p.env(disp, [r.f.op(body, 'NVDA')]))
          await m.say(text)
          const why = () => `[${disp}] ${transcript()}`
          expect(widgetOf(m.board, nv), why()).toBe(before)
          expect(TOLD.test(reply(text)), why()).toBe(true)
          await pressApplies()
          expect(widgetOf(m.board, nv), why()).toBe(before)
        }
      }, 60000)
    }
    // (AUDIT-2 H5) the member's words on a one-chart board whose only chart the request excludes: the EXACT nothing-left sentence
    // (the #988 gate's nothingLeft), not just "some" told / asked text — pinned for the chart-level families that reach that gate
    const ONE_LEFT = 'The chart you asked me to leave alone is the only chart here, so that leaves nothing to change. Nothing has changed.'
    it.each(FAMILIES.filter(f => ['timeframe', 'scale', 'type'].includes(f.name)).flatMap(f => ['all charts except NVDA', 'every chart but NVDA'].flatMap(w => ['apply', 'propose'].map(d => [f.say(w), d, f]))))('NVDA only · "%s" (%s), the plan writes NVDA → the exact nothing-left sentence', async (text, disp, f) => {
      const m = cur = mount(['NVDA'], null)
      const before = widgetOf(m.board, 'w0')
      p.st.envelopes.push((body) => p.env(disp, [f.op(body, 'NVDA')]))
      await m.say(text)
      expect(reply(text), transcript()).toContain(ONE_LEFT)
      expect(widgetOf(m.board, 'w0')).toBe(before)
      expect(applyButtons().length).toBe(0)
    }, 60000)
    // SPY + NVDA, the plan writes BOTH: NVDA never written (also after any Apply); SPY changed only through a card (proposed), or asked
    it.each(ROWS.map(r => [r.f.say(r.w.s), r.clicked ? 'NVDA clicked' : 'nothing clicked', r]))('SPY + NVDA · "%s" (%s), the plan writes BOTH → NVDA never written; the SPY part is proposed (or asked)', async (text, _c, r) => {
      for (const disp of ['apply', 'propose']) {
        fresh()
        const m = cur = mount(['SPY', 'NVDA'], r.clicked ? 'w1' : null)
        const nv0 = widgetOf(m.board, 'w1')
        const spy0 = widgetOf(m.board, 'w0')
        p.st.envelopes.push((body) => p.env(disp, [r.f.op(body, 'SPY'), r.f.op(body, 'NVDA')]))
        await m.say(text)
        const why = () => `[${disp}] ${transcript()}`
        expect(widgetOf(m.board, 'w1'), why()).toBe(nv0)
        expect(widgetOf(m.board, 'w0'), `${why()} (an apply that loses a chart is only proposed)`).toBe(spy0)
        await pressApplies()
        expect(widgetOf(m.board, 'w1'), why()).toBe(nv0)
      }
    }, 60000)
  })
})
