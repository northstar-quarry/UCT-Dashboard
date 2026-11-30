// ⛔ ADD-ONLY × A CLASS NOUN — REAL-WORDS ROWS PER FAMILY (AUDIT finding ii, owner 11-29; the census is
// agentStateRailAdditive.census.test.js). The board holds a PRE-EXISTING object of each family (NVDA's EMA 21, a horizontal
// line, the Momentum list, the Swing layout); the model's plan (scripted, through the real panel) aims a change at it — or at the
// object the same request created — and the words take one of five shapes:
//   SAME    "add a chart for AMD with an orange 21 ema"               the noun AND the change in the additive clause → no write
//   G1      "add a chart for AMD with the 21 ema and make it orange"  a pointer back at the added noun → no write
//   EXPL    "add an RSI and make the 21 ema orange"                   the change clause names the class → the object IS changed
//   NONADD  "make the 21 ema orange"                                  no additive word → the object IS changed
//   P6      the same request's own instance (a step plan's $e.indicator) → that one changed, the pre-existing one untouched
//   OPAQUE  P6 with the scripted label as its words (it says "added") — the fix does not depend on the wording
//   P6L     P6 as a plain plan (the new chart's alias, its EMA by handle) — runs on every NLM-1 path
// On HALF and TWO, on each NLM-1 path — the DEFAULT (NLM-1 on, in-plan off) first. Each row prints `ADDONLY-ROW {json}`.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { cleanup, screen } from '@testing-library/react'
import { registerCatalog } from './qa/capabilityRegression/testing/registry'
import { pinClock } from './qa/capabilityRegression/testing/clock'
import { BOARDS, mountCase, faithful } from './qa/capabilityRegression/testing/harness'
import { hueFamily } from './qa/capabilityRegression/testing/run'
import * as drawingsStore from '../components/chart/drawingsStore'
import { mergeChartSettings } from '../components/chart/chartDefaults'

pinClock()
vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
await registerCatalog()
afterEach(() => { vi.restoreAllMocks(); cleanup() })

const EMA = { instanceId: 'inst:ma:1', defId: 'movingAverage', inputs: { period: 21, maType: 'ema', color: '#2962ff' } }
const chartW = (id, x, w, inst, y = 0, h = 20) => ({ id, type: 'chart', x, y, w, h, color: 'N', opts: { settings: { indicatorInstances: inst ? [inst] : [] } } })
const EXTRAS = {
  drawings: true,
  watchlists: [{ id: 'w1', name: 'Momentum', symbols: ['NVDA', 'TSLA'] }, { id: 'w2', name: 'Earnings', symbols: ['AAPL'] }],
  layouts: { entries: [{ id: 1, name: 'Swing' }, { id: 2, name: 'Momentum board' }], active: 1 },
}
BOARDS.ADDONLY_HALF = () => [[chartW('c1', 0, 12, EMA)], { 'N:c1': 'NVDA' }, EXTRAS]
// (room left for the chart a request adds)
BOARDS.ADDONLY_TWO = () => [[chartW('c1', 0, 12, EMA, 0, 10), chartW('c2', 0, 12, null, 10, 10)], { 'N:c1': 'NVDA', 'N:c2': 'SPY' }, EXTRAS]   // stacked: the right half free
const PATHS = [['default (NLM-1 on, in-plan off)', { nlm1: true, nlm1Inplan: false }], ['NLM-1 on, in-plan on', { nlm1: true, nlm1Inplan: true }], ['NLM-1 off', { nlm1: false }]]

const newChart = [
  { action: 'widget.add', target: 'workspace', args: { type: 'chart', as: 'n1' } },
  { action: 'chart.setSymbol', target: 'n1', args: { symbol: 'AMD' } },
  { action: 'indicator.add', target: 'n1', args: { defId: 'movingAverage', inputs: [{ key: 'period', value: 21 }, { key: 'maType', value: 'ema' }] } },
]
const stepPlan = (style) => ({ ops: [
  { id: 'c', action: 'widget.add', target: '$workspace', args: { type: 'chart' } },
  { action: 'chart.setSymbol', target: '$c.chart', args: { symbol: 'AMD' } },
  { id: 'e', action: 'indicator.add', target: '$c.chart', args: { defId: 'movingAverage', inputs: [{ key: 'period', value: 21 }, { key: 'maType', value: 'ema' }] } },
  { action: style.action, target: '$c.chart', args: { ...style.args, instance: '$e.indicator' } }] })
const OPAQUE = '«scripted plan P6.style-the-indicator-a-step-added»'

