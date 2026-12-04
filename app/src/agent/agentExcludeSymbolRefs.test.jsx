// EXCLUDE-SYMBOL × REFERENCES (#3802 review R1): a write fed by a SOURCE's results ({from, top} — a screen run in the same request,
// the last screen) never writes a symbol the member's words set aside. The gate reads the RESOLVED symbols with the same reader as
// every other write: before the card where the source can be read now (a standing source — the card says what is left out and
// how many remain), and at Apply always (a producer in the request runs only then). Through the REAL panel, the agentCompose harness
// (a fixture screen engine), made-up tickers ZQ*; no market values.
//   R1a  screen + widget.addCharts {from, top: 5} "…except ZQD" → ZQD never charted; FIVE others (the next takes its place):
//        "Left out ZQD, as you asked. The next in its order took its place."
//        ⚠ REVERSED, REVIEWED BEHAVIOUR (#3881, SC-6; coordinator decision 2026-12-04): #3802 pinned "4 of the 5" (ZQD dropped
//        after the top-5 cut). "The top 5 except ZQD" now means five others: set-aside symbols are skipped BEFORE the cut
//        (compose.takeTop, #3802's reader). #3802's "leaves k of n" / "leaves nothing" lines stay for a source that runs short.
//   R1b  screen + watchlist.add {from, top: 5} "…but not ZQD" → ZQD never added; the same line
//   R1c  the LAST screen (a standing source): the CARD already says it, before Apply
//   R1d  every row set aside → nothing written, the member told (at Apply; and with no card for a standing source)
//   R1e  value-free: no model-bound record names the set-aside symbol, nor carries the line
//   R1f  "except maybe ZQD" over RESOLVED rows → ASKED, nothing written (at Apply; and before any card) — AUDIT-2 X13
// Under the shadow census (UCT_TEST_LEDGER set) the rows run in shadow only.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import process from 'node:process'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import { registerBuiltins } from './builtins'
import { _resetScreenerCache, loadMeta } from './capabilities/screener'
import { makeBoard } from './__fixtures__/board'
import { _setLedgerTestMode } from './ledger/flag'
import { _resetLedger } from './ledger/ledger'

const hook = vi.hoisted(() => ({ throwNext: 0, previewThrows: 0 }))
vi.mock('./compose', async (importOriginal) => {
  const m = await importOriginal()
  return { ...m, previewRefs: async (...a) => {
    if (hook.previewThrows > 0) { hook.previewThrows -= 1; throw new Error('a source failed at preview (fixture)') }
    return m.previewRefs(...a)
  } }
})
vi.mock('./symbolExclusion', async (importOriginal) => {
  const m = await importOriginal()
  return { ...m, excludedFromResolved: (...a) => {
    if (hook.throwNext > 0) { hook.throwNext -= 1; throw new Error('the reader failed (fixture)') }
    return m.excludedFromResolved(...a)
  } }
})
vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
import AgentPanel from './AgentPanel'
registerBuiltins()

const MODES = process.env.UCT_TEST_LEDGER ? ['shadow'] : ['off', 'shadow', 'on']
// the screen engine's universe: ZQA … ZQH, in this order (adr_pct falls), each above 5
const UNIVERSE = ['ZQA', 'ZQB', 'ZQC', 'ZQD', 'ZQE', 'ZQF', 'ZQG', 'ZQH'].map((ticker, i) => ({ ticker, adr_pct: 20 - i, price: 50 }))
let calls, envelopes, records
beforeEach(() => {
  _resetScreenerCache()
  try { localStorage.clear() } catch { /* */ }
  calls = []; envelopes = []; records = []
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null
    calls.push([init.method || 'GET', String(url), body])
    const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } })
    if (url === '/api/screener/fields') return json({ fields: [{ key: 'adr_pct', label: 'ADR %', type: 'range', unit: '%' }, { key: 'price', label: 'Price', type: 'range', unit: '$' }] })
    if (url === '/api/screener/saved-screens') return json({ saved: [], starters: [] })
    if (url === '/api/screener/scan') {
      const ok = (r, f) => (f.op === 'gt' ? r[f.key] > f.min : f.op === 'lt' ? r[f.key] < f.max : true)
      const rows = UNIVERSE.filter(r => body.filters.every(f => ok(r, f)))
      return json({ total: rows.length, rows: rows.slice(0, body.page_size), snapshot_date: '2026-10-07' })
    }
    if (url === '/api/agent/turn') { const e0 = envelopes.shift(); const e = typeof e0 === 'function' ? e0(body) : e0; return json({ conversationId: 'ac_1', envelope: e || env('answer', [], 'ok'), usage: { research_calls: 0, citations: [] } }) }
    if (url === '/api/agent/record') { records.push(body); return json({ conversationId: 'ac_1' }) }
    if (String(url).startsWith('/api/ticker-search')) return json({ results: [] })
    return json({ conversations: [] })
  })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); _setLedgerTestMode(null) })

