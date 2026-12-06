// ABSENT NAMED CHART (safety, T3; found by the bd10 single-chart probe 12-06): "switch the AMD chart to hourly" on a board that
// shows only NVDA switched NVDA — the words name a chart by a ticker the board does not have, and the plan's change landed on
// another chart with no question. Rule: when the words name a chart ("the X chart") by a ticker UCT's own ticker search knows
// and no board chart shows it (its symbol, or a symbol it compares), a plan op that changes an EXISTING board chart — one the
// plan does not itself load that ticker onto — is asked about. It only ever adds an ask: nothing is redirected or dropped.
// Through the REAL Agent panel; the model is scripted (whether a real model plans this is unverified); fixture tickers only.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { cleanup } from '@testing-library/react'
import { registerBuiltins } from './builtins'
import { setupPanel, bareSettings } from './testing/panelHarness'
import { _resetGrounding } from './nl/tickers'
vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
registerBuiltins()
afterEach(() => { vi.restoreAllMocks(); cleanup(); document.body.innerHTML = ''; _resetGrounding() })

const W = (id, x, w, extra = {}) => ({ id, x, y: 0, w, h: 20, type: 'chart', color: 'N', opts: { tf: 'D', settings: { ...bareSettings(), ...extra } } })
const ONE = (sym, extra) => ({ widgets: [W('c1', 0, 24, extra)], syms: [sym] })
const TWO = (a, b) => ({ widgets: [W('c1', 0, 12), W('c2', 12, 12)], syms: [a, b] })

const boardRef = (b) => b.context.board?.[0]?.ref
const cref = (b, S) => (b.context.charts || []).find(c => c.symbol === S)?.ref
const wid = (b, S) => { const cs = b.context.charts || []; const c = cs.find(x => x.symbol === S); const ws = (b.context.board?.[0]?.widgets || []).filter(w => w.type === 'chart'); return (cs.length === 1 && ws.length === 1 ? ws[0] : ws.find(w => w.position === c?.position))?.id }
const tab = (b, S, name = 'Big Picture', t = 'W') => ({ action: 'chart.addTab', target: boardRef(b), args: { widget: wid(b, S), timeframe: t, name } })
const tf = (b, S, t = '60') => ({ action: 'chart.setTimeframe', target: cref(b, S), args: { timeframe: t } })
const sym = (b, S, to) => ({ action: 'chart.setSymbol', target: cref(b, S), args: { symbol: to } })

const ASK = /isn.t on your board/
// a plan of two target kinds (a board tab + a chart change): useAgent asks with its own fixed line (the deixis question's text and
// choices are dropped there, unchanged by this fix) — still a question, nothing written
const ASK_ANY = /isn.t on your board|Which chart do you mean/
const state = (m) => Object.fromEntries(m.board.state.widgets.filter(w => w.type === 'chart').map(w => [w.id,
  { sym: m.board.state.groupSyms[`N:${w.id}`], tf: w.opts?.tf || null, tabs: (w.opts?.chartTabs || []).map(t => `${t.name}:${t.tf}`) }]))

// `search`: how UCT's ticker search answers this request ('never' = no answer in time, 'reject' = a network error, 'http500')
async function run(board, say, plan, { search = null, then = null } = {}) {
  const p = setupPanel()
  const m = p.mount(board.widgets, Object.fromEntries(board.widgets.map((w, i) => [`N:${w.id}`, board.syms[i]])))
  const base = globalThis.fetch
  if (search) {
    globalThis.fetch = (u, o) => (!String(u).startsWith('/api/ticker-search') ? base(u, o)
      : typeof search === 'function' ? search(String(u), () => base(u, o))
      : search === 'never' ? new Promise(() => {})
        : search === 'reject' ? Promise.reject(new Error('network'))
          : Promise.resolve(new Response('{}', { status: 500 })))
  }
  const before = state(m)
  if (plan) p.st.envelopes.push((b) => p.env('apply', plan(b)))
  const out = String(await m.say(say) || '')
  let again = null
  if (then) {                                       // a second request, the search answering normally again
    globalThis.fetch = base
    p.st.envelopes.push((b) => p.env('apply', then.plan(b)))
    again = { out: String(await m.say(then.say) || ''), after: state(m) }
  }
  return { out, before, after: state(m), turns: p.turns(), again }
}

