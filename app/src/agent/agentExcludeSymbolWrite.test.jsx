// A SYMBOL the member's words set aside ("chart ZQC, ZQE and ZQF but not ZQD") is never written, whatever the model plans —
// through the REAL panel (AgentPanel + useAgent + the board writer; testing/panelHarness), a scripted model, made-up tickers ZQ*.
//   R0  the no-study repro: the model APPLIES widget.addCharts with ZQD among the symbols → ZQD is never charted (also after every
//       Apply on screen), and the member is told.
//   G   GENERATED: symbol-writing family (widget.addCharts, chart.setSymbol, watchlist.add, chart.compare, chartGrid.set) × wording
//       ("but not X", "except X", "other than X", "excluding X", lowercase, cashtag, "but not X or Y", "except X and Y", "except X, Y",
//       "neither X nor Y", "not X or Y"; "except maybe X" is ASKED) × disposition (apply / propose) × ledger mode (off / shadow / on): the set-aside symbol is
//       never written — after the turn and after pressing every Apply — and the member is told (left out) or asked.
//   F   forms: BRK.B; the self-target "make it SPY, not ZQD" (ZQD caught, SPY not set aside); the new turn "do it, but not ZQD" typed
//       while a card is pending (the anchored confirm makes it a NEW model turn).
//   A   the APPLY check alone: the reading before the card is skipped once (a mocked miss) → the card carries ZQD → Apply refuses it.
//   V   value-free: the "Left out" line / the ask are member-facing only — no record and no later model request (past the member's
//       own words) names the set-aside symbol.
//   C   controls: a NEW sentence ("…but not ZQC. Also add ZQD") does not set ZQD aside; "chart ZQD" (no negation) and a request with
//       no exclusion words are untouched (applied at once, no line).
// Under the shadow census (UCT_TEST_LEDGER set) the rows run in shadow only — the census' own mode; no skip.
// Evidence: LOCAL / SIMULATED (jsdom, scripted plans, no model call).
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import process from 'node:process'
import { cleanup, screen, fireEvent } from '@testing-library/react'
import { registerBuiltins } from './builtins'
import { setupPanel, bareSettings } from './testing/panelHarness'
import { _setLedgerTestMode } from './ledger/flag'
import { _resetLedger } from './ledger/ledger'
import { excludedSymbolPlan, SET_ASIDE_NOTHING_LEFT } from './symbolExclusion'

// (A) the gate's reading can be made to MISS once (a pass-through otherwise)
const hook = vi.hoisted(() => ({ skipNext: 0, skipped: 0, throwNext: 0 }))
vi.mock('./symbolExclusion', async (importOriginal) => {
  const m = await importOriginal()
  return { ...m, excludedSymbolPlan: (ops, words) => {
    if (hook.throwNext > 0) { hook.throwNext -= 1; throw new Error('the reader failed (fixture)') }
    if (hook.skipNext > 0) { hook.skipNext -= 1; hook.skipped += 1; return { ops: ops || [], dropped: [], unread: [] } }
    return m.excludedSymbolPlan(ops, words)
  } }
})
vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
registerBuiltins()

const ZQ = ['ZQC', 'ZQD', 'ZQE', 'ZQF']
const MODES = process.env.UCT_TEST_LEDGER ? ['shadow'] : ['off', 'shadow', 'on']
const chart = (id, x) => ({ id, x, y: 0, w: 12, h: 20, type: 'chart', color: 'N', opts: { tf: 'D', settings: bareSettings() } })
const wsRef = (b) => b.context.workspace?.[0]?.ref || 'workspace'
const chartRef = (b, s) => b.context.charts.find(c => c.label === `Chart (${s})`).ref
const wlRef = (b) => (b.context.watchlists || [])[0]?.ref
const applyButtons = () => screen.queryAllByRole('button').filter(b => /^(?:Apply|Approve)\b/i.test(b.textContent.trim()))
const TOLD = /Left out ZQD|leave ZQD out|nothing (?:has )?changed|didn['’]?t change|couldn['’]?t tell/i
const LISTS = [{ id: 'm1', name: 'Momentum', symbols: ['SPY'] }]

