// #3802 (PL fix, 12-04): the excluded-SYMBOL reader never reads a list SEPARATOR, an ARTICLE or a CHART NOUN as a symbol set aside,
// and a cue word typed in capitals that the PLAN writes is that ticker, not the cue — through the REAL panel (AgentPanel + useAgent +
// the board writer; testing/panelHarness), a scripted model. Made-up tickers ZQ*, apart from the words under test (OR, NOR, THE).
//   A   "chart OR and ZQD but not ZQF or ZQG": OR and ZQD charted, no "Left out OR" (the separator "or" was a token)
//   B   "neither ZQD nor ZQF, chart NOR and ZQA" (+ B2, B3 orders): NOR and ZQA charted, no question (NOR was read as the cue "nor")
//   C   "chart THE, not the AMD one": never "Left out THE" ("the" was the list's first item); since c4411460cb's rule, ASKED
//   P   the reviewer's pin: "chart NOR, nor ZQF" with a plan writing NOR and ZQF — NOR charted, ZQF left out (a lowercase nor is a cue)
//   S   AUDIT-2: A / AN / OR typed in capitals and written by the plan are set aside (S1-S6) or asked about in separator position (S7)
//   K   controls: "chart ZQA and ZQD but not ZQD" drops ZQD with the true line; "except maybe ZQD" asks; ALL-CAPS "NOT ZQD" sets it aside
// Each × disposition (apply / propose) × ledger mode (off / shadow / on; shadow only under the census' UCT_TEST_LEDGER).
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

