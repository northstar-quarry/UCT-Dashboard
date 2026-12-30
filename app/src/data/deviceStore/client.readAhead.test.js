// @vitest-environment node
// ⭐ (2026-12-30) A TYPED TEXT'S FIRST COMPLETIONS, READ A LETTER EARLY (client.readAhead, ./aheadMemory).
//   RA1 one `readMany` per timeframe, marked `ahead`; the letter that picks a name finds its copy at once, with no message, and it is
//       from then on a copy like any other (the client's cache); a name the worker holds no copy of stays unknown
//   RA2 what was read and not picked never enters the client's cache: a list's warmed neighbours keep their places
//   RA3 one ask at a time: a letter typed while one is out waits, the newest text replaces the one before it, and an answer for a
//       name the newest text no longer lists is dropped
//   RA4 nothing leaves while a read the member waits for is out (a press, a hidden chart); it leaves when that one is answered.
//       (negative) the typed text's own reads do not hold it back
//   RA5 what nobody picked is gone: AHEAD_TTL_MS after the last letter, or at once when the search closes with nothing chosen;
//       (negative) chosen: a copy the switch still asks for is there, the ask that waited is not sent
//   RA6 a name already held is not read again; at most AHEAD_KEYS_MAX copies a text
//   RA8 a copy picked seconds after it landed is as old as it is: it leaves the cache with the others of its age
//   RA7 a new build's files, and a disposed client, leave none of them; an unanswered ask is given up
//   RA9 a new build takes over while an ask is out: its answer is thrown away, for that timeframe only; the next ask is kept
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createDeviceClient } from './client'
import { AHEAD_TTL_MS, AHEAD_KEYS_MAX, AHEAD_TIMEOUT_MS } from './aheadMemory'
import { noteTypedNames, _resetReadSchedule } from './readSchedule'

