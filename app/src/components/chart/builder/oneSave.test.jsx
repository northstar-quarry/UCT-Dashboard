// ⭐⭐ (2026-12-12, the audit's browser check) the window behind "Draw it on my chart": a grey "Save and add" with no reason, the button
// that works 480px below the window's edge, "as its own pane" for a script that draws on price, and a red error holding the engine's
// own work notes over a script that runs.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, act, waitFor, within } from '@testing-library/react'
import { SWRConfig } from 'swr'
import BuilderSheet from './BuilderSheet'
import { refusalWords } from './scriptRefusalWords'
import * as registry from '../engine/nativeRegistry'
import { addInstance } from '../engine/instanceControls'
import { mergeChartSettings } from '../chartDefaults'
import { AuthContext } from '../../../context/AuthContext'

vi.mock('../pane/ChartPane', () => ({ default: () => null }))

const ON_PRICE = '//@version=6\nindicator("EMA 21 Trend", overlay=true)\nplot(ta.ema(close, 21), "EMA")\n'
const IN_PANE = '//@version=6\nindicator("RSI 14")\nplot(ta.rsi(close, 14), "RSI")\n'
const BROKEN = '//@version=6\nindicator("Broken", overlay=true)\nplot(ta.nosuchthing(close, 3))\n'
// the recorded answer: it runs bar by bar, and no single formula can hold it
const BAR_BY_BAR = `//@version=5
indicator("Opening Range Boxes", overlay=true, max_boxes_count=500)
mins = input.int(30, "Range minutes from 09:30", minval=1, maxval=390)
keep = input.int(400, "Newest sessions kept", minval=1, maxval=490)
var int day = na
var float hi = na
var float lo = na
var int st = na
var int en = na
var box b = na
var box[] bs = array.new_box(0)
reg = timeframe.isintraday and session.ismarket
m = hour * 60 + minute
d = year * 10000 + month * 100 + dayofmonth
if reg
    if na(day) or day != d
        day := d
        hi := na
        lo := na
        st := na
        en := na
    if m < 570 + mins
        hi := na(hi) ? high : math.max(hi, high)
        lo := na(lo) ? low : math.min(lo, low)
        en := bar_index
        if na(st)
            st := bar_index
            b := box.new(bar_index, hi, bar_index, lo, border_color=color.rgb(240, 185, 11), border_width=1, bgcolor=color.rgb(240, 185, 11, 80))
            array.push(bs, b)
            if array.size(bs) > keep
                box.delete(array.shift(bs))
        else
            box.set_lefttop(b, st, hi)
            box.set_rightbottom(b, bar_index, lo)
    else if not na(st) and en == st
        en := bar_index
        box.set_rightbottom(b, bar_index, lo)
plot(reg ? hi : na, "Opening range high", color=color.blue, style=plot.style_linebr)
plot(reg ? lo : na, "Opening range low", color=color.blue, style=plot.style_linebr)`

let onChange
beforeEach(() => {
  vi.stubEnv('VITE_PINE_MEMBER_PANE_ENABLED', '1'); vi.stubEnv('VITE_PINE_RUNTIME_PANE_ENABLED', '1'); vi.stubEnv('VITE_PINE_OBJECTS_ONLY_PANE_ENABLED', '1')
  onChange = vi.fn()
  global.fetch = vi.fn(async (url, init = {}) => ({ ok: true, status: 200,
    json: async () => ((init.method || 'GET') === 'GET' ? { definitions: [] } : { def_id: 'u_aaaaaaaaaaaa', version: 1, rev: 1 }) }))
})
afterEach(() => { cleanup(); vi.unstubAllEnvs(); vi.restoreAllMocks() })

const SETTINGS = mergeChartSettings({})
const open = async (pine, props = {}) => {
  render(<AuthContext.Provider value={{ user: { id: 7 }, isPaid: true, loading: false }}>
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, revalidateOnFocus: false }}>
      <BuilderSheet open onClose={() => {}} onSaved={() => {}} settings={SETTINGS} onChange={onChange} sym="SPY" tf="5" initialMode="pine" initialPine={pine} {...props} />
    </SWRConfig></AuthContext.Provider>)
}
const main = () => screen.findByTestId('pine-member-pane-attach-button')

describe('one save, and it works', () => {
  it('a script that draws: one main button, in the footer, pressable, with where it lands', async () => {
    await open(ON_PRICE)
    await waitFor(async () => expect((await main()).disabled).toBe(false), { timeout: 8000 })
    expect(screen.queryByTestId('sheet-save')).toBeNull()
    expect(screen.getAllByTestId('pine-member-pane-attach-button')).toHaveLength(1)
    expect((await main()).closest('[class*=footer]')).toBeTruthy()
    expect(document.body.textContent).toContain('Adds to this chart over the price')
    await act(async () => { fireEvent.click(await main()) })
    await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1))
  })
  it('CONTROL: a script with a pane of its own says so', async () => {
    await open(IN_PANE)
    await waitFor(() => expect(document.body.textContent).toContain('Adds to this chart as its own pane'), { timeout: 8000 })
  })
  it('a script that cannot be drawn: the button is grey and the reason stands beside it, with no work notes', async () => {
    await open(BROKEN)
    await waitFor(() => expect(screen.getByTestId('pine-member-pane-why-not').textContent)
      .toBe('Can’t be drawn yet: UCT doesn’t have this Pine function: ta.nosuchthing.'), { timeout: 8000 })
    expect((await main()).disabled).toBe(true)
    const said = (await screen.findByTestId('pine-refusal')).textContent
    expect(said).toContain('ta.nosuchthing')
    expect(said).not.toMatch(/This table declares|grammar|TO UNBLOCK/)
  })
  it('a script that runs is never shown in red, whatever one formula could not hold', async () => {
    await open(BAR_BY_BAR)
    await waitFor(async () => expect((await main()).disabled).toBe(false), { timeout: 15000 })
    await screen.findByTestId('pine-drawn-whole')
    expect(screen.queryByTestId('pine-refusal')).toBeNull()
    expect(document.body.textContent).not.toMatch(/TO UNBLOCK|accumulator/)
  }, 20000)
})

