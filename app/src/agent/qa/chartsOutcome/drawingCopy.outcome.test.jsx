// D2 (Charts gap list #2): COPY a drawing to ANOTHER chart — Ctrl+C on one chart, Ctrl+V on another
// (ChartDrawingOverlay's copy / paste), as drawing.duplicateTo. Asserted on the REAL drawings store through the real panel;
// only the model is scripted (outcomeHarness.jsx). The destination is the target (named, clicked or asked); the source a
// specific drawing; the PR4-style verifier reader (drawingOps.verifyCopy) reads both back.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import * as store from '../../../components/chart/drawingsStore'
import { open, outcomeSuite, afterEachOutcome, QUAD, chart, drawingsOf, waitFor, proposalsNow } from './outcomeHarness'
import { verifyCopy, copyBody } from '../../capabilities/drawingOps'

vi.mock('../../../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
await outcomeSuite()
afterEach(afterEachOutcome)
const SYMS = { 'N:tl': 'SPY', 'N:tr': 'QQQ', 'N:bl': 'NVDA', 'N:br': 'AMD' }
beforeEach(() => { for (const s of Object.values(SYMS)) store.clearAll(s) })

const peek = (s) => store.peekDrawings(s)
let said = 0
const quad = (o = {}) => {
  const m = open(QUAD(), SYMS, { extra: { drawings: true }, selected: 'bl', ...o })
  const say = m.say
  return { ...m, say: (text, plan, opts) => (plan ? say(`${text} [turn ${++said}]`, plan, opts) : say(text)) }
}
const ref = (c, s) => drawingsOf(c, s).ref
const TREND = (c, s = 'NVDA', p = 100) => [{ action: 'drawing.addTrendline', target: ref(c, s), args: { from: { date: '2026-10-01', price: p }, to: { date: '2026-10-20', price: p + 20 }, color: 'red', style: 'dashed' } }]
const COPY = (c, { to = 'AMD', from = 'NVDA', drawing = null, kind = 'trendline' } = {}) =>
  [{ action: 'drawing.duplicateTo', target: ref(c, to), args: { from: ref(c, from), drawing, kind } }]
const strip = (d) => { const rest = { ...d }; delete rest.id; return rest }

describe('D2 copy a drawing to another chart', () => {
  it('copy the NVDA trendline to AMD: the same drawing, same points, unlocked, on AMD; NVDA unchanged; Undo removes only the copy', async () => {
    const m = quad()
    await m.say('draw a trendline on nvda', (c) => TREND(c))
    await waitFor(() => expect(peek('NVDA')).toHaveLength(1))
    store.updateDrawing('NVDA', peek('NVDA')[0].id, { locked: true })
    const src = peek('NVDA')
    await m.say('copy the trendline to the AMD chart', (c) => COPY(c))
    await waitFor(() => expect(peek('AMD')).toHaveLength(1))
    expect(strip(peek('AMD')[0])).toEqual({ ...strip(src[0]), locked: false })
    expect(peek('NVDA')).toEqual(src)
    for (const s of ['SPY', 'QQQ']) expect(peek(s)).toEqual([])
    expect(m.lastReceipt().textContent).toMatch(/Copied the trendline from .* to AMD/)
    expect(m.pending()).toBe(0)
    await m.say('undo')
    await waitFor(() => expect(peek('AMD')).toEqual([]))
    expect(peek('NVDA')).toEqual(src)
  })

  it('an AMBIGUOUS source (two trendlines on NVDA, the kind named) asks which one; nothing is written', async () => {
    const m = quad()
    await m.say('trendline on nvda', (c) => TREND(c, 'NVDA', 100))
    await m.say('another trendline on nvda', (c) => TREND(c, 'NVDA', 150))
    await waitFor(() => expect(peek('NVDA')).toHaveLength(2))
    const src = peek('NVDA')
    const reply = await m.say('copy the trendline to the AMD chart', (c) => COPY(c))
    expect(reply).toMatch(/2 trendlines — which one should I copy\?/)
    expect(peek('AMD')).toEqual([])
    expect(peek('NVDA')).toEqual(src)
    expect(proposalsNow()).toHaveLength(0)
  })

  it('an UNNAMED destination (four charts, the words name none) is asked, never guessed; nothing is written', async () => {
    const m = quad()
    await m.say('trendline on nvda', (c) => TREND(c))
    await waitFor(() => expect(peek('NVDA')).toHaveLength(1))
    const reply = await m.say('copy that trendline to another chart', (c) => COPY(c))
    expect(reply).toMatch(/Which chart|which chart/)
    for (const s of ['SPY', 'QQQ', 'AMD']) expect(peek(s)).toEqual([])
  })

  it('refused: copying onto the SAME chart (that is Duplicate), and a missing drawing id', async () => {
    const m = quad()
    await m.say('trendline on nvda', (c) => TREND(c))
    await waitFor(() => expect(peek('NVDA')).toHaveLength(1))
    expect(await m.say('copy it to the nvda chart', (c) => COPY(c, { to: 'NVDA' }))).toMatch(/already on NVDA/)
    expect(await m.say('copy drawing zz to the AMD chart', (c) => COPY(c, { drawing: 'zz', kind: null }))).toMatch(/no drawing “zz” on NVDA/)
    expect(peek('NVDA')).toHaveLength(1)
    expect(peek('AMD')).toEqual([])
  })
})

describe('D2 AUDIT-2 rails: what the copy must refuse', () => {
  it('P1: TWO NVDA charts — a copy between them is REFUSED (one symbol, one drawings store: it would draw the line twice)', async () => {
    store.clearAll('NVDA')
    const m = open([chart('l', 0, 0, 12, 20), chart('r', 12, 0, 12, 20)], { 'N:l': 'NVDA', 'N:r': 'NVDA' }, { extra: { drawings: true }, selected: 'l' })
    await m.say('draw a trendline on nvda [P1 a]', (c) => TREND(c))
    await waitFor(() => expect(peek('NVDA')).toHaveLength(1))
    const src = peek('NVDA')
    const reply = await m.say('copy the trendline to the other nvda chart [P1 b]', (c) => COPY(c, { to: 'NVDA', from: 'NVDA' }))
    expect(reply).toMatch(/already on NVDA/)
    expect(peek('NVDA')).toEqual(src)
    expect(proposalsNow()).toHaveLength(0)
    expect(m.pending()).toBe(0)
  })

  it('P3: a HIDDEN source drawing addressed by its id is REFUSED; nothing is written on either chart', async () => {
    const m = quad()
    await m.say('draw a trendline on nvda', (c) => TREND(c))
    await waitFor(() => expect(peek('NVDA')).toHaveLength(1))
    const id = peek('NVDA')[0].id
    store.updateDrawing('NVDA', id, { hidden: true })
    await waitFor(() => expect(peek('NVDA')[0].hidden).toBe(true))
    const src = peek('NVDA')
    const reply = await m.say(`copy drawing ${id} to the AMD chart`, (c) => COPY(c, { drawing: id, kind: null }))
    expect(reply).toMatch(/hidden — show it first, then copy it/)
    expect(peek('AMD')).toEqual([])
    expect(peek('NVDA')).toEqual(src)
    expect(proposalsNow()).toHaveLength(0)
  })
})

describe('D2 the verifier reader: the copy landed on the destination and the source is unchanged', () => {
  const host = (entries) => ({ drawings: { read: (r) => entries[r] || null } })
  const D = { id: 'd1', type: 'trendline', points: [{ time: 1, price: 100 }, { time: 2, price: 120 }], color: 'red', locked: true }
  const added = { id: 'c1', body: copyBody(D) }
  const ok = { NVDA: { symbol: 'NVDA', drawings: [D] }, AMD: { symbol: 'AMD', drawings: [{ ...added.body, id: 'c1' }] }, QQQ: { symbol: 'QQQ', drawings: [] } }
  it('the right copy on the right chart, the source as it was: ok', () => {
    expect(verifyCopy(host(ok), { source: 'NVDA', dest: 'AMD', sourceBefore: [D], added })).toEqual({ ok: true, why: null })
  })
  it('a copy that landed on the WRONG chart fails (the destination holds nothing)', () => {
    const wrong = { ...ok, AMD: { symbol: 'AMD', drawings: [] }, QQQ: { symbol: 'QQQ', drawings: [{ ...added.body, id: 'c1' }] } }
    expect(verifyCopy(host(wrong), { source: 'NVDA', dest: 'AMD', sourceBefore: [D], added })).toMatchObject({ ok: false, why: 'the copy is not on AMD' })
  })
  it('a changed source fails, and so do a moved copy and an unreadable destination', () => {
    expect(verifyCopy(host({ ...ok, NVDA: { symbol: 'NVDA', drawings: [] } }), { source: 'NVDA', dest: 'AMD', sourceBefore: [D], added }).ok).toBe(false)
    const moved = { ...ok, AMD: { symbol: 'AMD', drawings: [{ ...added.body, id: 'c1', points: [{ time: 1, price: 101 }, { time: 2, price: 120 }] }] } }
    expect(verifyCopy(host(moved), { source: 'NVDA', dest: 'AMD', sourceBefore: [D], added }).ok).toBe(false)
    expect(verifyCopy(host({ NVDA: ok.NVDA }), { source: 'NVDA', dest: 'AMD', sourceBefore: [D], added }).ok).toBe(false)
  })
})
