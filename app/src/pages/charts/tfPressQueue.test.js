// app/src/pages/charts/tfPressQueue.test.js
//
// The board's queue of timeframe presses (tfPressQueue.js; review of #3669).
// applyTfPresses, the write: `tf` ALONE, into the layout as it stands, only where the press's base still holds
//   A1 a main-tab press patches `opts.tf` and keeps every other option, widget and the layout's other fields
//   A2 (red first, F2) the layout moved off the base (apply-to-all, a version, an agent's commit): the press is dropped
//   A3 (red first, B) an option written after the press was made is kept (only `tf` is patched)
//   A4 an extra chart tab: its own `tf`; a tab that is gone, a widget that is gone or is not a chart: nothing
//   A5 a chart in a WIDGET tab (`<widget id>:<tab id>`) is patched where it lives, never the widget's base options
//   A6 nothing to change returns the SAME layout object (no board render, no save)
//   A7 another widget whose id merely starts with the pressed one is never patched
// createTfPressQueue
//   Q1 presses wait for the frame and are written once, together
//   Q2 two presses of one chart in a frame: ONE entry, the first base and the last timeframe
//   Q3 flush({ now }) writes at once and the frame then writes nothing
//   Q4 a hidden page (defer runs its callback inside the call): written at once, and the next press is scheduled again
import { describe, it, expect } from 'vitest'
import { applyTfPresses, createTfPressQueue, storedTfOf } from './tfPressQueue'

const layout = () => ({
  cols: 24,
  version: 3,
  widgets: [
    { id: 'c1', type: 'chart', color: 'A', x: 0, opts: { tf: 'D', dock: 'left', chartTabs: [{ id: 't1', tf: '5', color: 'B' }] } },
    { id: 'c10', type: 'chart', color: 'B', x: 8, opts: { tf: 'D' } },
    { id: 'wl', type: 'watchlist', color: 'A', opts: { tf: 'D' }, wtabs: [{ id: 'x1', type: 'chart', color: 'C', opts: { tf: '15' } }, { id: 'x2', type: 'news', opts: { tf: '15' } }] },
  ],
})
const press = (chartId, key, base, tf) => ({ chartId, key, base, tf })

describe('applyTfPresses', () => {
  it('A1 a main-tab press patches opts.tf alone', () => {
    const l = layout()
    const out = applyTfPresses(l, [press('c1', 'main', 'D', 'W')])
    expect(out.widgets[0].opts).toEqual({ ...l.widgets[0].opts, tf: 'W' })
    expect(out.widgets[1], 'another widget was rebuilt').toBe(l.widgets[1])
    expect(out.widgets[2]).toBe(l.widgets[2])
    expect({ cols: out.cols, version: out.version }).toEqual({ cols: 24, version: 3 })
    expect(l.widgets[0].opts.tf, 'the layout passed in was mutated').toBe('D')
  })

  it('A2 the layout moved off the base: the press is dropped', () => {
    const l = layout()
    l.widgets[0].opts.tf = 'M'   // "apply M to every chart" landed first
    expect(applyTfPresses(l, [press('c1', 'main', 'D', 'W')]), 'a press wrote over a newer timeframe').toBe(l)
    l.widgets[0].opts.chartTabs[0].tf = '60'
    expect(applyTfPresses(l, [press('c1', 't1', '5', '15')])).toBe(l)
  })

  it('A3 an option written after the press was made is kept', () => {
    const l = layout()
    l.widgets[0].opts = { ...l.widgets[0].opts, dock: 'right', settings: { grid: false } }
    const out = applyTfPresses(l, [press('c1', 'main', 'D', 'W')])
    expect(out.widgets[0].opts).toMatchObject({ tf: 'W', dock: 'right', settings: { grid: false } })
    expect(out.widgets[0].color).toBe('A')
  })

  it('A4 an extra chart tab takes its own tf; a gone tab, a gone widget and a non-chart take nothing', () => {
    const l = layout()
    const out = applyTfPresses(l, [press('c1', 't1', '5', '15')])
    expect(out.widgets[0].opts.chartTabs).toEqual([{ id: 't1', tf: '15', color: 'B' }])
    expect(out.widgets[0].opts.tf, 'the main tab took an extra tab\'s press').toBe('D')
    expect(applyTfPresses(l, [press('c1', 'gone', 'D', 'W')])).toBe(l)
    expect(applyTfPresses(l, [press('nope', 'main', 'D', 'W')])).toBe(l)
    expect(applyTfPresses(l, [press('wl', 'main', 'D', 'W')]), 'a watchlist was given a timeframe').toBe(l)
    expect(storedTfOf(l.widgets[0].opts, 'gone')).toBeNull()
  })

  it('A5 a chart in a widget tab is patched where it lives', () => {
    const l = layout()
    const out = applyTfPresses(l, [press('wl:x1', 'main', '15', '60')])
    expect(out.widgets[2].wtabs[0].opts.tf).toBe('60')
    expect(out.widgets[2].wtabs[1], 'a non-chart widget tab was touched').toBe(l.widgets[2].wtabs[1])
    expect(out.widgets[2].opts, 'the widget\'s base options took a tab\'s press').toBe(l.widgets[2].opts)
    expect(applyTfPresses(l, [press('wl:x2', 'main', '15', '60')]), 'a news tab was given a timeframe').toBe(l)
  })

  it('A6 nothing to change returns the same layout', () => {
    const l = layout()
    expect(applyTfPresses(l, [])).toBe(l)
    expect(applyTfPresses(l, [press('c1', 'main', 'D', 'D')])).toBe(l)
    expect(applyTfPresses(null, [press('c1', 'main', 'D', 'W')])).toBeNull()
  })

  it('A7 an id that only starts with the pressed id is never patched', () => {
    const l = layout()
    const out = applyTfPresses(l, [press('c1', 'main', 'D', 'W')])
    expect(out.widgets[1].opts.tf).toBe('D')
    const out2 = applyTfPresses(l, [press('c10', 'main', 'D', 'W')])
    expect(out2.widgets[0].opts.tf).toBe('D')
    expect(out2.widgets[1].opts.tf).toBe('W')
  })
})

