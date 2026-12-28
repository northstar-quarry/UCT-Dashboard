import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { attachDragStartFollow, libraryChart } from './dragStartFollow'

// A stand-in for the library chart: a 1000 x 600 element (left axis 0, a 60 px right axis outside the time scale's
// 940 px, a 30 px time axis), bar spacing 10 px (to - from + 1 = 94 bars on 940 px), rightOffset 3 at the press.
function fakeChart({ handleScroll = { mouseWheel: true, pressedMouseMove: true } } = {}) {
  const el = document.createElement('div')
  const pane = document.createElement('canvas')
  const overlay = document.createElement('div')       // drawn over the chart, outside the library's element
  const inner = document.createElement('div')         // a non-canvas element inside it (a legend, a primitive's box)
  el.appendChild(pane)
  el.appendChild(inner)
  document.body.appendChild(el)
  document.body.appendChild(overlay)
  el.getBoundingClientRect = () => ({ left: 100, top: 50, width: 1000, height: 600, right: 1100, bottom: 650 })
  const writes = []
  const opts = { handleScroll }
  const ts = {
    pos: 3,
    scrollPosition() { return this.pos },
    getVisibleLogicalRange: () => ({ from: 906, to: 999 }),
    width: () => 940,
    height: () => 30,
    scrollToPosition(p, animated) { writes.push([p, animated]) },
  }
  const lib = {
    chartElement: () => el,
    timeScale: () => ts,
    priceScale: () => ({ width: () => 0 }),
    options: () => opts,
  }
  return { lib, el, pane, overlay, inner, writes, opts, ts }
}

const ev = (type, init) => new MouseEvent(type, { bubbles: true, cancelable: true, ...init })

