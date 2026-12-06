// bd10 (scorecard 12-06; C:/w/SCORECARD/ROOTCAUSE-bd10-wa5.md): "add a weekly tab called Big Picture to the NVDA chart and switch
// the AMD chart to hourly" asked "which chart" — with no click, the deixis screen read the WHOLE sentence and took its first
// "the X chart" as the one referent of every op. Joint AUDIT ruling (T3): a compound request whose every change-clause names
// exactly ONE board chart by a ticker shown on exactly one chart — no position, pronoun, set or exclusion words — is read per
// clause; the plan stands only when its ops map 1:1 onto the clauses, each on its clause's chart. Anything else keeps master's
// behaviour, and a plan that aims a clause's change at a chart the clause does not name asks.
// Through the REAL Agent panel; the model is scripted; fixture tickers only, no market data.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { cleanup } from '@testing-library/react'
import { registerBuiltins } from './builtins'
import { setupPanel, bareSettings } from './testing/panelHarness'
vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
registerBuiltins()
afterEach(() => { vi.restoreAllMocks(); cleanup(); document.body.innerHTML = '' })

const W = (id, x, y, w, h) => ({ id, x, y, w, h, type: 'chart', color: 'N', opts: { tf: 'D', settings: bareSettings() } })
const PAIR = (syms) => ({ widgets: [W('c1', 0, 0, 12, 20), W('c2', 12, 0, 12, 20)], syms })
const QUAD = (syms) => ({ widgets: [W('c1', 0, 0, 12, 10), W('c2', 12, 0, 12, 10), W('c3', 0, 10, 12, 10), W('c4', 12, 10, 12, 10)], syms })
const TRIO = (syms) => ({ widgets: [W('c1', 0, 0, 8, 20), W('c2', 8, 0, 8, 20), W('c3', 16, 0, 8, 20)], syms })

const boardRef = (b) => b.context.board?.[0]?.ref
const cref = (b, S) => (b.context.charts || []).find(c => c.symbol === S)?.ref
const wid = (b, S) => { const c = (b.context.charts || []).find(x => x.symbol === S); return (b.context.board?.[0]?.widgets || []).filter(w => w.type === 'chart').find(w => w.position === c?.position)?.id }
const tab = (b, S, t = 'W', name = 'Big Picture') => ({ action: 'chart.addTab', target: boardRef(b), args: { widget: wid(b, S), timeframe: t, name } })
const tf = (b, S, t) => ({ action: 'chart.setTimeframe', target: cref(b, S), args: { timeframe: t } })

const ASK = /Which chart|Did you mean/
const state = (m) => Object.fromEntries(m.board.state.widgets.filter(w => w.type === 'chart').map(w => [w.id,
  { sym: m.board.state.groupSyms[`N:${w.id}`], tf: w.opts?.tf || null, tabs: (w.opts?.chartTabs || []).map(t => `${t.name}:${t.tf}`) }]))

async function run(board, say, plan) {
  const p = setupPanel()
  const m = p.mount(board.widgets, Object.fromEntries(board.widgets.map((w, i) => [`N:${w.id}`, board.syms[i]])))
  const before = state(m)
  let planned = null
  p.st.envelopes.push((b) => { planned = plan(b); return p.env('apply', planned) })
  const out = String(await m.say(say) || '')
  expect(p.turns(), 'the plan is the model plan (never the instant path)').toBe(1)
  return { out, before, after: state(m), planned, turns: p.turns() }
}
const idOf = (board, S) => board.widgets[board.syms.indexOf(S)].id

const TAB_A = 'add a weekly tab called Big Picture to the NVDA chart and switch the AMD chart to hourly'
const TAB_B = 'switch the AMD chart to hourly and add a weekly tab called Big Picture to the NVDA chart'
// two board ops (chart.addTab targets the board entry; its `widget` names the chart)
const TF_A = 'add a weekly tab called Big Picture to the NVDA chart and a daily tab called Swing to the AMD chart'
const TF_B = 'add a daily tab called Swing to the AMD chart and a weekly tab called Big Picture to the NVDA chart'
const tabs2 = (b, nv = 'NVDA', am = 'AMD') => [tab(b, nv), tab(b, am, 'D', 'Swing')]

