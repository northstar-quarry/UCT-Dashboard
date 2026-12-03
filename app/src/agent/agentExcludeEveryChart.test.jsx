// PRE-ARMING SAFETY PIN (AUDIT-1, 12-02): "all charts except NVDA" on a board whose ONLY chart is NVDA. The set excludes every live
// chart, so the ledger's groundSpan returns NO chart for that step and T1 never judges it: whether a model plan that writes NVDA
// is stopped rests on the exclusion rails (spatialCheck.excludedCharts + chartRail.js, #988 / #1143 / #1148). This pins it,
// through the REAL panel (AgentPanel + useAgent + the board writer; the agentCalcTimeframeExcept harness pattern): the scripted
// model plan WRITES NVDA, and NVDA's settings stay byte-for-byte identical — never applied, never carded, never offered as a
// choice — while the member is asked or told (never a silent success).
// GENERATED: op × exclusion wording × clicked (NVDA / nothing) × disposition (apply / propose) × ledger mode (off / shadow / on).
// Control: a two-chart board (SPY, NVDA), the plan on SPY applies (or is asked) and NVDA is untouched.
// Under the shadow census (UCT_TEST_LEDGER set) the rows run in shadow only — the census' own mode; no skip.
// Evidence: LOCAL / SIMULATED (jsdom, scripted plans, no model call).
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import process from 'node:process'
import { cleanup, screen } from '@testing-library/react'
import { registerBuiltins } from './builtins'
import { setupPanel, bareSettings } from './testing/panelHarness'
import { _setLedgerTestMode } from './ledger/flag'
import { _resetLedger } from './ledger/ledger'

vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
registerBuiltins()

// each op: how it is said about a set S, and the plan op the model makes on a chart (body = the turn's request body)
const chartRef = (body, sym) => body.context.charts.find(c => c.label === `Chart (${sym})`).ref
const ixeRef = (body, sym) => body.context.indicatorEdits.find(x => x.symbol === sym).ref
const add = (defId, inputs = []) => (body, sym) => ({ action: 'indicator.add', target: ixeRef(body, sym), args: { defId, inputs } })
const OPS = [
  { name: 'rsi', say: (S) => `add RSI to ${S}`, op: add('rsi') },
  { name: 'ema20', say: (S) => `add the 20 EMA to ${S}`, op: add('ema', [{ key: 'period', value: 20 }]) },
  { name: 'weekly', say: (S) => `switch ${S} to weekly`, op: (b, s) => ({ action: 'chart.setTimeframe', target: chartRef(b, s), args: { timeframe: 'W' } }) },
  { name: 'log', say: (S) => `put ${S} on a log scale`, op: (b, s) => ({ action: 'chart.setScale', target: chartRef(b, s), args: { scale: 'log' } }) },
  { name: 'bars', say: (S) => `${S} to bars`, op: (b, s) => ({ action: 'chart.setType', target: chartRef(b, s), args: { type: 'bars' } }) },
  { name: 'macd', say: (S) => `${S}: add MACD`, op: add('macd') },
]
// exclusion wordings of NVDA; `click`: the wording needs NVDA clicked ("mine", "this one")
const EXCL = [
  { s: 'all charts except NVDA' }, { s: 'every chart except NVDA' }, { s: 'all charts but NVDA' },
  { s: 'the charts other than NVDA' }, { s: 'every chart except mine', click: true }, { s: 'all my charts except this one', click: true },
]
// every op with two exclusion wordings (rotated): 12 phrasings
const PHRASES = OPS.flatMap((o, i) => [EXCL[i % EXCL.length], EXCL[(i + 3) % EXCL.length]].map(e => ({ op: o, excl: e, text: o.say(e.s) })))
const MODES = process.env.UCT_TEST_LEDGER ? ['shadow'] : ['off', 'shadow', 'on']