describe('dragStartFollow: a mouse pan follows the pointer from its first move', () => {
  let f, off
  beforeEach(() => { localStorage.removeItem('uct.dragStartFollow'); f = fakeChart(); off = attachDragStartFollow(f.lib) })
  afterEach(() => { off(); document.body.innerHTML = '' })

  const press = (target = f.pane, x = 400, y = 300, button = 0) => target.dispatchEvent(ev('mousedown', { clientX: x, clientY: y, button, buttons: 1 }))
  const move = (x, y = 300, buttons = 1) => window.dispatchEvent(ev('mousemove', { clientX: x, clientY: y, buttons }))

  it('every pressed move puts the view where a drag anchored at the press puts it (offset - dx / spacing)', () => {
    press()
    move(490); move(580); move(670)
    expect(f.writes).toEqual([[3 - 9, false], [3 - 18, false], [3 - 27, false]])
  })

  it('a zoom during the drag (a new bar spacing) re-anchors at the view now and the last move, at the new spacing', () => {
    press()
    move(490)                                   // 3 - 90/10
    // a wheel zoom: 20 px a bar (47 bars on 940 px), the library left the view at offset -2
    f.ts.getVisibleLogicalRange = () => ({ from: 953, to: 999 })
    f.ts.pos = -2
    move(530)                                   // -2 - (530 - 490) / 20
    move(570)                                   // -2 - (570 - 490) / 20
    expect(f.writes).toEqual([[3 - 9, false], [-2 - 2, false], [-2 - 4, false]])
  })

  it('moves under the library 5 px click distance move nothing; the first past it does', () => {
    press()
    move(402, 302)        // Manhattan 4
    expect(f.writes).toEqual([])
    move(405, 300)        // Manhattan 5
    expect(f.writes).toEqual([[3 - 0.5, false]])
  })

  it('a release ends it: later moves (buttons up) and a new move without a press move nothing', () => {
    press(); move(490)
    window.dispatchEvent(ev('mouseup', { clientX: 490, clientY: 300 }))
    move(600, 300, 0); move(700)
    expect(f.writes).toEqual([[3 - 9, false]])
  })

  it('a move with the left button up mid-drag ends it', () => {
    press(); move(490); move(580, 300, 0); move(670)
    expect(f.writes).toEqual([[3 - 9, false]])
  })

  it('never for a press off the library canvases (an overlay drawn over the chart, a non-canvas box inside it)', () => {
    press(f.overlay); move(490)
    press(f.inner); move(580)
    expect(f.writes).toEqual([])
  })

  it('a release ends it even when the next pressed move comes from a press elsewhere', () => {
    press(); move(490)
    window.dispatchEvent(ev('mouseup', { clientX: 490, clientY: 300 }))
    f.overlay.dispatchEvent(ev('mousedown', { clientX: 490, clientY: 300, button: 0, buttons: 1 }))
    move(600)
    expect(f.writes).toEqual([[3 - 9, false]])
  })

  it('never on the time axis (bottom 30 px) or right of the time scale (the price axis)', () => {
    press(f.pane, 400, 50 + 600 - 10); move(490, 50 + 600 - 10)
    press(f.pane, 100 + 950, 300); move(1080, 300)
    expect(f.writes).toEqual([])
  })

  it('never for another button', () => {
    press(f.pane, 400, 300, 2); move(490)
    expect(f.writes).toEqual([])
  })

  it('never while the library will not pan: handleScroll off, or pressedMouseMove off at that move', () => {
    f.opts.handleScroll = false
    press(); move(490)
    f.opts.handleScroll = { mouseWheel: true, pressedMouseMove: false }
    press(); move(490)
    expect(f.writes).toEqual([])
    // turned off mid-drag (a Shift+drag measure locking the chart): the follow stops with the library
    f.opts.handleScroll = { mouseWheel: true, pressedMouseMove: true }
    press(); move(490)
    f.opts.handleScroll = false
    move(580)
    f.opts.handleScroll = { mouseWheel: true, pressedMouseMove: true }
    move(670)
    expect(f.writes).toEqual([[3 - 9, false]])
  })

  it('off with uct.dragStartFollow = 0', () => {
    localStorage.setItem('uct.dragStartFollow', '0')
    press(); move(490)
    expect(f.writes).toEqual([])
  })

  it('detached: nothing moves', () => {
    off()
    press(); move(490)
    expect(f.writes).toEqual([])
  })

  it('an empty time scale (no visible range) arms nothing', () => {
    f.ts.getVisibleLogicalRange = () => null
    press(); move(490)
    expect(f.writes).toEqual([])
  })
})

describe('libraryChart', () => {
  it('reads the render window facade raw (a value or a function) and passes a library chart through', () => {
    const lib = { id: 'lib' }
    expect(libraryChart({ window: { raw: lib } })).toBe(lib)
    expect(libraryChart({ window: { raw: () => lib } })).toBe(lib)
    expect(libraryChart(lib)).toBe(lib)
  })
})

describe('StockChart wires it to every chart it creates and lets it go with the chart', () => {
  it('attaches right after creation and detaches before chart.remove()', async () => {
    const fs = await import('node:fs')
    const path = await import('node:path')
    const src = fs.readFileSync(path.resolve(__dirname, '../StockChart.jsx'), 'utf8')
    expect(src).toMatch(/import \{ attachDragStartFollow \} from '\.\/chart\/dragStartFollow'/)
    const made = src.search(/chartRef\.current = chart\r?\n/)   // (a Windows checkout ends lines in CRLF)
    const attach = src.indexOf('dragFollowOffRef.current = attachDragStartFollow(chart)')
    expect(made).toBeGreaterThan(0)
    expect(attach).toBeGreaterThan(made)
    expect(attach - made).toBeLessThan(400)
    const remove = src.indexOf('chartRef.current.remove()')
    const detach = src.lastIndexOf('dragFollowOffRef.current?.()', remove)
    expect(detach).toBeGreaterThan(0)
    expect(remove - detach).toBeLessThan(400)
  })
})