const COLS = (c = 1) => ({ t: new Float64Array([1, 2]), o: new Float64Array([c, c]), h: new Float64Array([c, c]), l: new Float64Array([c, c]), c: new Float64Array([c, c]), v: new Float64Array([9, 9]), build: 'b' })
const hops = async (n = 20) => { for (let i = 0; i < n; i++) await Promise.resolve() }
function boot(opts = {}) {
  const w = { onmessage: null, onerror: null, posted: [], terminate: vi.fn(), postMessage: (m) => { w.posted.push(m) } }
  const c = createDeviceClient({ makeWorker: () => w, afterPaint: () => {}, quiet: (fn) => fn(), ...opts })
  const many = () => w.posted.filter((m) => m.op === 'readMany')
  /** answer the i-th many-read: `held` names get a copy (its close = the name's index + 1) */
  const answer = async (i, held = null) => { const m = many()[i]; w.onmessage({ data: { id: m.id, ok: true, res: m.syms.map((s, j) => (!held || held.includes(s) ? COLS(j + 1) : null)) } }); await hops() }
  return { w, c, many, answer }
}
beforeEach(() => { _resetReadSchedule(); vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe('RA the typed text\'s completions in the page\'s memory', () => {
  it('RA1 one message a timeframe; the picked name is there at once, in the cache from then on', async () => {
    const { w, c, many, answer } = boot()
    c.readAhead([{ syms: ['nvda', 'NVDL', 'NVO'], tf: '5' }, { syms: ['NVDA', 'NVDL', 'NVO'], tf: '60' }])
    expect(many().map((m) => [m.syms.join(), m.tf, m.ahead, m.urgent])).toEqual([['NVDA,NVDL,NVO', '5', true, undefined], ['NVDA,NVDL,NVO', '60', true, undefined]])
    expect(c.peekBars('NVDL', '5'), 'CONTROL: not landed yet').toBe(null)
    await answer(0, ['NVDA', 'NVDL'])
    await answer(1)
    expect([c.aheadSize(), c.cacheSize()]).toEqual([5, 0])
    const posted = w.posted.length
    const copy = c.peekBars('NVDL', '5')
    expect(copy.c[0]).toBe(2)
    await expect(c.getBars('NVDL', '5', { urgent: true })).resolves.toBe(copy)
    expect(c.peekBars('NVDL', '5'), 'the same copy, again').toBe(copy)
    expect(w.posted.length, 'a message left for a copy the page had').toBe(posted)
    expect([c.aheadSize(), c.cacheSize()]).toEqual([4, 1])
    expect(c.peekBars('NVO', '5'), 'the worker holds none').toBe(null)
  })

  it('RA2 eight names a letter push nothing out of the cache', async () => {
    const { w, c, answer } = boot({ cacheMax: 3 })
    const warm = c.warm(['AAPL', 'MSFT', 'AMD'], 'D')
    await answer(0); await warm
    c.readAhead([{ syms: ['NV1', 'NV2', 'NV3', 'NV4', 'NV5', 'NV6', 'NV7', 'NV8'], tf: 'D' }])
    await answer(1)
    expect(c.aheadSize(), 'NON-VACUITY: they landed').toBe(8)
    expect(['AAPL', 'MSFT', 'AMD'].map((s) => c.peekBars(s, 'D') != null)).toEqual([true, true, true])
    expect(w.posted.length).toBe(2)
  })

  it('RA3 one ask at a time, the newest text\'s; an answer for a text gone by is dropped', async () => {
    const { c, many, answer } = boot()
    c.readAhead([{ syms: ['NVDA', 'NVO'], tf: '5' }])
    c.readAhead([{ syms: ['NVAX'], tf: '5' }])
    c.readAhead([{ syms: ['NVDA', 'NVDL'], tf: '5' }])
    expect(many().length, 'the first is out: the others wait').toBe(1)
    await answer(0)
    expect(c.aheadSize(), 'NVO is not listed any more, NVDA is').toBe(1)
    expect(many().map((m) => m.syms.join()), 'the middle text was never asked; NVDA is held').toEqual(['NVDA,NVO', 'NVDL'])
    await answer(1)
    expect([c.peekBars('NVDA', '5') != null, c.peekBars('NVDL', '5') != null, c.peekBars('NVO', '5')]).toEqual([true, true, null])
  })

  it('RA4 nothing leaves in front of a read the member waits for; the typed text\'s own reads do not count', async () => {
    const { w, c, many } = boot()
    c.getBars('SPY', '5', { urgent: true })                       // a press, or a hidden chart
    c.readAhead([{ syms: ['NVDA', 'NVDL'], tf: '5' }])
    expect(many().length).toBe(0)
    const press = w.posted.find((m) => m.op === 'read')
    w.onmessage({ data: { id: press.id, ok: true, res: COLS() } })
    await hops()
    expect(many().length, 'the press is answered: now').toBe(1)
    // (negative) the text's top, asked in the same key
    const b = boot()
    noteTypedNames({ top: 'NVDA', others: ['NVDL', 'NVO'], ahead: null })
    b.c.getBars('NVDA', '5', { urgent: true })
    b.c.readAhead([{ syms: ['NVDL', 'NVO'], tf: '5' }])
    expect(b.many().length).toBe(1)
  })

  it('RA5 what nobody picked goes: with the time, or when the search closes with nothing chosen', async () => {
    const { c, many, answer } = boot()
    c.readAhead([{ syms: ['NVDA', 'NVDL'], tf: '5' }]); await answer(0)
    vi.advanceTimersByTime(AHEAD_TTL_MS - 100)
    expect(c.aheadSize(), 'NON-VACUITY: still there').toBe(2)
    vi.advanceTimersByTime(200)
    expect(c.aheadSize(), 'after the last letter').toBe(0)
    c.readAhead([{ syms: ['NVDA'], tf: '5' }]); await answer(1)
    c.endAhead({ chosen: false })
    expect([c.aheadSize(), c.peekBars('NVDA', '5')], 'closed on nothing').toEqual([0, null])
    // chosen: the switch may still ask for a linked chart's copy; the text that waited is not asked
    c.readAhead([{ syms: ['NVDA'], tf: '5' }]); await answer(2)
    c.readAhead([{ syms: ['NVDA', 'NVDL'], tf: '5' }])
    c.readAhead([{ syms: ['NVDA', 'NVO'], tf: '5' }])
    c.endAhead({ chosen: true })
    expect(c.peekBars('NVDA', '5')).not.toBe(null)
    await answer(3)
    expect(many().length, 'the ask that waited was sent after the choice').toBe(4)
  })

  it('RA6 a held name is not read again; a text keeps AHEAD_KEYS_MAX copies at most', async () => {
    const { c, many, answer } = boot()
    const warm = c.warm(['NVDA'], '5'); await answer(0); await warm
    c.readAhead([{ syms: ['NVDA', 'NVDL'], tf: '5' }])
    expect(many()[1].syms).toEqual(['NVDL'])
    await answer(1)
    const names = Array.from({ length: 20 }, (_, i) => `N${i}`)
    c.readAhead([{ syms: names, tf: '5' }, { syms: names, tf: '60' }, { syms: names, tf: 'D' }])
    expect(many().slice(2).map((m) => [m.tf, m.syms.length])).toEqual([['5', 20], ['60', AHEAD_KEYS_MAX - 20]])
  })

  it('RA8 a picked copy keeps its age', async () => {
    const { c, answer } = boot({ cacheTtlMs: 10_000 })
    c.readAhead([{ syms: ['NVDA'], tf: '5' }]); await answer(0)
    vi.advanceTimersByTime(4_000)
    expect(c.peekBars('NVDA', '5')).not.toBe(null)
    vi.advanceTimersByTime(5_900)
    expect(c.peekBars('NVDA', '5'), 'CONTROL: 9.9 s old').not.toBe(null)
    vi.advanceTimersByTime(200)
    expect(c.peekBars('NVDA', '5'), '10.1 s old').toBe(null)
  })

  it('RA9 an answer asked before a new build came is not kept', async () => {
    const { w, c, answer } = boot()
    c.readAhead([{ syms: ['NVDA', 'NVO'], tf: '5' }, { syms: ['NVDA', 'NVO'], tf: '60' }])
    w.onmessage({ data: { type: 'event', event: { type: 'gen', tf: '5' } } })
    await answer(0); await answer(1)
    expect([c.peekBars('NVDA', '5'), c.peekBars('NVDA', '60') != null], 'only the new build\'s timeframe').toEqual([null, true])
    c.readAhead([{ syms: ['NVDA', 'NVO'], tf: '5' }]); await answer(2)
    expect(c.peekBars('NVDA', '5'), 'asked after it').not.toBe(null)
    // the daily pack's: its week and month are cut from it (client _drop)
    c.readAhead([{ syms: ['NVDA'], tf: 'W' }])
    w.onmessage({ data: { type: 'event', event: { type: 'gen', tf: 'D' } } })
    await answer(3)
    expect(c.peekBars('NVDA', 'W')).toBe(null)
  })

  it('RA7 a new build, a disposed client: none left; an ask without an answer is given up', async () => {
    const { w, c, many, answer } = boot()
    c.readAhead([{ syms: ['NVDA'], tf: '5' }, { syms: ['NVDA'], tf: 'D' }]); await answer(0); await answer(1)
    expect(c.aheadSize()).toBe(2)
    w.onmessage({ data: { type: 'event', event: { type: 'gen', tf: '5' } } })
    expect([c.peekBars('NVDA', '5'), c.peekBars('NVDA', 'D') != null], 'only the new build\'s timeframe').toEqual([null, true])
    c.readAhead([{ syms: ['NVO'], tf: '5' }])
    c.readAhead([{ syms: ['NVAX'], tf: '5' }])
    expect(many().length, 'CONTROL: the second waits').toBe(3)
    vi.advanceTimersByTime(AHEAD_TIMEOUT_MS + 10); await hops()
    expect(many()[3].syms).toEqual(['NVAX'])
    await answer(3)
    expect(c.aheadSize()).toBe(1)
    c.dispose()
    expect(c.aheadSize()).toBe(0)
  })
})