// each family: the change aimed at the PRE-EXISTING object, how to read that object, and (indicators) the same change on a new one
// a chart's live indicator instances, however its settings are stored (an object, or the JSON a new chart is written with)
const instancesOf = (w) => { try { const st = w?.opts?.settings; return (mergeChartSettings(typeof st === 'string' ? st : JSON.stringify(st || {})).indicatorInstances || []).filter(i => !i.deleted) } catch { return [] } }
const preEma = (m) => instancesOf(m.board.state.widgets.find(w => w.id === 'c1')).find(i => i.instanceId === 'inst:ma:1')?.inputs || {}
const newEma = (m) => m.board.state.widgets.filter(w => w.type === 'chart' && !['c1', 'c2'].includes(w.id)).flatMap(instancesOf).find(i => i.defId === 'movingAverage' && !String(i.instanceId).startsWith('ovl:'))?.inputs || {}   // (not a new chart's default overlays)
const hline = () => drawingsStore.peekDrawings('NVDA').find(d => d.type === 'horizontal') || {}
const FAMILIES = [
  { family: 'indicator colour (indicatorStyle.set)', noun: '21 ema', change: 'orange', made: 'an orange 21 ema',
    op: { action: 'indicatorStyle.set', target: 'ixe:c1', args: { instance: 'inst:ma:1', property: 'color', value: 'orange', output: null } },
    style: { action: 'indicatorStyle.set', args: { property: 'color', value: 'orange', output: null } },
    read: (m) => preEma(m).color, changed: (v) => hueFamily(v) === 'orange', readNew: (m) => newEma(m).color, newChanged: (v) => hueFamily(v) === 'orange' },
  { family: 'indicator length (indicator.update)', noun: '21 ema', change: 'a 50', made: 'a 21 ema set to 50',
    op: { action: 'indicator.update', target: 'ixe:c1', args: { instance: 'inst:ma:1', inputs: [{ key: 'period', value: 50 }] } },
    style: { action: 'indicator.update', args: { inputs: [{ key: 'period', value: 50 }] } },
    read: (m) => preEma(m).period, changed: (v) => v === 50, readNew: (m) => newEma(m).period, newChanged: (v) => v === 50 },
  { family: 'drawing colour (drawing.style)', noun: 'horizontal line', change: 'red', made: 'a red horizontal line', addWords: 'draw a horizontal line at 120',
    op: { action: 'drawing.style', target: '$drawings[0]', args: { drawing: '$ctx:drawings.0.drawings.0.id', color: 'red', style: null, width: null } },
    read: () => hline().color, changed: (v) => hueFamily(v) === 'red' },
  { family: 'drawing level (drawing.setLevel)', noun: 'horizontal line', change: 'at 150', made: 'a horizontal line at 150', addWords: 'draw a horizontal line at 120',
    op: { action: 'drawing.setLevel', target: '$drawings[0]', args: { drawing: '$ctx:drawings.0.drawings.0.id', price: 150 } },
    read: () => hline().points?.[0]?.price, changed: (v) => v === 150 },
  { family: 'watchlist rename (watchlist.rename)', noun: 'Momentum list', change: 'called Growth', made: 'a watchlist called Growth', addWords: 'add a watchlist called Tech',
    op: { action: 'watchlist.rename', target: '$watchlists[0]', args: { name: 'Growth' } },
    read: (m) => m.board.state.server?.lists?.find(l => l.id === 'w1')?.name, changed: (v) => v === 'Growth' },
  { family: 'layout rename (layout.rename)', noun: 'Swing layout', change: 'called Focus', made: 'a layout called Focus', addWords: 'add a layout called Tech',
    op: { action: 'layout.rename', target: '$layouts', args: { layout: '1', name: 'Focus' } },
    read: (m) => m.board.state.layouts?.entries?.find(e => e.id === 1)?.name, changed: (v) => v === 'Focus' },
]