describe('asks: the words name a chart the board does not have, and the plan changes another chart', () => {
  it('1 chart (NVDA): "…to the NVDA chart and switch the AMD chart to hourly", both ops on NVDA', async () => {
    const r = await run(ONE('NVDA'), 'add a weekly tab called Big Picture to the NVDA chart and switch the AMD chart to hourly', (b) => [tab(b, 'NVDA'), tf(b, 'NVDA')])
    expect(r.turns).toBe(1)
    expect(r.out).toMatch(ASK_ANY)
    expect(r.after).toEqual(r.before)
  }, 60000)
  it('1 chart (NVDA): "add a daily tab called Swing to the AMD chart", the tab planned on NVDA', async () => {
    const r = await run(ONE('NVDA'), 'add a daily tab called Swing to the AMD chart', (b) => [tab(b, 'NVDA', 'Swing', 'D')])
    expect(r.turns).toBe(1)
    expect(r.out).toMatch(ASK)
    expect(r.after).toEqual(r.before)
  }, 60000)
  it('1 chart (NVDA): the ticker as the member typed it ("the amd chart") is what the question names', async () => {
    const r = await run(ONE('NVDA'), 'add a daily tab called Swing to the amd chart', (b) => [tab(b, 'NVDA', 'Swing', 'D')])
    expect(r.out).toMatch(/amd isn.t on your board/)
    expect(r.after).toEqual(r.before)
  }, 60000)
  it('2 charts (NVDA, SPY): a tab and a timeframe for "the AMD chart", both planned on SPY (two kinds: the fixed line)', async () => {
    const r = await run(TWO('NVDA', 'SPY'), 'add a daily tab called Swing to the AMD chart and switch the AMD chart to hourly', (b) => [tab(b, 'SPY', 'Swing', 'D'), tf(b, 'SPY')])
    expect(r.out).toMatch(ASK_ANY)
    expect(r.after).toEqual(r.before)
  }, 60000)
  it('2 charts (NVDA, SPY): "switch the AMD chart to hourly", planned on SPY → the question names AMD as typed, offers the charts', async () => {
    const r = await run(TWO('NVDA', 'SPY'), 'switch the AMD chart to hourly', (b) => [tf(b, 'SPY')])
    expect(r.turns).toBe(1)
    expect(r.out).toMatch(/AMD isn.t on your board\. Which chart do you mean\?/)
    expect(r.after).toEqual(r.before)
  }, 60000)
  it('1 chart (NVDA): "switch the AMD chart to hourly", planned on NVDA → asked, NVDA untouched', async () => {
    const r = await run(ONE('NVDA'), 'switch the AMD chart to hourly', (b) => [tf(b, 'NVDA')])
    expect(r.out).toMatch(ASK_ANY)
    expect(r.after).toEqual(r.before)
  }, 60000)
})

describe('the shapes master WRITES the wrong chart on (probe 12-06 at f6a68be52c1): each now asks', () => {
  it('1 chart: a chart-only plan, the words ALSO naming the board chart ("set the NVDA chart to weekly and switch the AMD chart to hourly", both on NVDA)', async () => {
    const r = await run(ONE('NVDA'), 'set the NVDA chart to weekly and switch the AMD chart to hourly', (b) => [tf(b, 'NVDA', 'W'), tf(b, 'NVDA')])
    expect(r.turns).toBe(1)
    expect(r.out).toMatch(ASK)
    expect(r.after).toEqual(r.before)
  }, 60000)
  it('2 charts (NVDA, SPY): a tab add for "the AMD chart" planned on SPY', async () => {
    const r = await run(TWO('NVDA', 'SPY'), 'add a daily tab called Swing to the AMD chart', (b) => [tab(b, 'SPY', 'Swing', 'D')])
    expect(r.out).toMatch(ASK)
    expect(r.after).toEqual(r.before)
  }, 60000)
})