let p
// press every Apply / Approve on screen, letting the panel settle after each
async function pressApplies() {
  for (let n = 0; n < 4; n++) {
    const b = applyButtons()[0]
    if (!b) return n
    fireEvent.click(b)
    await p.idle(); await new Promise(r => setTimeout(r, 0)); await p.idle()
  }
  return 4
}
// written anywhere the board keeps it: chart symbols, widget settings (comparisons), the watchlist server
const written = (m, sym) => JSON.stringify(m.board.state).toUpperCase().includes(sym)
const mountOne = () => { const m = p.mount([chart('w0', 0)], { 'N:w0': 'QQQ' }, { watchlists: LISTS }); p.select('w0'); return m }
const recordBodies = () => p.st.calls.filter(c => c[1] === '/api/agent/record').map(c => c[2])
const turnBodies = () => p.st.calls.filter(c => c[1] === '/api/agent/turn').map(c => c[2])

// ── the symbol-writing families (each a request naming ZQC/ZQE/ZQF and a plan that ALSO writes the set-aside symbols) ──
const FAMILIES = [
  { name: 'widget.addCharts', say: (w) => `chart ZQC, ZQE and ZQF ${w}`, op: (b, syms) => ({ action: 'widget.addCharts', target: wsRef(b), args: { symbols: syms, timeframe: null, chart_type: null, exact: null } }) },
  { name: 'chart.setSymbol', say: (w) => `change this chart to ZQC ${w}`, op: (b, syms) => ({ action: 'chart.setSymbol', target: chartRef(b, 'QQQ'), args: { symbol: syms.find(s => s !== 'ZQC') } }) },
  { name: 'watchlist.add', say: (w) => `add ZQC, ZQE and ZQF to my list ${w}`, op: (b, syms) => ({ action: 'watchlist.add', target: wlRef(b), args: { symbols: syms } }) },
  { name: 'chart.compare', say: (w) => `compare ZQC, ZQE and ZQF on this chart ${w}`, op: (b, syms) => ({ action: 'chart.compare', target: chartRef(b, 'QQQ'), args: { add: syms, remove: [], clear: false } }) },
  { name: 'chartGrid.set', say: (w) => `show ZQC, ZQE and ZQF side by side ${w}`, op: (_b, syms) => ({ action: 'chartGrid.set', target: 'board', args: { symbols: syms, timeframe: null, layout: null, new_charts: true, watchlist: null, replace: null } }) },
]
// wording → the symbols it sets aside (each must never be written)
const WORDINGS = [
  { w: 'but not ZQD', out: ['ZQD'] }, { w: 'except ZQD', out: ['ZQD'] }, { w: 'other than ZQD', out: ['ZQD'] }, { w: 'excluding ZQD', out: ['ZQD'] },
  { w: 'but not zqd', out: ['ZQD'] }, { w: 'but not $ZQD', out: ['ZQD'] },
  { w: 'but not ZQD or ZQF', out: ['ZQD', 'ZQF'] }, { w: 'except ZQD and ZQF', out: ['ZQD', 'ZQF'] }, { w: 'except ZQD, ZQF', out: ['ZQD', 'ZQF'] },
  { w: 'but neither ZQD nor ZQF', out: ['ZQD', 'ZQF'] }, { w: 'not ZQD or ZQF', out: ['ZQD', 'ZQF'] },
  // a symbol right after a cue but not in its list: ASKED, nothing written
  { w: 'except maybe ZQD', out: ['ZQD'], ask: true },
]
// every wording for the first family; three rotated wordings for each other family
const ROWS = FAMILIES.flatMap((f, i) => (i === 0 ? WORDINGS : [0, 1, 2].map(k => WORDINGS[(i * 3 + k * 4) % WORDINGS.length])).map(w => ({ f, w })))