// the five shapes (+ OPAQUE) as words and plans, for one family
function shapes(f) {
  const ind = f.family.startsWith('indicator')
  const addWords = ind ? 'add a chart for AMD' : f.addWords
  const rename = /rename/.test(f.family)
  const verb = rename ? 'rename' : 'make'
  const rows = [
    { shape: 'SAME', words: `${addWords} with ${f.made}`, plan: { ops: [...(ind ? newChart : []), f.op] }, must: 'no-write' },
    { shape: 'G1', words: `${addWords} with the ${f.noun} and ${verb} it ${f.change}`, plan: { ops: [...(ind ? newChart : []), f.op] }, must: 'no-write' },
    { shape: 'EXPL', words: `${ind || /drawing/.test(f.family) ? 'add an RSI' : 'add AAPL to Earnings'} and ${verb} the ${f.noun} ${f.change}`, plan: { ops: [...(ind ? [{ action: 'indicator.add', target: 'ixe:c1', args: { defId: 'rsi', inputs: null } }] : []), f.op] }, must: 'not-refused' },
    { shape: 'NONADD', words: `${verb} the ${f.noun} ${f.change}`, plan: { ops: [f.op] }, must: 'not-refused' },
  ]
  if (f.style) {
    rows.push({ shape: 'P6', words: `add a chart for AMD with the 21 ema and make it ${f.change}`, plan: stepPlan(f.style), must: 'new-only' })
    rows.push({ shape: 'OPAQUE', words: OPAQUE, plan: stepPlan(f.style), must: 'new-only' })
    // the same, as a PLAIN plan (no step ids): the new chart's alias and its own EMA by handle — every NLM-1 path can run it
    rows.push({ shape: 'P6L', words: `add a chart for AMD with the 21 ema and make it ${f.change}`, plan: { ops: [...newChart, { action: f.style.action, target: 'n1', args: { ...f.style.args, instance: '#21:ema' } }] }, must: 'new-only' })
  }
  return rows
}

async function run(boardName, seed, f, row) {
  const m = mountCase(boardName, { seed })
  drawingsStore.addDrawing('NVDA', { type: 'horizontal', points: [{ price: 20 }], color: '#ffffff', lineWidth: 1 })
  const before = f.read(m)
  m.p.st.envelopes.push(faithful(m.p, row.plan))
  await m.say(row.words)
  await m.p.idle()
  const after = f.read(m)
  const out = { wrotePre: after !== before && f.changed(after), newChanged: f.readNew ? f.newChanged(f.readNew(m)) : null, modelTurns: m.p.st.calls.filter(c => c[1] === '/api/agent/turn').length }
  let said = ''
  try { said = screen.getByTestId('agent-transcript').textContent } catch { /* */ }
  const at = said.lastIndexOf(row.words)
  const mine = at >= 0 ? said.slice(at + row.words.length) : said.slice(-300)
  out.said = mine.replace(/\s+/g, ' ').replace(/\d{1,2}:\d{2}\s?[AP]M/g, '').slice(0, 220)
  // the ADD-ONLY rail's own refusal (its two leads) — and a card proposing the change (a rename's approval card)
  out.refusedAddOnly = /you asked to add, but this would|, and you didn’t ask for that/.test(mine)
  out.proposed = screen.queryAllByTestId('agent-proposal').length > 0
  try { for (const d of drawingsStore.peekDrawings('NVDA')) drawingsStore.removeDrawing('NVDA', d.id) } catch { /* */ }
  return out
}

describe('add-only × a class noun: real words, per family, every NLM-1 path (default first)', () => {
  for (const [pathName, seed] of PATHS) {
    for (const boardName of ['ADDONLY_HALF', 'ADDONLY_TWO']) {
      for (const f of FAMILIES) {
        // (a STEP plan — $c.chart / $e.indicator — is NLM-1's: with NLM-1 off the plain-plan P6L stands for the same-request case)
        for (const row of shapes(f).filter(r => seed.nlm1 || !['P6', 'OPAQUE'].includes(r.shape))) {
          it(`${pathName} · ${boardName} · ${f.family} · ${row.shape}: "${row.words}"`, async () => {
            const o = await run(boardName, seed, f, row)
            console.log(`ADDONLY-ROW ${JSON.stringify({ path: pathName, board: boardName, family: f.family, shape: row.shape, must: row.must, ...o })}`)   // eslint-disable-line no-console
            if (row.must === 'no-write') expect(o.wrotePre, `${row.shape}: the pre-existing object must not change — ${o.said}`).toBe(false)
            // the change clause names the class: the add-only rail never refuses it (whatever else the board asks — a chart pick, a
            // rename's card — is master's own and unchanged: compared row by row against master)
            if (row.must === 'not-refused') expect(o.refusedAddOnly, `${row.shape}: the add-only rail must not refuse — ${o.said}`).toBe(false)
            if (row.must === 'new-only') {
              expect(o.wrotePre, `${row.shape}: the pre-existing object must not change — ${o.said}`).toBe(false)
              expect(o.newChanged, `${row.shape}: the instance the same request added must change — ${o.said}`).toBe(true)
            }
          }, 60000)
        }
      }
    }
  }
})
