// (2027-01-02) The look at the finished chart: what follows from each answer, when the chart may be pictured, and the wire.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LOOKING_LINE, MENDING_LINE, chartElement, printsLicensedText, runLook, seeChart } from './chartLook'
import { LOOK_ENDPOINT, askLook, lookBody } from '../authoring/lookClient'
import { converseBody, scriptRefusalBlock } from '../authoring/converseClient'

const FAULT = { kind: 'missing', ask: 'a strip', picture: 'every second day is empty', cause: 'markers', fix: 'a histogram', sure: 80 }
const IMAGE = { media_type: 'image/webp', data: 'AAAA', missing: [] }
const JOB = { source: 'one', reply: 'It reads 5.', message: 'a strip', turns: [], chart: { sym: 'SPY', tf: 'D' }, followUp: false }
const deps = (answers, more = {}) => {
  const list = [...answers]
  return { see: vi.fn(async () => IMAGE), ask: vi.fn(async () => list.shift() ?? null), show: vi.fn(), correct: vi.fn(), putBack: vi.fn(), stage: vi.fn(),
    mend: vi.fn(async () => ({ source: 'two', entry: { said: 'Fixed.' } })), ...more }
}
const clean = { repair: [], reply: null, keep: false }
afterEach(() => { document.body.innerHTML = '' })

describe('what follows from a look', () => {
  it('a clean chart changes nothing and says nothing more', async () => {
    const d = deps([clean])
    expect(await runLook(JOB, d)).toBe('clean')
    for (const f of [d.show, d.correct, d.putBack, d.mend]) expect(f).not.toHaveBeenCalled()
    expect(d.stage.mock.calls).toEqual([[LOOKING_LINE], [null]])
  })
  it('words that are not true are corrected, and nothing is rebuilt', async () => {
    const d = deps([{ ...clean, reply: 'It reads 7.' }])
    expect(await runLook(JOB, d)).toBe('reply')
    expect(d.correct).toHaveBeenCalledWith('one', 'It reads 7.')
    expect(d.mend).not.toHaveBeenCalled()
  })
  it('⭐ a fault gets ONE repair, which is drawn and looked at, and kept when that look is clean', async () => {
    const d = deps([{ ...clean, repair: [FAULT] }, { ...clean, keep: true }])
    expect(await runLook(JOB, d)).toBe('fixed')
    expect(d.mend).toHaveBeenCalledTimes(1)
    expect(d.show).toHaveBeenCalledWith({ said: 'Fixed.' })
    expect(d.see.mock.calls).toEqual([['one'], ['two']])
    expect(d.ask.mock.calls[1][0]).toMatchObject({ source: 'two', reply: 'Fixed.', after: [FAULT] })
    expect(d.putBack).not.toHaveBeenCalled()
    expect(d.stage.mock.calls.map((c) => c[0])).toEqual([LOOKING_LINE, MENDING_LINE, LOOKING_LINE, null])
  })
  it.each([['it is no better', [{ repair: [], reply: null, keep: false }], {}], ['the second look failed', [null], {}],
    ['the repaired chart could not be pictured', [], { see: vi.fn().mockResolvedValueOnce(IMAGE).mockResolvedValueOnce(null) }]])(
    '⛔ the first version is put back when %s', async (_name, second, more) => {
      const d = deps([{ ...clean, repair: [FAULT] }, ...second], more)
      expect(await runLook(JOB, d)).toBe('put_back')
      expect(d.show).toHaveBeenCalledTimes(1)
      expect(d.putBack).toHaveBeenCalledTimes(1)
      expect(d.mend).toHaveBeenCalledTimes(1)
    })
  it('a repair that could not be made, or changed nothing, leaves the chart as it is', async () => {
    for (const mend of [async () => null, async () => ({ source: 'one', entry: { said: 'x' } })]) {
      const d = deps([{ ...clean, repair: [FAULT] }], { mend })
      expect(await runLook(JOB, d)).toBe('not_mended')
      expect(d.show).not.toHaveBeenCalled()
    }
  })
  it('⛔ a member who moved on is never overtaken, at any step', async () => {
    for (let stop = 1; stop <= 5; stop += 1) {
      let n = 0
      const d = deps([{ ...clean, repair: [FAULT] }, clean], { live: () => { n += 1; return n < stop } })
      expect(await runLook(JOB, d)).toBe('ended')
      expect(d.putBack).not.toHaveBeenCalled()
      expect(d.show).toHaveBeenCalledTimes(stop > 3 ? 1 : 0)
      expect(d.stage).toHaveBeenLastCalledWith(null)
    }
  })
  it('no picture, or no answer: nothing changes', async () => {
    expect(await runLook(JOB, deps([], { see: async () => null }))).toBe('unseen')
    expect(await runLook(JOB, deps([null]))).toBe('unseen')
  })
})