function rig({ hidden = false } = {}) {
  const frames = []
  const writes = []
  const defer = (fn) => {
    if (hidden) { fn(); return () => false }
    const e = { fn, live: true }
    frames.push(e)
    return () => { const was = e.live; e.live = false; return was }
  }
  const q = createTfPressQueue({ defer, write: (presses, opts) => writes.push({ presses, now: !!opts.now }) })
  const frame = () => { for (const e of frames.splice(0)) if (e.live) { e.live = false; e.fn() } }
  return { q, writes, frame, frames }
}

describe('createTfPressQueue', () => {
  it('Q1 presses wait for the frame and are written once, together', () => {
    const r = rig()
    expect(r.q.press('c1', 'main', 'D', 'W')).toBe(true)
    r.q.press('c2', 'main', '5', '15')
    expect(r.writes, 'written inside the press').toEqual([])
    expect(r.frames.length, 'one frame for both').toBe(1)
    r.frame()
    expect(r.writes).toEqual([{ now: false, presses: [press('c1', 'main', 'D', 'W'), press('c2', 'main', '5', '15')] }])
    r.frame()
    expect(r.writes.length).toBe(1)
    expect(r.q.press(null, 'main', 'D', 'W'), 'a chart with no id was queued').toBe(false)
  })

  it('Q2 two presses of one chart in a frame are one entry: the first base, the last timeframe', () => {
    const r = rig()
    r.q.press('c1', 'main', 'D', 'W')
    r.q.press('c1', 'main', 'W', 'M')
    r.q.press('c1', 't1', '5', '15')
    r.frame()
    expect(r.writes[0].presses).toEqual([press('c1', 'main', 'D', 'M'), press('c1', 't1', '5', '15')])
  })

  it('Q3 flush({ now }) writes at once, and the frame then writes nothing', () => {
    const r = rig()
    r.q.press('c1', 'main', 'D', 'W')
    r.q.flush({ now: true })
    expect(r.writes).toEqual([{ now: true, presses: [press('c1', 'main', 'D', 'W')] }])
    expect(r.q.pending()).toBe(0)
    r.frame()
    expect(r.writes.length, 'the cancelled frame wrote again').toBe(1)
    r.q.flush({ now: true })
    expect(r.writes.length, 'an empty flush wrote').toBe(1)
    r.q.press('c1', 'main', 'W', 'M')
    r.frame()
    expect(r.writes.length, 'the press after a flush was never scheduled').toBe(2)
  })

  it('Q4 a hidden page writes at once, and the next press is scheduled again', () => {
    const r = rig({ hidden: true })
    r.q.press('c1', 'main', 'D', 'W')
    expect(r.writes.length).toBe(1)
    r.q.press('c1', 'main', 'W', 'M')
    expect(r.writes.length, 'the second press on a hidden page waited for a frame that had already run').toBe(2)
    expect(r.writes[1].presses).toEqual([press('c1', 'main', 'W', 'M')])
  })
  it('Q5 flush answers whether the board wrote: the caller owns the save', () => {
    let frame = null
    const answers = [true, false]
    const q = createTfPressQueue({ defer: (fn) => { frame = fn; return () => { frame = null } }, write: () => answers.shift() })
    expect(q.flush({ now: true }), 'nothing waiting').toBe(false)
    q.press('c1', 'main', 'D', 'W')
    expect(q.flush({ now: true })).toBe(true)
    q.press('c1', 'main', 'W', 'M')
    expect(q.flush({ now: true }), 'the board changed nothing').toBe(false)
    expect(frame).toBe(null)
  })
  it('Q6 a press answers whether it joined one still waiting', () => {
    let frame = null
    const q = createTfPressQueue({ defer: (fn) => { frame = fn; return () => { frame = null } }, write: () => true })
    expect(q.press('c1', 'main', 'D', 'W')).toBe(true)
    expect(q.press('c1', 'main', 'W', 'M'), 'the first press still waits').toBe('merged')
    expect(q.press('c2', 'main', 'D', 'W'), 'another chart').toBe(true)
    frame()
    expect(q.press('c1', 'main', 'M', '5'), 'the earlier press has left the queue').toBe(true)
  })
})