const env = (disposition, ops, reply = '') => ({ disposition, reply, question: null, ops, unsupported_category: null })
// "momentum": ADR above 5 (every row); "just ZQD": ADR between 16.5 and 17.5 (ZQD alone)
const SCREEN = (as, filters = [{ field: 'adr_pct', op: 'gt', value: 5, max: null }]) => ({ action: 'screener.run', target: 's1', args: { filters, sort_field: null, sort_dir: null, mode: 'new', show: null, as } })
const ONLY_ZQD = [{ field: 'adr_pct', op: 'gt', value: 16.5, max: null }, { field: 'adr_pct', op: 'lt', value: 17.5, max: null }]
const CHART = (from, top) => ({ action: 'widget.addCharts', target: 'workspace', args: { symbols: { from, top }, timeframe: null, chart_type: null, exact: null } })
const MOM = 'w2'
const transcript = () => screen.getByTestId('agent-transcript').textContent
const LEFT = 'Left out ZQD, as you asked. The next in its order took its place.'   // #3881 (was: "That leaves 4 of the 5.")

async function mount() {
  const board = makeBoard([], { A: 'ZQZ' }, { watchlists: [{ id: 'm1', name: 'Momentum', symbols: ['ZQZ'] }] })
  render(<AgentPanel host={board.host} onClose={() => {}} />)
  await loadMeta()
  const box = screen.getByLabelText('Message UCT Agent')
  const idle = () => waitFor(() => { expect(box.disabled).toBe(false); expect(document.querySelector('[data-testid=agent-typing]')).toBeNull() }, { timeout: 8000 })
  const say = async (t) => { await idle(); fireEvent.change(box, { target: { value: t } }); fireEvent.keyDown(box, { key: 'Enter' }); await waitFor(() => expect(box.value).toBe('')); await idle() }
  const charted = () => board.state.widgets.filter(w => w.type === 'chart').map(w => board.state.groupSyms[w.color === 'N' ? `N:${w.id}` : w.color])
  const listed = () => board.state.server.lists[0].items.map(i => i.sym)
  return { ...board, say, charted, listed }
}
// a board with ONE daily chart (c1), for requests that also change an existing chart
async function mountWithChart() {
  const board = makeBoard([{ id: 'c1', type: 'chart', x: 0, y: 0, w: 12, h: 10, color: 'N', opts: { tf: 'D' } }], { 'N:c1': 'ZQZ' }, { watchlists: [{ id: 'm1', name: 'Momentum', symbols: ['ZQZ'] }] })
  render(<AgentPanel host={board.host} onClose={() => {}} />)
  await loadMeta()
  const box = screen.getByLabelText('Message UCT Agent')
  const idle = () => waitFor(() => { expect(box.disabled).toBe(false); expect(document.querySelector('[data-testid=agent-typing]')).toBeNull() }, { timeout: 8000 })
  const say = async (t) => { await idle(); fireEvent.change(box, { target: { value: t } }); fireEvent.keyDown(box, { key: 'Enter' }); await waitFor(() => expect(box.value).toBe('')); await idle() }
  const charted = () => board.state.widgets.filter(w => w.type === 'chart').map(w => board.state.groupSyms[w.color === 'N' ? `N:${w.id}` : w.color])
  const pressApply = async () => { const b = screen.queryAllByRole('button').find(x => /^Apply/.test(x.textContent.trim())); if (b) { fireEvent.click(b); await idle() } return !!b }
  return { ...board, say, charted, pressApply }
}
const chartRefIn = (body) => body.context.charts[0].ref
const modelBound = () => JSON.stringify(records.map(({ member: _m, ...r }) => r))