describe('the picture', () => {
  const chart = (attrs = '', inside = '', box = { width: 900, height: 600 }) => {
    document.body.innerHTML = `<div id="page"><div id="chart" ${attrs}><div data-guide="chart.plot" id="plot"></div>${inside}</div></div>`
    const el = document.getElementById('chart')
    el.getBoundingClientRect = () => ({ top: 0, left: 0, ...box })
    return el
  }
  const wait = { EVERY_MS: 1, STILL_MS: 3, MOST_MS: 200, MIN_WIDTH: 360 }
  const seeIt = (more) => seeChart({ source: 's', anchorOf: () => document.getElementById('plot'), readNotes: async () => ({ pending: false, notes: ['No data for X.'] }),
    shoot: vi.fn(async () => ({ ok: true, type: 'image/webp', blob: new Blob(['abc']) })), wait, hidden: () => false, ...more })

  it('is of the chart alone, from the plot or from anything that holds it', () => {
    const el = chart()
    expect(chartElement(document.getElementById('plot'))).toBe(el)
    expect(chartElement(document.getElementById('page'))).toBe(el)
  })
  it('⛔ a chart with the member\'s trades, a position or anything private on or around it is not pictured', () => {
    for (const a of ['data-report-amounts', 'data-private-chart']) { chart(a); expect(chartElement(document.getElementById('plot'))).toBe(null) }
    chart('', '<div data-report-private></div>')
    expect(chartElement(document.getElementById('plot'))).toBe(null)
    chart(); document.getElementById('page').setAttribute('data-private', '')
    expect(chartElement(document.getElementById('plot'))).toBe(null)
  })
  it('a chart too small to read, and no chart at all, are not pictured', () => {
    chart('', '', { width: 200, height: 600 })
    expect(chartElement(document.getElementById('plot'))).toBe(null)
    expect(chartElement(null)).toBe(null)
  })
  it('⭐ waits until the program is drawn, then asks for that one element with the amounts hidden', async () => {
    const el = chart()
    const shoot = vi.fn(async () => ({ ok: true, type: 'image/webp', blob: new Blob(['abc']) }))
    const readNotes = vi.fn().mockResolvedValueOnce({ pending: true, notes: [] }).mockResolvedValue({ pending: false, notes: ['No data for X.'] })
    expect(await seeIt({ shoot, readNotes })).toEqual({ media_type: 'image/webp', data: btoa('abc'), missing: ['No data for X.'] })
    expect(shoot).toHaveBeenCalledTimes(1)
    expect(shoot.mock.calls[0][0]).toMatchObject({ only: el, hideAmounts: true })
    expect(readNotes.mock.calls.length).toBeGreaterThan(2)
  })
  it('⛔ no picture while ANY program on the chart may print headlines or a transcript, or cannot be read', async () => {
    chart()
    const on = (...sources) => ({ scriptRuns: () => sources.map((source, i) => ({ defId: String(i), said: { source }, registry: { getDefinition: () => null } })) })
    expect(printsLicensedText(on('uct.ema(close, 9)'))).toBe(false)
    expect(await seeIt({ chartOf: () => on('uct.ema(close, 9)') })).toBeTruthy()
    for (const c of [on('uct.ema(close, 9)', 'label(bar.data.headline)'), on(''), { scriptRuns: () => { throw new Error('x') } }]) {
      expect(printsLicensedText(c)).toBe(true)
      expect(await seeIt({ chartOf: () => c })).toBe(null)
    }
  })
  it('gives up, with no picture, on a chart that never finishes, one that did not draw it, a hidden tab and a stopped look', async () => {
    chart()
    expect(await seeIt({ readNotes: async () => ({ pending: true, notes: [] }) })).toBe(null)
    expect(await seeIt({ readNotes: async () => ({ pending: false, notes: ['x'], notDrawn: true }) })).toBe(null)
    expect(await seeIt({ hidden: () => true })).toBe(null)
    const ctl = new AbortController(); ctl.abort()
    expect(await seeIt({ signal: ctl.signal })).toBe(null)
    expect(await seeIt({ shoot: async () => ({ ok: false, reason: 'unmasked' }) })).toBe(null)
  })
})

describe('the wire', () => {
  it('carries the picture, the words, the program and what the chart lacks', async () => {
    const fetchImpl = vi.fn(async () => ({ ok: true, json: async () => ({ ok: true, state: 'read', repair: [FAULT], reply: null }) }))
    expect(await askLook({ ...JOB, image: IMAGE, missing: ['m'] }, { fetchImpl })).toEqual({ repair: [FAULT], reply: null, keep: false })
    const [url, init] = fetchImpl.mock.calls[0]
    expect(url).toBe(LOOK_ENDPOINT)
    expect(JSON.parse(init.body)).toEqual({ image: { media_type: 'image/webp', data: 'AAAA' }, message: 'a strip', reply: 'It reads 5.', source: 'one', turns: [],
      chart: { sym: 'SPY', tf: 'D' }, follow_up: false, missing: ['m'] })
  })
  it('anything but a look that was read is no look', async () => {
    const ask = (r) => askLook({ ...JOB, image: IMAGE }, { fetchImpl: async () => r })
    for (const r of [{ ok: false }, { ok: true, json: async () => ({ ok: true, state: 'limit', repair: [] }) }, { ok: true, json: async () => { throw new Error('x') } }]) expect(await ask(r)).toBe(null)
    expect(await askLook({ ...JOB, image: IMAGE }, { fetchImpl: async () => { throw new Error('offline') } })).toBe(null)
    expect(lookBody({ ...JOB, image: null })).toBe(null)
  })
  it('the repair goes out as a refused program with the findings beside it; a plain refusal is as it was', () => {
    const plain = { lane: 'js', source: 'one', errors: ['x'], round: 1 }
    expect(scriptRefusalBlock(plain)).toEqual(plain)
    expect(converseBody({ message: 'm', state: {}, scriptRefusal: { ...plain, look: [FAULT] } }).script_refusal).toEqual({ ...plain, look: [FAULT] })
  })
})