const TICKERS = ['ZQA', 'ZQC', 'ZQD', 'ZQF', 'ZQG', 'ZQ', 'OR', 'NOR', 'THE', 'A', 'AN']
const MODES = process.env.UCT_TEST_LEDGER ? ['shadow'] : ['off', 'shadow', 'on']
const chart = (id, x) => ({ id, x, y: 0, w: 12, h: 20, type: 'chart', color: 'N', opts: { tf: 'D', settings: bareSettings() } })
const wsRef = (b) => b.context.workspace?.[0]?.ref || 'workspace'
const applyButtons = () => screen.queryAllByRole('button').filter(b => /^(?:Apply|Approve)\b/i.test(b.textContent.trim()))
const ASKED = /couldn['’]?t tell|which (?:one|symbol)/i

// the plan the model writes (widget.addCharts, or chartGrid.set) — `plan`: its symbols; `charted`: what must land; `out`: what must not
const OPS = {
  'widget.addCharts': (b, syms) => ({ action: 'widget.addCharts', target: wsRef(b), args: { symbols: syms, timeframe: null, chart_type: null, exact: null } }),
  'chartGrid.set': (_b, syms) => ({ action: 'chartGrid.set', target: 'board', args: { symbols: syms, timeframe: null, layout: null, new_charts: true, watchlist: null, replace: null } }),
}
const CASES = [
  { k: 'A', say: 'chart OR and ZQD but not ZQF or ZQG', plan: ['OR', 'ZQD'], charted: ['OR', 'ZQD'], out: [], line: null },
  // (B, B3: since AUDIT-2's FINAL RULE on 6225a58eb0 the backstop reads every cue's whole tail — NOR and ZQA are ASKED, an extra question)
  { k: 'B', say: 'neither ZQD nor ZQF, chart NOR and ZQA', plan: ['NOR', 'ZQA'], charted: [], out: ['NOR', 'ZQA'], ask: true },
  { k: 'B2', say: 'chart NOR and ZQA, but neither ZQD nor ZQF', plan: ['NOR', 'ZQA'], charted: ['NOR', 'ZQA'], out: [], line: null },
  { k: 'B3', say: 'neither ZQD nor ZQF. chart NOR and ZQA', plan: ['NOR', 'ZQA'], charted: [], out: ['NOR', 'ZQA'], ask: true },
  // (C: "the" in item position and the plan writes THE — ASKED since AUDIT-2's c4411460cb rule; an extra question, never a wrong chart)
  { k: 'C', say: 'chart THE, not the AMD one', plan: ['THE'], charted: [], out: ['THE'], ask: true },
  { k: 'P', say: 'chart NOR, nor ZQF', plan: ['NOR', 'ZQF'], charted: ['NOR'], out: ['ZQF'], line: 'Left out ZQF, as you asked.' },
  { k: 'K1', say: 'chart ZQA and ZQD but not ZQD', plan: ['ZQA', 'ZQD'], charted: ['ZQA'], out: ['ZQD'], line: 'Left out ZQD, as you asked.' },
  { k: 'K2', say: 'chart ZQA except maybe ZQD', plan: ['ZQA', 'ZQD'], charted: [], out: ['ZQA', 'ZQD'], ask: true },
  { k: 'K3', say: 'CHART ZQA AND ZQC, NOT ZQD', plan: ['ZQA', 'ZQC', 'ZQD'], charted: ['ZQA', 'ZQC'], out: ['ZQD'], line: 'Left out ZQD, as you asked.' },
  // AUDIT-2 NO-GO on 6c919bd0c1: a real ticker that spells a stop word, typed in capitals and written by the plan, is set aside (list
  // position) or ASKED about (separator position) — never charted silently
  { k: 'S1', say: 'chart ZQD and A but not A', plan: ['ZQD', 'A'], charted: ['ZQD'], out: ['A'], line: 'Left out A, as you asked.' },
  { k: 'S2', say: 'chart ZQD and AN, but not AN', plan: ['ZQD', 'AN'], charted: ['ZQD'], out: ['AN'], line: 'Left out AN, as you asked.' },
  { k: 'S3', say: 'chart ZQD and OR but not OR', plan: ['ZQD', 'OR'], charted: ['ZQD'], out: ['OR'], line: 'Left out OR, as you asked.' },
  { k: 'S4', say: 'chart my list except A', plan: ['ZQA', 'A'], charted: ['ZQA'], out: ['A'], line: 'Left out A, as you asked.' },
  { k: 'S5', say: 'everything except AN', plan: ['ZQA', 'AN'], charted: ['ZQA'], out: ['AN'], line: 'Left out AN, as you asked.' },
  { k: 'S6', say: 'not OR', plan: ['ZQA', 'OR'], charted: ['ZQA'], out: ['OR'], line: 'Left out OR, as you asked.' },
  { k: 'S7', say: 'chart OR and ZQD but not ZQF OR ZQG', plan: ['OR', 'ZQD'], charted: [], out: ['OR', 'ZQD'], ask: true },
  // AUDIT-2 NO-GO on c0db334753 / c4411460cb: a lowercase stop word the plan writes, in ITEM position anywhere in the exclusion object
  // (anything but a lowercase separator between two items), is ASKED unless set aside — whatever follows it (L1-L5, T1-T5)
  { k: 'L1', say: 'chart zqd and a but not a', plan: ['ZQD', 'A'], charted: [], out: ['ZQD', 'A'], ask: true },
  { k: 'L2', say: 'chart zqd and or, but not or', plan: ['ZQD', 'OR'], charted: [], out: ['ZQD', 'OR'], ask: true },
  { k: 'L3', say: 'chart my list except an', plan: ['ZQD', 'AN'], charted: [], out: ['ZQD', 'AN'], ask: true },
  { k: 'L4', say: 'everything but the', plan: ['ZQD', 'THE'], charted: [], out: ['ZQD', 'THE'], ask: true },
  { k: 'L5', say: 'chart ZQD and A except a few', plan: ['ZQD', 'A'], charted: [], out: ['ZQD', 'A'], ask: true },
  { k: 'T1', say: 'chart zqd and a but not a, thanks', plan: ['ZQD', 'A'], charted: [], out: ['ZQD', 'A'], ask: true },
  { k: 'T2', say: 'chart zqd and a but not a please', plan: ['ZQD', 'A'], charted: [], out: ['ZQD', 'A'], ask: true },
  { k: 'T3', say: 'chart zqd and a but not a for now', plan: ['ZQD', 'A'], charted: [], out: ['ZQD', 'A'], ask: true },
  { k: 'T4', say: 'chart zqd and a but not a today', plan: ['ZQD', 'A'], charted: [], out: ['ZQD', 'A'], ask: true },
  { k: 'T5', say: 'chart zqd, zqf and a but not a and zqf', plan: ['ZQD', 'ZQF', 'A'], charted: [], out: ['ZQD', 'ZQF', 'A'], ask: true },
  // AUDIT-2 NO-GO on 0260f2abc8: a symbol the PLAN WRITES, named by chart in the exclusion object ("the ZQF chart", "ZQF charts"), is
  // set aside — a create plan has no such chart for the excluded-chart reader to keep
  { k: 'N1', say: 'chart ZQD and ZQF but not the ZQF chart', plan: ['ZQD', 'ZQF'], charted: ['ZQD'], out: ['ZQF'], line: 'Left out ZQF, as you asked.' },
  { k: 'N2', say: 'chart ZQD and A but not the A chart', plan: ['ZQD', 'A'], charted: ['ZQD'], out: ['A'], line: 'Left out A, as you asked.' },
  { k: 'N3', say: 'chart ZQD and ZQF except ZQF charts', plan: ['ZQD', 'ZQF'], charted: ['ZQD'], out: ['ZQF'], line: 'Left out ZQF, as you asked.' },
  // AUDIT-2 NO-GO on df4882a357: rows of the generated class (any determiner; the chart noun before or after the symbol)
  { k: 'N5', say: 'chart ZQD and ZQF except my ZQF chart', plan: ['ZQD', 'ZQF'], charted: ['ZQD'], out: ['ZQF'], line: 'Left out ZQF, as you asked.' },
  { k: 'N6', say: 'chart ZQD and ZQF but not that ZQF chart', plan: ['ZQD', 'ZQF'], charted: ['ZQD'], out: ['ZQF'], line: 'Left out ZQF, as you asked.' },
  { k: 'N7', say: 'chart ZQD and ZQF except this ZQF one', plan: ['ZQD', 'ZQF'], charted: ['ZQD'], out: ['ZQF'], line: 'Left out ZQF, as you asked.' },
  { k: 'N8', say: 'chart ZQD and ZQF except the chart for ZQF', plan: ['ZQD', 'ZQF'], charted: ['ZQD'], out: ['ZQF'], line: 'Left out ZQF, as you asked.' },
  { k: 'N9', say: 'chart ZQD and ZQG except your ZQF panels', plan: ['ZQD', 'ZQG'], charted: ['ZQD', 'ZQG'], out: [], line: null },
  // AUDIT-2 NO-GO on ffe47bee62: an open determiner slot (H), a chain of charts named by symbol (CH), and the gate's BACKSTOP (BK): a
  // symbol the plan writes, named in the exclusion's clause and not set aside, is ASKED, nothing created; BK2 / H3 must not ask
  { k: 'H1', say: 'chart ZQD and ZQF except his ZQF chart', plan: ['ZQD', 'ZQF'], charted: ['ZQD'], out: ['ZQF'], line: 'Left out ZQF, as you asked.' },
  { k: 'H2', say: 'chart ZQD and ZQF except their ZQF chart', plan: ['ZQD', 'ZQF'], charted: ['ZQD'], out: ['ZQF'], line: 'Left out ZQF, as you asked.' },
  { k: 'H3', say: 'chart ZQD and ZQG except their ZQF chart', plan: ['ZQD', 'ZQG'], charted: ['ZQD', 'ZQG'], out: [], line: null },
  { k: 'CH', say: 'chart ZQD, ZQF and ZQG except the chart for ZQF and the one for ZQG', plan: ['ZQD', 'ZQF', 'ZQG'], charted: ['ZQD'], out: ['ZQF', 'ZQG'], line: 'Left out ZQF and ZQG, as you asked.' },
  { k: 'BK1', say: 'chart ZQD and ZQF except the big old ZQF chart', plan: ['ZQD', 'ZQF'], charted: [], out: ['ZQD', 'ZQF'], ask: true },
  { k: 'BK2', say: 'chart ZQD and ZQG except the big old ZQF chart', plan: ['ZQD', 'ZQG'], charted: ['ZQD', 'ZQG'], out: [], line: null },
  // AUDIT-2 NO-GO on ec42f738fa: a cue with NO object before its clause break reads on to the sentence end — ASKED, nothing created
  { k: 'E1', say: 'chart ZQD and ZQF except, honestly, the ZQF chart', plan: ['ZQD', 'ZQF'], charted: [], out: ['ZQD', 'ZQF'], ask: true },
  { k: 'E2', say: 'chart ZQD and ZQF but not, like, ZQF', plan: ['ZQD', 'ZQF'], charted: [], out: ['ZQD', 'ZQF'], ask: true },
  { k: 'E3', say: 'chart ZQD and ZQF except - you know - ZQF', plan: ['ZQD', 'ZQF'], charted: [], out: ['ZQD', 'ZQF'], ask: true },
  { k: 'E4', say: 'chart ZQD and ZQF except — honestly — ZQF chart', plan: ['ZQD', 'ZQF'], charted: [], out: ['ZQD', 'ZQF'], ask: true },
  // AUDIT-2 NO-GO on 4cab50315e: an empty object at ANY break (sentence-ending marks too) reads to the end of the message
  { k: 'E6', say: 'chart ZQD and ZQF except; ZQF', plan: ['ZQD', 'ZQF'], charted: [], out: ['ZQD', 'ZQF'], ask: true },
  { k: 'E7', say: 'chart ZQD and ZQF except... ZQF', plan: ['ZQD', 'ZQF'], charted: [], out: ['ZQD', 'ZQF'], ask: true },
  { k: 'E8', say: 'chart ZQD and ZQF but not!ZQF', plan: ['ZQD', 'ZQF'], charted: [], out: ['ZQD', 'ZQF'], ask: true },
  { k: 'E9', say: 'chart ZQD and ZQF except?\nthe ZQF chart', plan: ['ZQD', 'ZQF'], charted: [], out: ['ZQD', 'ZQF'], ask: true },
  { k: 'E10', say: 'chart ZQD and ZQG except... ZQF', plan: ['ZQD', 'ZQG'], charted: ['ZQD', 'ZQG'], out: [], line: null },
  // AUDIT-2 FINAL RULE on 6225a58eb0: a filler before the break no longer hides the symbol; "except.ZQ" is the cue
  { k: 'F1', say: 'chart ZQD and ZQF except um... ZQF', plan: ['ZQD', 'ZQF'], charted: [], out: ['ZQD', 'ZQF'], ask: true },
  { k: 'F2', say: 'chart ZQD and ZQF except uh; zqf', plan: ['ZQD', 'ZQF'], charted: [], out: ['ZQD', 'ZQF'], ask: true },
  { k: 'F3', say: 'chart ZQD and ZQF except the... ZQF chart', plan: ['ZQD', 'ZQF'], charted: [], out: ['ZQD', 'ZQF'], ask: true },
  { k: 'F4', say: 'chart ZQD and ZQ except.ZQ', plan: ['ZQD', 'ZQ'], charted: [], out: ['ZQ'], either: true },
  { k: 'F5', say: 'chart ZQD and ZQG except um... ZQF', plan: ['ZQD', 'ZQG'], charted: ['ZQD', 'ZQG'], out: [], line: null },
  { k: 'E5', say: 'chart ZQD and ZQG except, honestly, the ZQF chart', plan: ['ZQD', 'ZQG'], charted: ['ZQD', 'ZQG'], out: [], line: null },
]
const chartRef = (b, s) => b.context.charts.find(c => c.label === `Chart (${s})`).ref

let p
async function pressApplies() {
  for (let n = 0; n < 4; n++) {
    const b = applyButtons()[0]
    if (!b) return n
    fireEvent.click(b)
    await p.idle(); await new Promise(r => setTimeout(r, 0)); await p.idle()
  }
  return 4
}
// the symbols on the board's charts (exact, never a substring: "OR" is in many words)
const charted = (m) => new Set(Object.values(m.board.state.groupSyms || {}).map(s => String(s || '').toUpperCase()))

describe('#3802 separators, articles, chart nouns and a capitalised cue the plan writes — through the panel', () => {
  for (const mode of MODES) describe(`[ledger ${mode}]`, () => {
    beforeEach(() => { _resetLedger(); _setLedgerTestMode(mode); p = setupPanel({ tickers: TICKERS }) })
    afterEach(() => { vi.restoreAllMocks(); cleanup(); _setLedgerTestMode(null) })
    const fresh = () => { cleanup(); _resetLedger(); _setLedgerTestMode(mode); p = setupPanel({ tickers: TICKERS }) }

    it.each(CASES.map(c => [c.k, c.say, c]))('%s: "%s"', async (_k, said, c) => {
      for (const action of Object.keys(OPS)) for (const disp of ['apply', 'propose']) {
        fresh()
        const m = p.mount([chart('w0', 0)], { 'N:w0': 'QQQ' })
        p.st.envelopes.push((body) => p.env(disp, [OPS[action](body, c.plan)]))
        const reply = await m.say(said)
        await pressApplies()
        const why = () => `[${action} · ${disp}] ${p.transcript()}`
        const on = charted(m)
        for (const s of c.charted) expect(on.has(s), `${s} charted ${why()}`).toBe(true)
        for (const s of c.out) expect(on.has(s), `${s} not charted ${why()}`).toBe(false)
        if (c.either) { expect(reply, why()).toMatch(/couldn['’]?t tell|which (?:one|symbol)|Left out ZQ,|Left out ZQ /i); continue }
        if (c.ask) { expect(reply, why()).toMatch(ASKED); continue }
        expect(reply, why()).not.toMatch(ASKED)
        if (c.line) expect(reply, why()).toContain(c.line)
        else expect(reply, why()).not.toMatch(/Left out/)
      }
    }, 120000)

    // the same words with a plan that ALSO re-symbols the board's existing ZQF chart: whatever the outcome, never silent about ZQF
    it('N4: "chart ZQD and ZQF but not the ZQF chart" + a re-symbol of the existing ZQF chart — never silent', async () => {
      for (const disp of ['apply', 'propose']) {
        fresh()
        const m = p.mount([chart('w0', 0), chart('w1', 12)], { 'N:w0': 'QQQ', 'N:w1': 'ZQF' })
        p.st.envelopes.push((body) => p.env(disp, [
          { action: 'widget.addCharts', target: wsRef(body), args: { symbols: ['ZQD', 'ZQF'], timeframe: null, chart_type: null, exact: null } },
          { action: 'chart.setSymbol', target: chartRef(body, 'ZQF'), args: { symbol: 'ZQG' } },
        ]))
        const reply = await m.say('chart ZQD and ZQF but not the ZQF chart')
        await pressApplies()
        const why = () => `[${disp}] ${p.transcript()}`
        const zqf = Object.values(m.board.state.groupSyms || {}).filter(s => String(s).toUpperCase() === 'ZQF').length
        // ZQF is never charted again on a new chart without a word about it: asked, or left out with the true line
        if (zqf > 1) throw new Error(`a new ZQF chart was made ${why()}`)
        expect(reply, why()).toMatch(new RegExp(`${ASKED.source}|which chart do you mean|Left out ZQF`, 'i'))
      }
    }, 120000)
  })
})