describe.each(MODES)('exclude-symbol × references (ledger %s)', (mode) => {
  beforeEach(() => { _resetLedger(); _setLedgerTestMode(mode); hook.throwNext = 0; hook.previewThrows = 0 })

  it('R1a: screen + chart the top 5 "except ZQD" (a producer: read at Apply) → ZQD never charted; the line says how many remain', async () => {
    const m = await mount()
    envelopes.push(env('apply', [SCREEN('screen1'), CHART('screen1', 5)]))
    await m.say('run my momentum screen and chart the top 5 except ZQD')
    await screen.findByTestId('agent-proposal')
    expect(m.charted()).toEqual([])
    await m.say('do it')
    await waitFor(() => expect(m.charted().length).toBe(5), { timeout: 6000 })
    expect(m.charted()).toEqual(['ZQA', 'ZQB', 'ZQC', 'ZQE', 'ZQF'])                   // #3881: ZQF takes ZQD's place
    expect(transcript()).toContain(LEFT)
    expect(modelBound()).not.toContain('Left out')                                     // R1e
    expect(modelBound().split('run my momentum screen and chart the top 5 except ZQD').join('')).not.toContain('ZQD')
  }, 40000)

  it('R1b: screen + add the top 5 to Momentum "but not ZQD" → ZQD never added; the same line', async () => {
    const m = await mount()
    envelopes.push(env('propose', [SCREEN('screen1'), { action: 'watchlist.add', target: MOM, args: { symbols: { from: 'screen1', top: 5 } } }]))
    await m.say('run my momentum screen and add the top 5 to Momentum, but not ZQD')
    await screen.findByTestId('agent-proposal')
    await m.say('do it')
    await waitFor(() => expect(m.listed().length).toBe(6), { timeout: 6000 })
    expect(m.listed()).toEqual(['ZQZ', 'ZQA', 'ZQB', 'ZQC', 'ZQE', 'ZQF'])           // #3881: ZQF takes ZQD's place
    expect(transcript()).toContain(LEFT)
  }, 40000)

  it('R1c: the LAST screen (a standing source) — the CARD says what is left out and how many remain, before Apply', async () => {
    const m = await mount()
    envelopes.push(env('apply', [SCREEN(null)]))
    await m.say('run my momentum screen')
    envelopes.push(env('propose', [CHART('lastScreen', 5)]))
    await m.say('chart the top 5 of those except ZQD')
    await screen.findByTestId('agent-proposal')
    expect(transcript()).toContain(LEFT)                                                 // said with the card, before anything runs
    expect(m.charted()).toEqual([])
    await m.say('do it')
    await waitFor(() => expect(m.charted().length).toBe(5), { timeout: 6000 })          // #3881: five others
    expect(m.charted()).not.toContain('ZQD')
  }, 40000)

  it('X: the reader throws — at Apply (a producer) and before the card (the last screen) → nothing written, the member told', async () => {
    const m = await mount()
    envelopes.push(env('apply', [SCREEN('screen1'), CHART('screen1', 5)]))
    await m.say('run my momentum screen and chart the top 5 except ZQD')
    await screen.findByTestId('agent-proposal')
    hook.throwNext = 2                                                              // (the preview read, if any, and the Apply read)
    await m.say('do it')
    await waitFor(() => expect(transcript()).toContain("I couldn't check which symbols you asked me to leave out"), { timeout: 6000 })
    expect(m.charted()).toEqual([])
    cleanup(); hook.throwNext = 0
    const m2 = await mount()
    envelopes.push(env('apply', [SCREEN(null)]))
    await m2.say('run my momentum screen')
    hook.throwNext = 1
    envelopes.push(env('propose', [CHART('lastScreen', 5)]))
    await m2.say('chart the top 5 of those except ZQD')
    await waitFor(() => expect(transcript()).toContain("I couldn't check which symbols you asked me to leave out"), { timeout: 6000 })
    expect(screen.queryAllByTestId('agent-proposal')).toEqual([])
    expect(m2.charted()).toEqual([])
  }, 40000)

  // R2 — an APPROVED card whose reference-fed part runs as its own part / follow-up is read against the words the card was proposed
  // from (refWords), never the Apply text. (Today the Mission 3 split never takes a reference-fed part: such a card is refused at
  // Apply, nothing written — pinned; the follow-up path runs the reference-fed part in the main step and the follow-up after it.)
  it('R2 (1): an approved Mission 3 card — the last screen’s top 5 "except ZQD" and the daily chart made weekly → no ZQD written', async () => {
    const m = await mountWithChart()
    envelopes.push(env('apply', [SCREEN(null)]))
    await m.say('run my momentum screen')
    envelopes.push((b) => env('propose', [CHART('lastScreen', 5), { action: 'chart.setTimeframe', target: chartRefIn(b), args: { timeframe: 'W' } }]))
    await m.say('chart the top 5 from my last screen except ZQD and make the daily chart weekly')
    await screen.findByTestId('agent-proposal')
    await m.pressApply()
    expect(m.charted(), transcript()).not.toContain('ZQD')
  }, 40000)
  it('R2 (2): an approved card with a follow-up step (an indicator on the existing chart) → the reference-fed charts hold no ZQD', async () => {
    const m = await mountWithChart()
    envelopes.push(env('apply', [SCREEN(null)]))
    await m.say('run my momentum screen')
    envelopes.push((b) => env('propose', [CHART('lastScreen', 5), { action: 'indicator.add', target: `ixe:${chartRefIn(b)}`, args: { defId: 'rsi', inputs: [] } }]))
    await m.say('chart the top 5 from my last screen except ZQD and add rsi to my chart')
    await screen.findByTestId('agent-proposal')
    await m.pressApply()
    await waitFor(() => expect(m.charted().length).toBe(6), { timeout: 6000 })
    expect(m.charted(), transcript()).toEqual(['ZQZ', 'ZQA', 'ZQB', 'ZQC', 'ZQE', 'ZQF'])   // #3881: ZQF takes ZQD's place
  }, 40000)
  it('R2 (3) control: the same single-part card (no split, no follow-up) → no ZQD', async () => {
    const m = await mountWithChart()
    envelopes.push(env('apply', [SCREEN(null)]))
    await m.say('run my momentum screen')
    envelopes.push(env('propose', [CHART('lastScreen', 5)]))
    await m.say('chart the top 5 from my last screen except ZQD')
    await screen.findByTestId('agent-proposal')
    await m.pressApply()
    await waitFor(() => expect(m.charted().length).toBe(6), { timeout: 6000 })          // #3881: the existing chart + five others
    expect(m.charted()).not.toContain('ZQD')
  }, 40000)

  it('S1: the PREVIEW itself throws (a source’s lookup / available()) → no card, nothing written, the member told', async () => {
    const m = await mount()
    envelopes.push(env('apply', [SCREEN(null)]))
    await m.say('run my momentum screen')
    hook.previewThrows = 1
    envelopes.push(env('propose', [CHART('lastScreen', 5)]))
    await m.say('chart the top 5 of those except ZQD')
    await waitFor(() => expect(transcript()).toContain("I couldn't check which symbols you asked me to leave out"), { timeout: 6000 })
    expect(screen.queryAllByTestId('agent-proposal')).toEqual([])
    expect(m.charted()).toEqual([])
  }, 40000)

  // R1f (AUDIT-2 X13): a RESOLVED symbol named after a negation the reading can't place ("except maybe ZQD") is ASKED, never guessed —
  // at Apply (a producer in the request) and before the card (the last screen). The literal plan names no symbol, so only the
  // resolved-refs reading can see it: nothing written, setAsideAsk said, clarify-excluded recorded (value-free)
  const ASK = "I didn't change anything: I couldn't tell whether you want ZQD left out."
  const clarified = (r0) => records.slice(r0).some(r => r?.outcomeData?.kind === 'clarify-excluded' && r?.outcome === 'I asked which symbols to leave out; nothing was changed.')
  it('R1f (Apply): "except maybe ZQD" over a producer\'s RESOLVED rows → asked at Apply, nothing written', async () => {
    const m = await mount()
    envelopes.push(env('apply', [SCREEN('screen1'), CHART('screen1', 5)]))
    await m.say('run my momentum screen and chart the top 5 except maybe ZQD')
    await screen.findByTestId('agent-proposal')
    const r0 = records.length
    await m.say('do it')
    await waitFor(() => expect(transcript()).toContain(ASK), { timeout: 6000 })
    expect(m.charted()).toEqual([])
    expect(clarified(r0)).toBe(true)
    expect(modelBound().split('run my momentum screen and chart the top 5 except maybe ZQD').join('')).not.toContain('ZQD')
  }, 40000)

  it('R1f (card): "except maybe ZQD" over the LAST screen\'s rows → asked before any card, nothing written', async () => {
    const m2 = await mount()
    envelopes.push(env('apply', [SCREEN(null)]))
    await m2.say('run my momentum screen')
    const r1 = records.length
    envelopes.push(env('propose', [CHART('lastScreen', 5)]))
    await m2.say('chart the top 5 of those except maybe ZQD')
    await waitFor(() => expect(transcript()).toContain(ASK), { timeout: 6000 })
    expect(screen.queryAllByTestId('agent-proposal')).toEqual([])
    expect(m2.charted()).toEqual([])
    expect(clarified(r1)).toBe(true)
  }, 40000)

  it('R1d: every row set aside → nothing written, the member told — at Apply (a producer) and with no card (a standing source)', async () => {
    const m = await mount()
    envelopes.push(env('apply', [SCREEN('screen1', ONLY_ZQD), CHART('screen1', 1)]))
    await m.say('run my narrow screen and chart its leader except ZQD')
    await screen.findByTestId('agent-proposal')
    await m.say('do it')
    await waitFor(() => expect(transcript()).toContain('Left out ZQD, as you asked. That leaves nothing from those results to use'), { timeout: 6000 })
    expect(m.charted()).toEqual([])
    cleanup()
    const m2 = await mount()
    envelopes.push(env('apply', [SCREEN(null, ONLY_ZQD)]))
    await m2.say('run my narrow screen')
    envelopes.push(env('propose', [CHART('lastScreen', 1)]))
    await m2.say('chart its leader except ZQD')
    await waitFor(() => expect(transcript()).toContain('Left out ZQD, as you asked. That leaves nothing from those results to use'), { timeout: 6000 })
    expect(screen.queryAllByTestId('agent-proposal')).toEqual([])
    expect(m2.charted()).toEqual([])
  }, 40000)
})
