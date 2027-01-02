// (2027-01-02) The look in the real studio: what the member sees of it, and that it never gets in their way.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, act, waitFor } from '@testing-library/react'
import * as registry from '../../engine/nativeRegistry'
import { mergeChartSettings } from '../../chartDefaults'

vi.mock('../inspect/markCompute', () => {
  const compute = () => ({ outputs: [] })
  return { useMarkCompute: () => compute, loadMarkCompute: async () => compute, markComputeNow: () => compute }
})
vi.mock('../editor/CodeEditor', () => ({ default: null }))
const H = vi.hoisted(() => ({ saves: [], looks: [], sent: [], see: null }))
vi.mock('./chartLook', async (orig) => ({ ...(await orig()), seeChart: (...a) => H.see(...a) }))
vi.mock('../../../../hooks/useUserDefinitions', async (orig) => ({
  ...(await orig()),
  saveUserDefinition: vi.fn(async (doc) => { H.saves.push(doc); return { ok: true, row: { def_id: 'u_00000000a001', version: 1, rev: 1 } } }),
}))

import IndicatorStudio from './IndicatorStudio'
import { resetScriptLaneForTests } from './scriptLane'
import { PUT_BACK_LINE } from './chartLook'

const bars = Array.from({ length: 60 }, (_, i) => ({ time: new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10), open: 10 + i, high: 12 + i, low: 9 + i, close: 11 + i, volume: 1 }))
const CHART = { bars, ctx: { sym: 'AAPL', tf: 'D' }, bindings: () => [] }
const program = (name) => `indicator({ name: '${name}', pane: 'price', inputs: {}, outputs: { up: { type: 'marker', label: '${name}' } }, compute(bar) { return { up: bar.index % 9 === 0 } } })`
const answer = (name, reply, more = {}) => ({ ok: true, turn: 'js', disposition: 'answer', reply, look: true, script: { name, source: program(name), data: [] }, ...more })
const FAULT = { kind: 'missing', ask: 'a strip', picture: 'every second day is empty', cause: 'c', fix: 'f', sure: 80 }
const look = (more = {}) => ({ ok: true, state: 'read', repair: [], reply: null, ...more })
const gate = () => { let open; const p = new Promise((r) => { open = r }); return { p, open } }

let converse
const mount = (answers, looks) => {
  const list = [...answers]; const got = [...looks]
  H.sent.length = 0
  H.see = vi.fn(async () => ({ media_type: 'image/webp', data: 'AAAA', missing: [] }))
  globalThis.fetch = vi.fn(async (url, init) => {
    if (!String(url).endsWith('/look')) return { ok: false, status: 404, json: async () => ({}) }
    H.sent.push(JSON.parse(init.body))
    return { ok: true, json: async () => got.shift() }
  })
  converse = vi.fn(async () => { const a = list.shift(); return typeof a === 'function' ? a() : a })
  return render(<IndicatorStudio settings={mergeChartSettings({})} onChange={() => {}} sym="AAPL" tf="D" onPreview={() => {}} onClose={() => {}} converse={converse} engineChart={CHART} />)
}
const say = async (words) => {
  await act(async () => { fireEvent.change(screen.getByTestId('create-indicator-input'), { target: { value: words } }) })
  await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-send')) })
}
const cards = () => screen.queryAllByTestId('create-indicator-standin').map((c) => c.textContent)
const settled = async (check) => waitFor(check, { timeout: 8000 })
const realFetch = globalThis.fetch

afterEach(() => { cleanup(); registry.clearUserDefinitions(); window.localStorage.clear(); document.body.innerHTML = ''; resetScriptLaneForTests(); globalThis.fetch = realFetch })

describe('the finished chart is looked at once', () => {
  it('⭐⭐ THE CASE: a fault is fixed as the next version, and "Undo this fix" brings the first one back', async () => {
    mount([answer('First', 'Built a strip.'), answer('Second', 'The empty days are filled now.')], [look({ repair: [FAULT] }), look({ keep: true })])
    await say('a strip for every day')
    await settled(() => expect(screen.queryByTestId('create-indicator-undo-fix')).toBeTruthy())
    await settled(() => expect(H.sent).toHaveLength(2))
    expect(H.sent[0]).toMatchObject({ message: 'a strip for every day', reply: 'Built a strip.', source: program('First'), follow_up: false })
    expect(H.sent[1]).toMatchObject({ source: program('Second'), after: [FAULT] })
    expect(converse.mock.calls[1][0]).toMatchObject({ message: 'a strip for every day', scriptRefusal: { lane: 'js', source: program('First'), look: [FAULT] } })
    expect(cards()).toHaveLength(2)
    expect(cards()[1]).toContain('The empty days are filled now.')
    await settled(() => expect(screen.queryByTestId('create-indicator-look')).toBeNull())
    await act(async () => { fireEvent.click(screen.getByTestId('create-indicator-undo-fix')) })
    expect(cards()).toHaveLength(3)
    expect(cards()[2]).toContain("name: 'First'")
  }, 30000)
  it('⛔ a fix that is no better is taken back, and the member is told', async () => {
    mount([answer('First', 'Built a strip.'), answer('Second', 'Fixed.')], [look({ repair: [FAULT] }), look({ keep: false })])
    await say('a strip for every day')
    await settled(() => expect(cards()).toHaveLength(3))
    expect(cards()[2]).toContain(PUT_BACK_LINE)
    expect(cards()[2]).toContain("name: 'First'")
    expect(converse).toHaveBeenCalledTimes(2)
  }, 30000)
  it('a number that is not the one on the chart is corrected on the card', async () => {
    mount([answer('First', 'It reads 5 today.')], [look({ reply: 'It reads 7 today.' })])
    await say('a strip for every day')
    await settled(() => expect(cards()[0]).toContain('It reads 7 today.'))
    expect(cards()).toHaveLength(1)
    expect(cards()[0]).not.toContain('It reads 5')
  }, 30000)
  it('⛔ it never overtakes the member: a message sent meanwhile ends it', async () => {
    const hold = gate(); const mine = gate()
    mount([answer('First', 'Built a strip.'), async () => { await mine.p; return answer('Mine', 'Changed as you asked.', { look: undefined }) }], [look({ repair: [FAULT] })])
    let signal = null
    H.see = vi.fn(async (a) => { signal = a.signal; await hold.p; return { media_type: 'image/webp', data: 'AAAA', missing: [] } })
    await say('a strip for every day')
    await settled(() => expect(screen.queryByTestId('create-indicator-look')).toBeTruthy())
    expect(signal.aborted).toBe(false)
    await say('make it blue')
    expect(signal.aborted, 'the picture and the repair in flight are stopped, not only ignored').toBe(true)
    await act(async () => { mine.open() })
    await settled(() => expect(cards()).toHaveLength(2))
    await act(async () => { hold.open() })
    await act(async () => { await new Promise((r) => setTimeout(r, 50)) })
    expect(H.sent).toHaveLength(0)
    expect(cards()).toHaveLength(2)
    expect(cards()[1]).toContain('Changed as you asked.')
    expect(screen.queryByTestId('create-indicator-look')).toBeNull()
  }, 30000)
  it('CONTROL: where the server does not ask for a picture, none is taken', async () => {
    mount([answer('First', 'Built a strip.', { look: undefined })], [])
    await say('a strip for every day')
    await settled(() => expect(cards()).toHaveLength(1))
    await act(async () => { await new Promise((r) => setTimeout(r, 50)) })
    expect(H.see).not.toHaveBeenCalled()
  }, 30000)
})
