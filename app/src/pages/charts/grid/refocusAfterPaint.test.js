// (2026-12-30) The keyboard goes back to a cell's chart after the paint of the ticker just chosen (refocusAfterPaint.js).
//   U1 not in the frame that draws, but after it                    U2 a key before that: the chart has the keyboard, and hears that key once
//   U3 a press before that calls it off                             U4 somebody took the keyboard: it stays there, keys too
//   U5 a button that chose the ticker gives it back, and hears its own keys till then        U6 called off: nothing is left listening
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { refocusAfterPaint } from './refocusAfterPaint'

let chart, other, keys, off, reached
const frame = () => new Promise(r => requestAnimationFrame(r))   // (inside the frame: its callbacks have run, nothing is painted)
const later = (ms = 60) => new Promise(r => setTimeout(r, ms))
const focused = () => document.activeElement
const press = (k, at = focused()) => { const e = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }); at.dispatchEvent(e); return e }
const onDoc = (e) => { reached.push(e.key) }
beforeEach(() => {
  document.body.innerHTML = '<div id="chart" tabindex="0"><button id="inside">x</button></div><input id="other">'
  chart = document.getElementById('chart'); other = document.getElementById('other')
  vi.spyOn(chart, 'focus')
  keys = []; reached = []
  document.addEventListener('keydown', onDoc)
})
afterEach(() => { off?.(); document.removeEventListener('keydown', onDoc); vi.restoreAllMocks() })
const start = () => { off = refocusAfterPaint(() => chart, (e) => { keys.push(e.key); if (e.key === 'm') e.stopPropagation() }); return off }

describe('the keyboard goes back after the paint', () => {
  it('U1 after the frame, not in it', async () => {
    start()
    await frame()
    expect(chart.focus, 'in the frame').not.toHaveBeenCalled()
    await later()
    expect(chart.focus).toHaveBeenCalledTimes(1)
    expect(chart.focus).toHaveBeenCalledWith({ preventScroll: true })
  })

  it('U2 a key first', async () => {
    start()
    press('m')
    expect([focused(), keys, reached], 'the chart hears it, and what it took nobody else hears').toEqual([chart, ['m'], []])
    press('s')
    expect([keys, reached], 'from then on the page does it').toEqual([['m'], ['s']])
    await later()
    expect(chart.focus).toHaveBeenCalledTimes(1)
  })

  it('U3 a press first', async () => {
    start()
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    press('m')
    await later()
    expect([focused(), keys, chart.focus.mock.calls.length]).toEqual([document.body, [], 0])
  })

  it('U4 the keyboard was taken', async () => {
    start()
    other.focus()
    press('m')
    await later()
    expect([focused(), keys, reached]).toEqual([other, [], ['m']])
  })

  it('U5 a button chose the ticker', async () => {
    const b = document.getElementById('inside')
    b.focus()
    start()
    press('m')
    expect([focused(), keys]).toEqual([b, []])
    await later()
    expect(focused()).toBe(chart)
  })

  it('U6 called off', async () => {
    start()()
    press('m')
    await later()
    expect([focused(), keys, chart.focus.mock.calls.length]).toEqual([document.body, [], 0])
  })
})