describe('the name and the words', () => {
  const nameField = () => screen.getByPlaceholderText('Name it')
  const posted = () => JSON.parse(global.fetch.mock.calls.find(([, i]) => i && i.method === 'POST' && /"definition"/.test(i.body || ''))[1].body)
  it("the script's own name is filled in, and saved", async () => {
    await open(ON_PRICE)
    await waitFor(() => expect(nameField().value).toBe('EMA 21 Trend'), { timeout: 8000 })
    await act(async () => { fireEvent.click(await main()) })
    await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1))
    expect(posted().definition.meta.name).toBe('EMA 21 Trend')
  })
  it('a name the member typed stays, and is the one saved', async () => {
    await open(ON_PRICE)
    await waitFor(() => expect(nameField().value).toBe('EMA 21 Trend'), { timeout: 8000 })
    fireEvent.change(nameField(), { target: { value: 'My trend' } })
    await act(async () => { fireEvent.click(await main()) })
    await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1))
    expect(posted().definition.meta.name).toBe('My trend')
  })
  it('a setting the script keeps is never called fixed, and no field stands there that the save ignores', async () => {
    await open('//@version=6\nindicator("Two")\nlen = input.int(21, "Length")\nplot(ta.ema(close, len), "EMA")\n')
    await waitFor(async () => expect((await main()).disabled).toBe(false), { timeout: 8000 })
    expect(screen.queryByTestId('pine-settings')).toBeNull()
    expect((screen.queryByTestId('pine-inputs-folded') || { textContent: '' }).textContent).not.toContain('Length')
  })
  it('speaks plainly', async () => {
    await open(ON_PRICE)
    await waitFor(async () => expect((await main()).disabled).toBe(false), { timeout: 8000 })
    expect(screen.getByTestId('pine-box').textContent).not.toMatch(/this engine|Exact import|offers (one|\d+) columns?/)
  })
})

describe('copying the code', () => {
  it('puts the script itself on the clipboard', async () => {
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    await open(ON_PRICE)
    await act(async () => { fireEvent.click(await screen.findByTestId('script-copy')) })
    expect(writeText).toHaveBeenCalledWith(ON_PRICE)
    expect(screen.getByTestId('script-copy').textContent).toBe('Copied')
  })
})

describe('taking the place of the indicator it was written from', () => {
  const REPLACES = { defId: 'rsi', name: 'RSI' }
  const withRsi = addInstance(SETTINGS, 'rsi', registry)
  const live = (cs) => cs.indicatorInstances.filter((i) => i && i.defId && !i.deleted).map((i) => i.defId)
  it('the main button swaps it, the second adds beside it', async () => {
    await open(IN_PANE, { settings: withRsi, replaces: REPLACES })
    await waitFor(async () => expect((await main()).disabled).toBe(false), { timeout: 8000 })
    expect((await main()).textContent).toBe('Replace it on my chart')
    expect(screen.getByTestId('pine-member-pane-attach-copy').textContent).toBe('Add as its own')
    await act(async () => { fireEvent.click(await main()) })
    await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1))
    expect(live(onChange.mock.calls[0][0])).not.toContain('rsi')
    expect(live(onChange.mock.calls[0][0])).toContain('u_aaaaaaaaaaaa')
  })
  it('"Add as its own" leaves the first one', async () => {
    await open(IN_PANE, { settings: withRsi, replaces: REPLACES })
    await waitFor(() => expect(screen.getByTestId('pine-member-pane-attach-copy').disabled).toBe(false), { timeout: 8000 })
    await act(async () => { fireEvent.click(screen.getByTestId('pine-member-pane-attach-copy')) })
    await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1))
    expect(live(onChange.mock.calls[0][0])).toEqual(expect.arrayContaining(['rsi', 'u_aaaaaaaaaaaa']))
  })
  it('CONTROL: no longer on the chart, so there is nothing to replace', async () => {
    await open(IN_PANE, { replaces: REPLACES })
    await waitFor(async () => expect((await main()).disabled).toBe(false), { timeout: 8000 })
    expect((await main()).textContent).toBe('Add this script to my chart')
    expect(screen.queryByTestId('pine-member-pane-attach-copy')).toBeNull()
  })
})

describe('refusalWords', () => {
  it('keeps the reason and drops what is written for us', () => {
    expect(refusalWords('this value carries forward in a way the bounded accumulator cannot hold. ⭐ TO UNBLOCK: teach the lane.'))
      .toBe('this value carries forward in a way a single formula cannot hold.')
    expect(refusalWords('Expected a closing bracket')).toBe('Expected a closing bracket')
    // a sentence about ONE function is for the member
    expect(refusalWords('UCT reads it differently. This table declares `barssince(condition, n)`, and it is not the same')).toContain('barssince')
  })
})