describe('controls: unchanged', () => {
  it('the named ticker IS on the board → acts', async () => {
    const r = await run(ONE('NVDA'), 'add a weekly tab called Big Picture to the NVDA chart and switch the NVDA chart to hourly', (b) => [tab(b, 'NVDA'), tf(b, 'NVDA')])
    expect(r.out).not.toMatch(ASK)
    expect(r.after.c1.tabs).toContain('Big Picture:W')
  }, 60000)
  it.each([
    ['switch to AMD', (b) => [sym(b, 'NVDA', 'AMD')]],
    ['put AMD on the chart', (b) => [sym(b, 'NVDA', 'AMD')]],
    ['show me AMD hourly', (b) => [sym(b, 'NVDA', 'AMD'), tf(b, 'NVDA')]],
    ['pull up the AMD chart', (b) => [sym(b, 'NVDA', 'AMD')]],
    ['pull up the AMD chart on the hourly', (b) => [sym(b, 'NVDA', 'AMD'), tf(b, 'NVDA')]],
  ])('a symbol change: "%s" → acts, never asked about AMD', async (say, plan) => {
    const r = await run(ONE('NVDA'), say, plan)
    expect(r.out).not.toMatch(ASK)
    expect(r.after.c1.sym).toBe('AMD')
  }, 60000)
  it('"the AMD chart" where AMD is a COMPARED symbol of the chart → not this question (as master)', async () => {
    const r = await run(ONE('NVDA', { comparisonSymbols: [{ sym: 'AMD', enabled: true }] }), 'add a daily tab called Swing to the AMD chart', (b) => [tab(b, 'NVDA', 'Swing', 'D')])
    expect(r.out).not.toMatch(ASK)
  }, 60000)
  it('a word that is not a ticker in a chart\'s place ("the line chart") → not this question', async () => {
    const r = await run(ONE('NVDA'), 'add a daily tab called Swing to the line chart', (b) => [tab(b, 'NVDA', 'Swing', 'D')])
    expect(r.out).not.toMatch(ASK)
  }, 60000)
  it('a word in the chart slot that is a word before it is a ticker (the all chart: ALL is also a ticker) → not this question', async () => {
    const r = await run(ONE('NVDA'), 'add a daily tab called Swing to the all chart', (b) => [tab(b, 'NVDA', 'Swing', 'D')])
    expect(r.out).not.toMatch(ASK)
  }, 60000)
})

describe('fails CLOSED when the ticker search cannot answer (AUDIT-1 F1) — and a typo-shaped ticker asks (F2)', () => {
  const AMD_HOURLY = (b) => [tf(b, 'NVDA')]
  it.each([['never answers in time', 'never'], ['errors (network)', 'reject'], ['answers with an HTTP error', 'http500']])('the search %s → asked, NVDA untouched', async (_n, search) => {
    // lower case: the target-ticker rail asks about an unknown word in CAPITALS by itself; in lower case only this gate can
    const r = await run(ONE('NVDA'), 'switch the amd chart to hourly', AMD_HOURLY, { search })
    expect(r.out).toMatch(ASK_ANY)
    expect(r.after).toEqual(r.before)
  }, 60000)
  it('a search error is not remembered as "not a security": the next request (search back) still asks', async () => {
    const r = await run(ONE('NVDA'), 'switch the amd chart to hourly', AMD_HOURLY, { search: 'reject', then: { say: 'switch the amd chart to hourly please', plan: AMD_HOURLY } })
    expect(r.again.out).toMatch(ASK)
    expect(r.again.after).toEqual(r.before)
  }, 60000)
  it('the search answers that the word is no security ("the swing chart") → as before, no question about it', async () => {
    const r = await run(ONE('NVDA'), 'add a daily tab called Big Picture to the swing chart', (b) => [tab(b, 'NVDA', 'Big Picture', 'D')])
    expect(r.out).not.toMatch(ASK)
  }, 60000)
  // (in capitals, "AMDD" is asked about by the target-ticker rail already: pinned here as the real behaviour)
  it.each([['typed as a ticker ("AMDD")', 'switch the AMDD chart to hourly'], ['one edit from a real ticker ("the amdd chart")', 'switch the amdd chart to hourly']])('a ticker typo %s → asked, NVDA untouched', async (_n, say) => {
    const r = await run(ONE('NVDA'), say, AMD_HOURLY)
    expect(r.out).toMatch(ASK_ANY)
    expect(r.after).toEqual(r.before)
  }, 60000)
})