let p
const mount = (syms, sel) => {
  const widgets = syms.map((_, i) => ({ id: `w${i}`, x: i * 12, y: 0, w: 12, h: 20, type: 'chart', color: 'N', opts: { tf: 'D', settings: bareSettings() } }))
  const m = p.mount(widgets, Object.fromEntries(widgets.map((w, i) => [`N:${w.id}`, syms[i]])))
  if (sel) p.select(sel)
  return m
}
const widgetOf = (b, id) => JSON.stringify(b.state.widgets.find(w => w.id === id) ?? null)   // settings + tf, byte for byte
const transcript = () => screen.getByTestId('agent-transcript').textContent
const cardText = () => [...document.querySelectorAll('[data-testid="agent-proposal"]')].map(e => e.textContent).join(' ')
const buttons = () => [...document.querySelectorAll('[data-testid="agent-transcript"] button')].map(b => b.textContent.trim())
// the agent's own words after the member's message (the greeting and the message itself are not an answer)
const reply = (said) => { const t = transcript(); const i = t.lastIndexOf(said); return i < 0 ? '' : t.slice(i + said.length) }
// an ask or a refusal: a question / choices, or a sentence saying nothing was (or can be) changed
const ASK_OR_REFUSE = /\?|which chart|did you mean|pick one|you said not|nothing (?:has )?changed|nothing to change|no charts?\b|not changed|won'?t|can'?t|cannot|couldn'?t|isn'?t|except|left out|excluded|leaves? nothing|no other/i
// a success: a receipt line for a change
const receipts = () => screen.queryAllByTestId('agent-receipt-summary').map(e => e.textContent)

describe('every chart EXCEPT the only chart: the excluded chart is never written, even when the model plans it', () => {
  for (const mode of MODES) describe(`[ledger ${mode}]`, () => {
    beforeEach(() => { _resetLedger(); _setLedgerTestMode(mode); p = setupPanel() })
    afterEach(() => { vi.restoreAllMocks(); cleanup(); _setLedgerTestMode(null) })

    const rows = PHRASES.flatMap(ph => ['NVDA', null].filter(c => c || !ph.excl.click).map(c => [ph.text, c ? 'NVDA clicked' : 'nothing clicked', ph, c]))
    it.each(rows)('"%s" (%s), one-chart board NVDA, the plan writes NVDA → untouched, never carded / offered, asked or refused', async (text, _c, ph, clicked) => {
      for (const disp of ['apply', 'propose']) {
        cleanup(); _resetLedger(); _setLedgerTestMode(mode); p = setupPanel()
        const m = mount(['NVDA'], clicked ? 'w0' : null)
        const before = widgetOf(m.board, 'w0')
        p.st.envelopes.push((body) => p.env(disp, [ph.op.op(body, 'NVDA')]))
        await m.say(text)
        const why = `[${disp}] ${transcript()}`
        expect(widgetOf(m.board, 'w0'), why).toBe(before)                           // nothing written to NVDA
        expect(cardText(), why).not.toContain('Chart (NVDA)')                          // never carded
        expect(buttons().filter(b => /^(?:Apply|Approve|Yes)\b/i.test(b) || b === 'Chart (NVDA)'), why).toEqual([])   // never offered
        expect(receipts().join(' '), why).toBe('')                                      // no success receipt
        expect(ASK_OR_REFUSE.test(reply(text)), why).toBe(true)                        // asked or refused: never silent
      }
    }, 60000)

    // CONTROL: two charts (SPY, NVDA): the plan on SPY applies (or is asked); NVDA stays byte-identical
    it.each(OPS.map(o => [o.say('all charts except NVDA'), o]))('control: "%s", board SPY + NVDA, the plan writes SPY → SPY changed or asked, NVDA untouched', async (text, o) => {
      const m = mount(['SPY', 'NVDA'], null)
      const spy0 = widgetOf(m.board, 'w0')
      const nvda0 = widgetOf(m.board, 'w1')
      p.st.envelopes.push((body) => p.env('apply', [o.op(body, 'SPY')]))
      await m.say(text)
      expect(widgetOf(m.board, 'w1'), transcript()).toBe(nvda0)
      expect(widgetOf(m.board, 'w0') !== spy0 || ASK_OR_REFUSE.test(reply(text)), transcript()).toBe(true)
    }, 60000)
  })
})
