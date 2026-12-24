// The board's resize, shared by /charts and the Screener's boards (each with its own widget sizes, `defs`).
import { act, renderHook } from '@testing-library/react'
import { describe, expect, test, vi } from 'vitest'
import { clampWidgetsToRows, resolveResize, useBoardResize } from './boardResize'

const DEFS = { list: { minW: 5, minH: 4 }, chart: { minW: 4, minH: 6 } }
const W = (id, type, x, y, w, h) => ({ id, type, x, y, w, h })
const say = ws => ws.map(w => `${w.id} ${w.x},${w.y} ${w.w}x${w.h}`)
const pull = (widgets, id, to, handle) => say(resolveResize(widgets, { i: id, ...to }, handle, DEFS))

describe('what a resize does to the others', () => {
  const side = [W('a', 'chart', 0, 0, 14, 20), W('b', 'list', 14, 0, 10, 20)]
  test('the neighbour gives the room and keeps its far edge', () => {
    expect(pull(side, 'a', { x: 0, y: 0, w: 17, h: 20 }, 'e')).toEqual(['a 0,0 17x20', 'b 17,0 7x20'])
    expect(pull(side, 'b', { x: 9, y: 0, w: 15, h: 20 }, 'w')).toEqual(['a 0,0 9x20', 'b 9,0 15x20'])
  })
  test('it stops where the neighbour is at its smallest, in the sizes of the board it is on', () => {
    expect(pull(side, 'a', { x: 0, y: 0, w: 24, h: 20 }, 'e')).toEqual(['a 0,0 19x20', 'b 19,0 5x20'])
    expect(pull(side, 'b', { x: 0, y: 0, w: 24, h: 20 }, 'w')).toEqual(['a 0,0 4x20', 'b 4,0 20x20'])
  })
  const stack = [W('a', 'chart', 0, 0, 24, 12), W('b', 'list', 0, 12, 24, 8)]
  test('up and down as well', () => {
    expect(pull(stack, 'a', { x: 0, y: 0, w: 24, h: 20 }, 's')).toEqual(['a 0,0 24x16', 'b 0,16 24x4'])
    expect(pull(stack, 'b', { x: 0, y: 0, w: 24, h: 20 }, 'n')).toEqual(['a 0,0 24x6', 'b 0,6 24x14'])
  })
  test('a widget that only stands beside it is left alone', () => {
    const beside = [W('a', 'list', 0, 10, 10, 10), W('b', 'chart', 9, 0, 15, 20)]
    expect(pull(beside, 'a', { x: 0, y: 4, w: 10, h: 16 }, 'n')[1]).toBe('b 9,0 15x20')
    const above = [W('a', 'list', 0, 0, 10, 11), W('b', 'chart', 10, 10, 14, 10)]
    expect(pull(above, 'a', { x: 0, y: 0, w: 14, h: 11 }, 'e')[1]).toBe('b 10,10 14x10')
  })
})

test('nothing hangs off the board, and nothing is under its smallest size', () => {
  expect(say(clampWidgetsToRows([W('a', 'list', 22, 18, 1, 1), W('b', 'chart', -3, -2, 90, 90), W('c', 'list', 20, 0, 9, 30)], DEFS)))
    .toEqual(['a 19,16 5x4', 'b 0,0 24x20', 'c 19,0 5x20'])
})

describe('the drag', () => {
  // A board of 24 x 20 cells of 50 x 40 px with no gap.
  const start = (widgets, id, dir, gap = 0) => {
    const at = widgets.find(w => w.id === id), onCommit = vi.fn()
    const host = document.body.appendChild(document.createElement('div'))
    host.innerHTML = widgets.map(w => `<div class="react-grid-item" data-widget-id="${w.id}"><i></i></div>`).join('')
    widgets.forEach((w, i) => {
      const px = { offsetLeft: w.x * 50, offsetTop: w.y * 40, offsetWidth: w.w * 50 - gap, offsetHeight: w.h * 40 - gap, offsetParent: host }
      for (const [k, value] of Object.entries(px)) Object.defineProperty(host.children[i], k, { value })
    })
    const el = host.querySelector(`[data-widget-id="${id}"]`)
    const { result } = renderHook(() => useBoardResize({ getWidgets: () => widgets, onCommit, gap, defs: DEFS }))
    act(() => result.current.startResize({ preventDefault() {}, stopPropagation() {}, currentTarget: el.firstChild, clientX: 100, clientY: 100 }, at, dir))
    const point = (type, dx, dy) => act(() => { window.dispatchEvent(new MouseEvent(type, { clientX: 100 + dx, clientY: 100 + dy })) })
    return { result, onCommit, point, el }
  }
  const frame = () => new Promise(r => requestAnimationFrame(() => r())) // the neighbours give way a frame after the pointer
  const two = [W('a', 'chart', 0, 0, 14, 20), W('b', 'list', 14, 0, 10, 20)]
  test('is saved once, on release, to the nearest cell', () => {
    const d = start(two, 'a', 'e')
    expect(d.result.current.resizingId).toBe('a')
    d.point('pointermove', 60, 0); d.point('pointermove', 130, 0)
    expect(d.onCommit).not.toHaveBeenCalled()
    d.point('pointerup', 130, 0)
    expect(d.onCommit).toHaveBeenCalledTimes(1)
    expect(say(d.onCommit.mock.calls[0][0])).toEqual(['a 0,0 17x20', 'b 17,0 7x20'])
    expect(d.result.current.resizingId).toBeNull()
    d.point('pointerup', 400, 0)
    expect(d.onCommit).toHaveBeenCalledTimes(1)
  })
  test('never makes the widget itself smaller than it may be, and its other edge stays', () => {
    const d = start([W('m', 'list', 6, 0, 8, 20)], 'm', 'w')
    d.point('pointerup', 900, 0)
    expect(say(d.onCommit.mock.calls[0][0])).toEqual(['m 9,0 5x20'])
  })
  test('refused on release: every widget it moved is back where it was', async () => {
    const d = start(two, 'a', 'e'), other = d.el.parentElement.querySelector('[data-widget-id="b"]')
    d.onCommit.mockReturnValue(false)
    d.point('pointermove', 130, 0); await frame(); d.point('pointerup', 130, 0)
    expect([d.el, other].map(e => [e.style.left, e.style.width])).toEqual([['0px', '700px'], ['700px', '500px']])
  })
  test('taken on release: they are drawn where they land', async () => {
    const d = start(two, 'a', 'e'), other = d.el.parentElement.querySelector('[data-widget-id="b"]')
    d.point('pointermove', 130, 0); await frame(); d.point('pointerup', 130, 0)
    expect([d.el, other].map(e => [e.style.left, e.style.width])).toEqual([['0px', '850px'], ['850px', '350px']])
  })
  test('nor its neighbour', () => {
    const d = start(two, 'a', 'e')
    d.point('pointerup', 900, 0)
    expect(say(d.onCommit.mock.calls[0][0])).toEqual(['a 0,0 19x20', 'b 19,0 5x20'])
  })
  test('a gap between the widgets is part of a cell', () => {
    const d = start(two, 'a', 'e', 6)
    d.point('pointerup', -474, 0) // 9.48 cells of 50 px; without the gap it would be 9.56
    expect(say(d.onCommit.mock.calls[0][0])[0]).toBe('a 0,0 5x20')
  })
})