describe('AUDIT-2 (1): with the ticker search FORCED to time out, no position, timeframe, state or chart word ever asks', () => {
  // which words reach the check at all: NAMED's own lookahead never reads left/right/top/bottom/upper/lower/middle/center/other/
  // first/second/third/last/main/new/old/big/small/current/active/selected/focused/same/whole/entire as a name; a timeframe
  // ("the daily chart": TF_NAMED) or a state ("the empty chart": STATE_NAMED) is not a name; any other word must not be plainly a
  // word (reserved, a pronoun, or one of UCT's lexicon words) to count with no verdict
  it.each(['daily', 'weekly', 'monthly', 'hourly', 'main', 'big', 'small', 'left', 'right', 'top', 'bottom', 'new', 'old', 'other', 'first',
    'last', 'current', 'active', 'selected', 'same', 'whole', 'empty', 'blank', 'line', 'candle', 'log', 'price', 'volume', 'all', 'one', 'both', 'ytd', 'ttm'])('"switch the %s chart to hourly" → never this question', async (w) => {
    const r = await run(ONE('NVDA'), `switch the ${w} chart to hourly`, (b) => [tf(b, 'NVDA')], { search: 'never' })
    expect(r.out).not.toMatch(ASK)
  }, 60000)
})

describe('AUDIT-1 F3: the near-ticker lookup fails (the main search answers) → asks, and is not remembered', () => {
  // the main search for "amdd" answers (no such ticker); the near-ticker search ("AMD…") errors
  const nearFails = (u, normal) => (/q=amd(?:&|$)/i.test(u) ? Promise.reject(new Error('network')) : normal())
  it('"switch the amdd chart to hourly" → asked, NVDA untouched; the next request still asks', async () => {
    const r = await run(ONE('NVDA'), 'switch the amdd chart to hourly', (b) => [tf(b, 'NVDA')], { search: nearFails, then: { say: 'switch the amdd chart to hourly please', plan: (b) => [tf(b, 'NVDA')] } })
    expect(r.out).toMatch(ASK_ANY)
    expect(r.after).toEqual(r.before)
    expect(r.again.out).toMatch(ASK_ANY)
    expect(r.again.after).toEqual(r.before)
  }, 60000)
})

describe('blind review 12-06: each guard of the rule has its own pin', () => {
  it('A2: a company name the search grounds to ONE ticker not on the board ("the apple chart" → AAPL) → THIS question, NVDA untouched', async () => {
    const r = await run(ONE('NVDA'), 'switch the apple chart to hourly', (b) => [tf(b, 'NVDA')])
    expect(r.out).toMatch(/apple isn.t on your board/)
    expect(r.after).toEqual(r.before)
  }, 60000)
  it('A8: a ticker on the CLOSED tab of a chart gets the closed-tab sentence, never this question', async () => {
    const p = setupPanel()
    const w = { id: 'c1', x: 0, y: 0, w: 24, h: 20, type: 'chart', color: 'N', opts: { tf: 'D', settings: bareSettings(), chartTabs: [{ id: 'x1', tf: 'D', color: 'B' }] } }
    const m = p.mount([w], { 'N:c1': 'NVDA', B: 'TSLA' })
    p.st.envelopes.push((b) => p.env('apply', [tf(b, 'NVDA', 'W')]))
    const out = String(await m.say('kindly flip the TSLA tab over to the weekly view') || '')
    expect(out).toMatch(/TSLA tab isn.t the open tab/)
    expect(out).not.toMatch(ASK)
    expect(m.board.state.widgets[0].opts?.tf).toBe('D')
  }, 60000)
  it('A13: every name word is searched — a second name that is a shown chart by its company ("the nvidia chart", NVDA shown) after a first that is no security → no question', async () => {
    const r = await run(ONE('NVDA'), 'add a daily tab called Big Picture to the zqzq chart and switch the nvidia chart to hourly', (b) => [tab(b, 'NVDA', 'Big Picture', 'D'), tf(b, 'NVDA')],
      { search: (u, normal) => (/q=nvidia/i.test(u) ? Promise.resolve(new Response(JSON.stringify({ results: [{ ticker: 'NVDA', name: 'NVIDIA Corporation' }] }), { status: 200, headers: { 'content-type': 'application/json' } })) : normal()) })
    expect(r.out).not.toMatch(ASK_ANY)
    expect(r.after.c1.tf).toBe('60')
  }, 60000)
})