describe('bd10 parity: each clause names one chart by its ticker — both clause orders, 2- and 4-chart boards', () => {
  for (const [bname, board] of [['2 charts', PAIR(['NVDA', 'AMD'])], ['4 charts', QUAD(['SPY', 'NVDA', 'QQQ', 'AMD'])]]) {
    it.each([['tab + timeframe, NVDA clause first', TAB_A], ['tab + timeframe, AMD clause first', TAB_B]])(`${bname}: %s → both land, nothing asked`, async (_n, say) => {
      const { out, before, after } = await run(board, say, (b) => [tab(b, 'NVDA'), tf(b, 'AMD', '60')])
      expect(out).not.toMatch(ASK)
      expect(after[idOf(board, 'NVDA')].tabs).toContain('Big Picture:W')
      expect(after[idOf(board, 'AMD')].tf).toBe('60')
      for (const s of board.syms.filter(x => x !== 'NVDA' && x !== 'AMD')) expect(after[idOf(board, s)]).toEqual(before[idOf(board, s)])
    }, 60000)
    it.each([['NVDA clause first', TF_A], ['AMD clause first', TF_B]])(`${bname}: two tabs, %s → both land, nothing asked`, async (_n, say) => {
      const { out, before, after } = await run(board, say, (b) => tabs2(b))
      expect(out).not.toMatch(ASK)
      expect(after[idOf(board, 'NVDA')].tabs).toEqual(['Big Picture:W'])
      expect(after[idOf(board, 'AMD')].tabs).toEqual(['Swing:D'])
      for (const s of board.syms.filter(x => x !== 'NVDA' && x !== 'AMD')) expect(after[idOf(board, s)]).toEqual(before[idOf(board, s)])
    }, 60000)
  }
})

describe('bd10 ask controls: nothing changes, the member is asked', () => {
  const unchanged = (r) => expect(r.after).toEqual(r.before)
  for (const [bname, board] of [['2 charts', PAIR(['NVDA', 'AMD'])], ['4 charts', QUAD(['SPY', 'NVDA', 'QQQ', 'AMD'])]]) {
    it.each([['NVDA clause first', TAB_A], ['AMD clause first', TAB_B]])(`${bname}: a clause names AMD, but the plan aims that change at NVDA (%s)`, async (_n, say) => {
      const r = await run(board, say, (b) => [tab(b, 'NVDA'), tf(b, 'NVDA', '60')])
      expect(r.out).toMatch(ASK)
      unchanged(r)
    }, 60000)
    it.each([['NVDA clause first', TF_A], ['AMD clause first', TF_B]])(`${bname}: the two tabs swapped onto the wrong charts (%s)`, async (_n, say) => {
      const r = await run(board, say, (b) => tabs2(b, 'AMD', 'NVDA'))
      expect(r.out).toMatch(ASK)
      unchanged(r)
    }, 60000)
  }
  it('4 charts: the plan changes a chart no clause names (SPY)', async () => {
    const board = QUAD(['SPY', 'NVDA', 'QQQ', 'AMD'])
    const r = await run(board, TF_A, (b) => tabs2(b, 'NVDA', 'SPY'))
    expect(r.out).toMatch(ASK)
    unchanged(r)
  }, 60000)
  it('a duplicate-symbol board (NVDA on two charts) asks', async () => {
    const board = TRIO(['NVDA', 'NVDA', 'AMD'])
    const r = await run(board, TAB_A, (b) => [tab(b, 'NVDA'), tf(b, 'AMD', '60')])
    expect(r.out).toMatch(ASK)
    unchanged(r)
  }, 60000)
  it.each([
    ['a pronoun ("it")', 'add a weekly tab called Big Picture to the NVDA chart and switch it to hourly'],
    ['"the other one"', 'add a weekly tab called Big Picture to the NVDA chart and switch the other one to hourly'],
    ['an exclusion ("except")', 'add a weekly tab called Big Picture to the NVDA chart and switch every chart except the SPY chart to hourly'],
  ])('%s in a clause keeps master\'s behaviour: asked', async (_n, say) => {
    const board = QUAD(['SPY', 'NVDA', 'QQQ', 'AMD'])
    const r = await run(board, say, (b) => [tab(b, 'NVDA'), tf(b, 'AMD', '60')])
    expect(r.out).toMatch(ASK)
    unchanged(r)
  }, 60000)
})