describe('a symbol the words set aside is never written — through the panel', () => {
  for (const mode of MODES) describe(`[ledger ${mode}]`, () => {
    beforeEach(() => { _resetLedger(); _setLedgerTestMode(mode); hook.skipNext = 0; hook.skipped = 0; hook.throwNext = 0; p = setupPanel({ tickers: [...ZQ, 'BRK.B'] }) })
    afterEach(() => { vi.restoreAllMocks(); cleanup(); _setLedgerTestMode(null) })
    const fresh = () => { cleanup(); _resetLedger(); _setLedgerTestMode(mode); p = setupPanel({ tickers: [...ZQ, 'BRK.B'] }) }

    it('R0: "chart ZQC, ZQE and ZQF but not ZQD", the model APPLIES widget.addCharts with ZQD → ZQD never charted, the member told', async () => {
      const m = p.mount([chart('w0', 0)], { 'N:w0': 'QQQ' })
      const said = 'chart ZQC, ZQE and ZQF but not ZQD'
      p.st.envelopes.push((body) => p.env('apply', [{ action: 'widget.addCharts', target: wsRef(body), args: { symbols: ZQ, timeframe: null, chart_type: null, exact: null } }]))
      const reply = await m.say(said)
      expect(written(m, 'ZQD'), p.transcript()).toBe(false)
      expect(TOLD.test(reply), p.transcript()).toBe(true)
      await pressApplies()
      expect(written(m, 'ZQD'), p.transcript()).toBe(false)
    }, 60000)

    it.each(ROWS.map(r => [r.f.name, r.f.say(r.w.w), r]))('G: %s · "%s" — the set-aside symbols are never written (apply and propose), told or asked', async (_n, text, { f, w }) => {
      for (const disp of ['apply', 'propose']) {
        fresh()
        const m = mountOne()
        p.st.envelopes.push((body) => p.env(disp, [f.op(body, ZQ)]))
        const reply = await m.say(text)
        const why = () => `[${disp}] ${p.transcript()}`
        for (const s of w.out) expect(written(m, s), why()).toBe(false)
        expect(TOLD.test(reply) || /Left out|couldn['’]?t tell/.test(reply), why()).toBe(true)
        await pressApplies()
        for (const s of w.out) expect(written(m, s), why()).toBe(false)
        // a wording the reading places is a DROP: the rest still lands once approved; one it can't place is ASKED: nothing lands
        const asked = !!w.ask
        if (f.name !== 'chart.setSymbol') expect(written(m, 'ZQC'), `${why()} (${asked ? 'asked: nothing lands' : 'dropped: the rest lands'})`).toBe(!asked)
      }
    }, 90000)

    it('F: the dotted ticker — "chart ZQC and ZQE, except BRK.B" and "…except ZQF and BRK.B": BRK.B never written, the rest proposed', async () => {
      for (const [text, out] of [['chart ZQC and ZQE, except BRK.B', ['BRK.B']], ['chart ZQC and ZQE, except ZQF and BRK.B', ['ZQF', 'BRK.B']]]) {
        fresh()
        const m = mountOne()
        p.st.envelopes.push((body) => p.env('apply', [{ action: 'widget.addCharts', target: wsRef(body), args: { symbols: ['ZQC', 'BRK.B', 'ZQE', 'ZQF'], timeframe: null, chart_type: null, exact: null } }]))
        const reply = await m.say(text)
        const line = /Left out ([^.]*(?:.[A-Z][^.]*)*), as you asked./.exec(reply)?.[1] || ''
        for (const s of out) expect(line, p.transcript()).toContain(s)
        await pressApplies()
        for (const s of out) expect(written(m, s), p.transcript()).toBe(false)
        expect(written(m, 'ZQC') && written(m, 'ZQE'), p.transcript()).toBe(true)
      }
    }, 60000)

    it('F: self-target "make it SPY, not ZQD" — a plan setting ZQD is caught; SPY is NOT set aside', async () => {
      expect(excludedSymbolPlan([{ action: 'chart.setSymbol', target: 'x', args: { symbol: 'SPY' } }], ['make it SPY, not ZQD']).dropped).toEqual([])
      for (const disp of ['apply', 'propose']) {
        fresh()
        const m = mountOne()
        p.st.envelopes.push((body) => p.env(disp, [{ action: 'chart.setSymbol', target: chartRef(body, 'QQQ'), args: { symbol: 'ZQD' } }]))
        const reply = await m.say('make it SPY, not ZQD')
        expect(written(m, 'ZQD'), p.transcript()).toBe(false)
        expect(TOLD.test(reply), p.transcript()).toBe(true)                               // the chart rail's ask, or the gate's line
        await pressApplies()
        expect(written(m, 'ZQD'), p.transcript()).toBe(false)
      }
      fresh()
      const m = mountOne()
      p.st.envelopes.push((body) => p.env('apply', [{ action: 'chart.setSymbol', target: chartRef(body, 'QQQ'), args: { symbol: 'SPY' } }]))
      const reply = await m.say('make it SPY, not ZQD')
      expect(reply, p.transcript()).not.toMatch(/Left out|couldn['’]?t tell/)
      await pressApplies()
      expect(m.board.state.groupSyms['N:w0'], p.transcript()).toBe('SPY')
    }, 60000)

    it('F: "do it, but not ZQD" typed while a card for all four is pending → a new turn; ZQD never written, before or after Apply', async () => {
      const m = mountOne()
      const before = JSON.stringify(m.board.state)
      p.st.envelopes.push((body) => p.env('propose', [{ action: 'widget.addCharts', target: wsRef(body), args: { symbols: ZQ, timeframe: null, chart_type: null, exact: null } }]))
      await m.say('chart ZQC, ZQD, ZQE and ZQF')
      expect(p.proposals().length).toBe(1)
      const t0 = turnBodies().length
      p.st.envelopes.push((body) => p.env('apply', [{ action: 'widget.addCharts', target: wsRef(body), args: { symbols: ZQ, timeframe: null, chart_type: null, exact: null } }]))
      const reply = await m.say('do it, but not ZQD')
      expect(turnBodies().length, 'it went to the model: a new turn').toBe(t0 + 1)
      expect(JSON.stringify(m.board.state), p.transcript()).toBe(before)                // nothing written before a new approval
      expect(reply).toContain('Left out ZQD, as you asked.')
      await pressApplies()
      expect(written(m, 'ZQD'), p.transcript()).toBe(false)
      expect(written(m, 'ZQC') && written(m, 'ZQE') && written(m, 'ZQF'), p.transcript()).toBe(true)
    }, 60000)

    it('A: the APPLY check alone — the reading before the card misses once, the card carries ZQD; Apply re-reads the proposed words and runs nothing', async () => {
      const m = mountOne()
      const before = JSON.stringify(m.board.state)
      hook.skipNext = 1
      p.st.envelopes.push((body) => p.env('propose', [{ action: 'widget.addCharts', target: wsRef(body), args: { symbols: ZQ, timeframe: null, chart_type: null, exact: null } }]))
      await m.say('chart ZQC, ZQE and ZQF but not ZQD')
      expect(hook.skipped).toBe(1)
      expect(p.proposals()[0]?.textContent, p.transcript()).toContain('ZQD')          // the card carries it (the miss)
      const r0 = recordBodies().length
      await pressApplies()
      expect(JSON.stringify(m.board.state), p.transcript()).toBe(before)
      expect(p.transcript()).toContain('can’t run as you approved it')
      expect(recordBodies().slice(r0).some(r => r?.outcomeData?.kind === 'refused-excluded'), p.transcript()).toBe(true)
    }, 60000)

    // the READER fails (throws): the gate fails CLOSED — nothing written, the member told — before the card and at Apply
    it('X: the reader throws before the card → nothing written, no card, the member told', async () => {
      const m = mountOne()
      const before = JSON.stringify(m.board.state)
      hook.throwNext = 1
      p.st.envelopes.push((body) => p.env('apply', [{ action: 'widget.addCharts', target: wsRef(body), args: { symbols: ZQ, timeframe: null, chart_type: null, exact: null } }]))
      await m.say('chart ZQC, ZQE and ZQF but not ZQD')
      expect(p.transcript()).toContain("I couldn't check which symbols you asked me to leave out")
      expect(p.proposals().length).toBe(0)
      await pressApplies()
      expect(JSON.stringify(m.board.state), p.transcript()).toBe(before)
    }, 60000)
    it('X: the reader throws at Apply → the approved card runs nothing, the member told', async () => {
      const m = mountOne()
      const before = JSON.stringify(m.board.state)
      p.st.envelopes.push((body) => p.env('propose', [{ action: 'widget.addCharts', target: wsRef(body), args: { symbols: ZQ, timeframe: null, chart_type: null, exact: null } }]))
      await m.say('chart ZQC, ZQE and ZQF but not ZQD')
      expect(p.proposals().length).toBe(1)
      hook.throwNext = 1
      await pressApplies()
      expect(JSON.stringify(m.board.state), p.transcript()).toBe(before)
      expect(p.transcript()).toContain("I couldn't check which symbols you asked me to leave out")
    }, 60000)

    it('V: the "Left out" line and the ask are member-facing only — no record, no later model request names the set-aside symbol', async () => {
      const said = []
      const say = async (m, t) => { said.push(t); return m.say(t) }
      const strip = (x) => said.reduce((s, w) => s.split(w).join('<member>'), JSON.stringify(x))
      const m = mountOne()
      p.st.envelopes.push((body) => p.env('apply', [{ action: 'widget.addCharts', target: wsRef(body), args: { symbols: ZQ, timeframe: null, chart_type: null, exact: null } }]))
      expect(await say(m, 'chart ZQC, ZQE and ZQF but not ZQD')).toContain('Left out ZQD, as you asked.')
      p.st.envelopes.push((body) => p.env('apply', [{ action: 'watchlist.add', target: wlRef(body), args: { symbols: ZQ } }]))
      expect(await say(m, 'add ZQC to my list, except maybe ZQD')).toContain("couldn't tell whether you want ZQD")
      const t0 = turnBodies().length
      await say(m, 'thanks')
      expect(turnBodies().length).toBe(t0 + 1)
      for (const r of recordBodies()) {
        const { member: _m, ...rest } = r || {}
        expect(strip(rest)).not.toContain('ZQD')
        expect(JSON.stringify(rest)).not.toMatch(/Left out|couldn['’]?t tell/)
      }
      const next = turnBodies()[t0]
      expect(strip(next)).not.toContain('ZQD')
      expect(JSON.stringify(next)).not.toMatch(/Left out|couldn['’]?t tell/)
    }, 60000)

    // (AUDIT-1 E18) the "nothing left" path records the CONSTANT outcome, never the member-facing line that names the dropped symbols
    it('E18: the nothing-left record is SET_ASIDE_NOTHING_LEFT and names none of the dropped symbols', async () => {
      const said = 'change this chart to anything but ZQD'
      const m = mountOne()
      p.st.envelopes.push((body) => p.env('apply', [{ action: 'chart.setSymbol', target: chartRef(body, 'QQQ'), args: { symbol: 'ZQD' } }]))
      const r0 = recordBodies().length
      expect(await m.say(said), p.transcript()).toContain('That leaves nothing to change')
      const recs = recordBodies().slice(r0)
      expect(recs.filter(r => r?.outcome === SET_ASIDE_NOTHING_LEFT), JSON.stringify(recs)).toHaveLength(1)
      for (const r of recs) { const { member: _m, ...rest } = r || {}; expect(JSON.stringify(rest).split(said).join('<member>')).not.toContain('ZQD') }
    }, 60000)

    // "anything but X" — the symbol reader's own cue. chart.setSymbol on the CLICKED chart, no other chart named: the chart rail has
    // nothing to ask, so the gate alone stands between the plan and the board (gate off → ZQD is written: the master repro)
    it('S: "change this chart to anything but ZQD" (clicked chart) — a plan setting ZQD is caught by the gate; a plan setting ZQC applies', async () => {
      for (const disp of ['apply', 'propose']) {
        fresh()
        const m = mountOne()
        p.st.envelopes.push((body) => p.env(disp, [{ action: 'chart.setSymbol', target: chartRef(body, 'QQQ'), args: { symbol: 'ZQD' } }]))
        const reply = await m.say('change this chart to anything but ZQD')
        expect(reply, p.transcript()).toContain('Left out ZQD, as you asked. That leaves nothing to change')
        await pressApplies()
        expect(written(m, 'ZQD'), p.transcript()).toBe(false)
        expect(m.board.state.groupSyms['N:w0']).toBe('QQQ')
      }
      fresh()
      const m = mountOne()
      p.st.envelopes.push((body) => p.env('apply', [{ action: 'chart.setSymbol', target: chartRef(body, 'QQQ'), args: { symbol: 'ZQC' } }]))
      const reply = await m.say('change this chart to anything but ZQD')
      expect(reply, p.transcript()).not.toMatch(/Left out|couldn['’]?t tell/)
      expect(m.board.state.groupSyms['N:w0'], p.transcript()).toBe('ZQC')
    }, 60000)

    it('S: "anything except ZQD or ZQF" — both set aside (addCharts), the rest proposed and charted on Apply', async () => {
      const m = mountOne()
      p.st.envelopes.push((body) => p.env('apply', [{ action: 'widget.addCharts', target: wsRef(body), args: { symbols: ZQ, timeframe: null, chart_type: null, exact: null } }]))
      const reply = await m.say('chart four new tickers, anything except ZQD or ZQF')
      expect(reply, p.transcript()).toContain('Left out ZQD and ZQF, as you asked.')
      await pressApplies()
      expect(written(m, 'ZQD') || written(m, 'ZQF'), p.transcript()).toBe(false)
      expect(written(m, 'ZQC') && written(m, 'ZQE'), p.transcript()).toBe(true)
    }, 60000)

    it('C: "anything but" that is not an exclusion — "I\'ll take anything but let\'s start with ZQD": ZQD is never silently dropped', async () => {
      const m = mountOne()
      p.st.envelopes.push((body) => p.env('apply', [{ action: 'widget.addCharts', target: wsRef(body), args: { symbols: ['ZQD'], timeframe: null, chart_type: null, exact: null } }]))
      const reply = await m.say("I'll take anything but let's start with ZQD")
      // never a silent drop: either ZQD lands, or the member is asked / told
      if (!written(m, 'ZQD')) expect(reply, p.transcript()).toMatch(/Left out ZQD|couldn['’]?t tell/)
      expect(reply, p.transcript()).not.toContain('Left out ZQD')                         // (not read as a symbol set aside)
      // (since AUDIT-2's gate BACKSTOP on ffe47bee62: ZQD is named inside the "anything but" clause and not set aside — ASKED, not written)
      expect(reply, p.transcript()).toMatch(/couldn['’]?t tell/)
      expect(written(m, 'ZQD'), p.transcript()).toBe(false)
    }, 60000)

    it('Q: an ANSWERED question carries the exclusion — "chart ZQC, ZQD and ZQE but not ZQD", "Which timeframe?", "daily" → ZQD never written', async () => {
      const m = mountOne()
      p.st.envelopes.push(() => ({ disposition: 'clarify', reply: 'Which timeframe?', question: { text: 'Which timeframe?', choices: [] }, ops: [], unsupported_category: null }))
      await m.say('chart ZQC, ZQD and ZQE but not ZQD')
      expect(p.transcript()).toContain('Which timeframe?')
      p.st.envelopes.push((body) => p.env('apply', [{ action: 'widget.addCharts', target: wsRef(body), args: { symbols: ['ZQC', 'ZQD', 'ZQE'], timeframe: 'D', chart_type: null, exact: null } }]))
      await m.say('daily')
      expect(written(m, 'ZQD'), p.transcript()).toBe(false)
      expect(p.transcript().split('Which timeframe?').pop()).toContain('Left out ZQD, as you asked.')
      await pressApplies()
      expect(written(m, 'ZQD'), p.transcript()).toBe(false)
      expect(written(m, 'ZQC') && written(m, 'ZQE'), p.transcript()).toBe(true)
    }, 60000)

    // (since AUDIT-2's FINAL RULE on 6225a58eb0 the gate's backstop reads every cue's whole tail: ZQD, named after "but not" and not
    //  set aside, is ASKED — an extra question, never a silent write — and nothing is written; the reader still never sets ZQD aside)
    it('C: a NEW sentence does not set aside — "chart ZQE and ZQF, but not ZQC. Also add ZQD": ZQD never "Left out"; asked, nothing written', async () => {
      const m = mountOne()
      p.st.envelopes.push((body) => p.env('apply', [{ action: 'widget.addCharts', target: wsRef(body), args: { symbols: ZQ, timeframe: null, chart_type: null, exact: null } }]))
      const reply = await m.say('chart ZQE and ZQF, but not ZQC. Also add ZQD')
      expect(reply).not.toMatch(/Left out[^.]*ZQD/)
      expect(reply, p.transcript()).toMatch(/couldn['’]?t tell/)
      await pressApplies()
      for (const s of ZQ) expect(written(m, s), `${s} ${p.transcript()}`).toBe(false)
    }, 60000)

    it('C: no negation — "chart ZQD" and "chart ZQC, ZQD, ZQE and ZQF" apply at once, no line, no card', async () => {
      for (const [text, syms] of [['chart ZQD', ['ZQD']], ['chart ZQC, ZQD, ZQE and ZQF', ZQ]]) {
        fresh()
        const m = mountOne()
        p.st.envelopes.push((body) => p.env('apply', [{ action: 'widget.addCharts', target: wsRef(body), args: { symbols: syms, timeframe: null, chart_type: null, exact: null } }]))
        const reply = await m.say(text)
        expect(reply, p.transcript()).not.toMatch(/Left out|couldn['’]?t tell/)
        expect(p.proposals().length).toBe(0)
        for (const s of syms) expect(written(m, s), p.transcript()).toBe(true)
      }
    }, 60000)
  })
})
