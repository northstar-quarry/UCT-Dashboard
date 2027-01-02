// A picture of the page (Release 3 spec C2, C3, C6): shot/pageShot.js. jsdom has no layout and no canvas, so the
// capture library is a stand-in that walks the page the way the real one does (filter on each original, then
// onCloneEachNode on each copy, then onCloneNode, onEmbedNode and onCreateForeignObjectSvg) and hands back a canvas.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('modern-screenshot', () => ({ createContext: vi.fn(), domToCanvas: vi.fn(), destroyContext: vi.fn() }))
// (the chart page's own list has no zoom in it: the capture adds zoom, scrollbar-gutter and column-count itself)
vi.mock('../../../pages/charts/workspaceShot', () => ({ SHOT_STYLE_PROPS: ['color', 'background-color', 'font-size'] }))

import * as lib from 'modern-screenshot'
import { SHOT, SKIP_MARK, resetPageShot, shotErrors, shotSelfCheck, skipSet, takePageShot } from './pageShot'
import { BOOK_MARK, HIDDEN_AMOUNT } from './shotMask'
import { fitScale } from './shotEncode'

const GREEN = [0, 255, 0, 255]
const RED = [255, 0, 0, 255]
// what the self-check sees in the middle of its two pictures, and whether reading the canvas back is refused
let pixel
let tainted
let decodes
// what the stand-in library did
let seen        // { context, copy, svg, visited: [originals the filter kept] }
let plan        // (context) => Promise<canvas>: what domToCanvas does in this test
let page        // the page under test, a child of <body>
const kept = []

const fakeCanvas = (w = 1440, h = 900) => ({ width: w, height: h, toBlob(cb, type) { cb(new Blob(['picture'], { type })) } })

/** The library's own walk (modern-screenshot 4.7 appendChildNode): style, script and comment children are never
 *  offered; the filter sees every other child BEFORE it is copied; onCloneEachNode gets each element's copy once its
 *  children are done; the root is not filtered. `perNode` ms pass on the clock for each element copied.
 *  `computed`: the style the library writes on every copy in place of the page's own (it writes each element's
 *  computed style inline). `hook: false`: a library that draws without calling onCloneNode. */
async function walk(context, { perNode = 0, canvas = fakeCanvas(), beforeDraw = null, computed = null, hook = true } = {}) {
  const o = context.options
  const copyOf = async (node) => {
    const copy = node.tagName === 'CANVAS' ? document.createElement('img') : node.cloneNode(false)
    if (computed != null && node !== context.node) copy.setAttribute('style', computed)
    for (const child of [...node.childNodes]) {
      if (child.nodeType === 8) continue
      if (child.nodeType === 1 && /^(STYLE|SCRIPT)$/.test(child.tagName)) continue
      if (!o.filter(child)) continue
      if (child.nodeType === 3) { copy.appendChild(document.createTextNode(child.data)); continue }
      seen.visited.push(child)
      if (perNode) vi.advanceTimersByTime(perNode)
      copy.appendChild(await copyOf(child))
    }
    await o.onCloneEachNode(copy)
    return copy
  }
  const root = await copyOf(context.node)
  seen.copy = root
  if (hook) await o.onCloneNode(root)
  await o.onEmbedNode(root)
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  await o.onCreateForeignObjectSvg(svg)
  seen.svg = svg
  if (beforeDraw) await beforeDraw()
  return canvas
}

const setWindow = (props) => {
  for (const [key, value] of Object.entries(props)) {
    const had = Object.getOwnPropertyDescriptor(window, key)
    Object.defineProperty(window, key, { configurable: true, writable: true, value })
    kept.push(() => { if (had) Object.defineProperty(window, key, had); else delete window[key] })
  }
}
const mount = (html) => {
  page = document.createElement('div')
  page.id = 'root'
  page.innerHTML = html
  document.body.appendChild(page)
  kept.push(() => page.remove())
  return page
}
const rectOf = (el, rect) => { el.getBoundingClientRect = () => ({ top: 0, left: 0, width: 100, height: 20, right: 100, bottom: 20, ...rect }) }

beforeEach(() => {
  resetPageShot()
  pixel = { support: GREEN, snap: GREEN }
  tainted = false
  decodes = 0
  seen = { context: null, copy: null, svg: null, visited: [] }
  plan = (context) => walk(context)
  setWindow({ innerWidth: 1440, innerHeight: 900, devicePixelRatio: 1, scrollX: 0, scrollY: 0 })
  globalThis.scheduler = { yield: vi.fn(() => Promise.resolve()) }
  kept.push(() => { delete globalThis.scheduler })
  // the self-check's picture: an <img> that decodes, drawn on a canvas whose middle pixel the test decides
  HTMLImageElement.prototype.decode = function decode() { decodes += 1; return Promise.resolve() }
  kept.push(() => { delete HTMLImageElement.prototype.decode })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => {
    let drew = null
    return {
      drawImage(img) { drew = img },
      getImageData: () => ({ data: /scroll-snap/.test(drew?.src || '') ? pixel.snap : pixel.support }),
    }
  })
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(() => {
    if (tainted) throw new DOMException('The canvas has been tainted', 'SecurityError')
    return 'data:image/png;base64,AA=='
  })
  lib.createContext.mockReset().mockImplementation(async (node, options) => {
    seen.context = { node, options, timeout: options.timeout }
    return seen.context
  })
  lib.domToCanvas.mockReset().mockImplementation((context) => plan(context))
  lib.destroyContext.mockReset()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  vi.useRealTimers()
  while (kept.length) kept.pop()()
  document.documentElement.removeAttribute('data-privacy')
  document.documentElement.removeAttribute('data-sheet-docked')
  document.body.removeAttribute('style')
  vi.restoreAllMocks()
})

describe('a picture that works', () => {
  it('resolves the bytes, their size, how long it took, and what was masked', async () => {
    mount('<main><p id="mail">Signed in as m@local.dev</p><p data-private id="pnl">$1,204</p></main>')
    const canvas = fakeCanvas(1440, 900)
    plan = (context) => walk(context, { canvas })
    const out = await takePageShot()
    expect(out).toMatchObject({ ok: true, type: 'image/webp', width: 1440, height: 900, hideAmounts: true })
    expect(out.blob).toBeInstanceOf(Blob)
    expect(out.ms).toBeGreaterThan(0)
    expect(out.copyMs).toBeGreaterThan(0)
    expect(out.masked.always).toBeGreaterThan(0)
    expect(out.masked.amounts).toBeGreaterThan(0)
    // the canvas is emptied once its bytes are out
    expect([canvas.width, canvas.height]).toEqual([0, 0])
    expect(lib.createContext.mock.calls[0][0]).toBe(document.body)
  })

  it('`only`: one element is the whole picture, at its own size, and the mask still runs on it', async () => {
    mount('<aside id="other">mine</aside><section id="chart"><p data-private id="pnl">$1,204</p></section>')
    const el = page.querySelector('#chart')
    el.getBoundingClientRect = () => ({ top: 300, left: 2000, width: 800, height: 500 })
    const out = await takePageShot({ only: el, patient: true })
    expect(out.ok).toBe(true)
    const [node, options] = lib.createContext.mock.calls[0]
    expect(node).toBe(el)
    expect(options).toMatchObject({ width: 800, height: 500, style: { margin: '0', position: 'relative' } })
    expect(seen.copy.querySelector('#other')).toBeNull()
    expect(seen.copy.querySelector('#pnl').style.getPropertyValue('color')).toBe('transparent')
    // what lies inside it is measured from its own corner, not the screen's
    const far = (top) => { const d = document.createElement('div'); d.getBoundingClientRect = () => ({ top, left: 2000, width: 10, height: 10 }); return d }
    expect(options.filter(far(310))).toBe(true)
    expect(options.filter(far(300 + 500 + 65))).toBe(false)
  })

  it('⛔ the mask runs on the COPY: the copy shows bullets, the live page is as it was', async () => {
    mount('<main><p id="mail">Signed in as m@local.dev</p><p data-private id="pnl">$1,204</p></main>')
    const before = page.innerHTML
    await takePageShot()
    expect(seen.copy.querySelector('#mail').textContent).toBe('Signed in as •••••••••••')
    expect(seen.copy.querySelector('#pnl').style.getPropertyValue('color')).toBe('transparent')
    expect(page.innerHTML).toBe(before)
    expect(page.querySelector('#pnl').getAttribute('style')).toBeNull()
  })

  it('"Hide my amounts" off leaves amounts in the copy; privacy mode hides them all the same, and says so', async () => {
    mount('<main><p data-private id="pnl">$1,204</p></main>')
    const shown = await takePageShot({ hideAmounts: false })
    expect(shown.hideAmounts).toBe(false)
    expect(seen.copy.querySelector('#pnl').getAttribute('style')).toBeNull()
    document.documentElement.setAttribute('data-privacy', 'on')
    const hidden = await takePageShot({ hideAmounts: false })
    expect(hidden.hideAmounts).toBe(true)
    expect(seen.copy.querySelector('#pnl').style.getPropertyValue('color')).toBe('transparent')
  })

  it('the whole-page rule gets the page\'s path', async () => {
    window.history.pushState({}, '', '/portfolio-heat')
    kept.push(() => window.history.pushState({}, '', '/'))
    mount('<main><p id="row">Open risk 4,210</p></main>')
    await takePageShot()
    expect(seen.copy.querySelector('#row').textContent).toBe(`Open risk ${HIDDEN_AMOUNT}`)
  })

  it('the mask is handed each copy\'s ORIGINAL: a bar the page sized inline is hidden, an element it did not style is kept', async () => {
    mount('<main><section data-code="PERF"><div id="bar" style="width: 63%"></div><div id="spacer"></div><p id="gain">+$1,204</p></section></main>')
    const before = page.innerHTML
    // as the real library does, every copy carries a computed style: the copy alone cannot tell the bar from the spacer
    plan = (context) => walk(context, { computed: 'width: 120px; height: 8px' })
    const out = await takePageShot()
    expect(out.ok).toBe(true)
    expect(seen.copy.querySelector('#bar').style.getPropertyValue('visibility')).toBe('hidden')
    expect(seen.copy.querySelector('#spacer').style.getPropertyValue('visibility')).toBe('')
    expect(seen.copy.querySelector('#gain').textContent).toBe(HIDDEN_AMOUNT)
    expect(page.innerHTML).toBe(before)                      // read, never written
  })

  it('a chart drawn on a canvas is told apart in the copy (the copy is a plain image there)', async () => {
    mount('<main><canvas id="chart"></canvas><img id="logo" src="data:image/png;base64,AA=="></main>')
    Object.defineProperty(page.querySelector('#logo'), 'complete', { value: true })
    Object.defineProperty(page.querySelector('#logo'), 'naturalWidth', { value: 10 })
    await takePageShot()
    const images = [...seen.copy.querySelectorAll('img')]
    expect(images).toHaveLength(2)
    expect(images.filter((i) => i.hasAttribute('data-shot-canvas'))).toHaveLength(1)
    expect(seen.copy.querySelector('#logo').hasAttribute('data-shot-canvas')).toBe(false)
  })
})

describe('the options (C3 step 4)', () => {
  it('size, scale, margin 0, the app\'s style list with zoom, the 100 ms image wait, and its own context', async () => {
    mount('<main><p>Page</p></main>')
    document.body.style.background = 'rgb(14, 15, 13)'
    await takePageShot()
    const o = seen.context.options
    expect([o.width, o.height]).toEqual([1440, 900])
    expect(o.scale).toBe(fitScale(1440, 900, 1))
    expect(o.backgroundColor).toBe('rgb(14, 15, 13)')
    expect(o.style).toEqual({ margin: '0' })
    expect(o.includeStyleProperties).toEqual(['color', 'background-color', 'font-size', 'zoom', 'scrollbar-gutter', 'column-count'])
    expect(o.timeout).toBe(100)
    expect(SHOT.IMG_WAIT_MS).toBe(100)
    expect(o.autoDestruct).toBe(false)
    expect(o.fetch.placeholderImage).toMatch(/^data:image\/png;base64,/)
    // after it is made, the library's own limit on one resource
    expect(seen.context.timeout).toBe(3000)
  })

  it('snap holds: the library\'s own scroll handling is OFF; snap fails: it is on', async () => {
    mount('<main><p>Page</p></main>')
    await takePageShot()
    expect(seen.context.options.features).toEqual({ restoreScrollPosition: false })
    resetPageShot()
    pixel.snap = RED
    await takePageShot()
    expect(seen.context.options.features).toEqual({ restoreScrollPosition: true })
  })

  it('a scrolled window is put back by moving the copy', async () => {
    mount('<main><p>Page</p></main>')
    setWindow({ scrollX: 12, scrollY: 640 })
    await takePageShot()
    expect(seen.context.options.style).toEqual({ margin: '0', transform: 'translate(-12px, -640px)', transformOrigin: '0 0' })
  })

  it('a docked panel: the picture stops at its left edge', async () => {
    mount('<main><p>Page</p></main>')
    setWindow({ innerWidth: 1024, innerHeight: 768, devicePixelRatio: 2 })
    await takePageShot({ skipRight: 430 })
    const o = seen.context.options
    expect([o.width, o.height]).toEqual([594, 768])
    expect(o.scale).toBe(fitScale(594, 768, 2))
  })

  it('the picture document\'s one style sheet: no scrollbars the page does not show; privacy mode\'s own mask off', async () => {
    mount('<main><p>Page</p></main>')
    await takePageShot()
    const first = seen.svg.firstChild
    expect(first.localName).toBe('style')
    expect(first.textContent).toContain('*{scrollbar-width:none!important}*::-webkit-scrollbar{display:none!important;width:0!important;height:0!important}')
    expect(first.textContent).not.toContain('[data-private]::after')
    document.documentElement.setAttribute('data-privacy', 'on')
    await takePageShot()
    expect(seen.svg.firstChild.textContent).toContain('[data-private]::after{content:none!important}')
  })

  it('⛔ with amounts hidden, a private surface shows nothing through ::before or ::after (a number printed with content: attr(...))', async () => {
    mount('<main><section data-code="PERF"><b data-value="+1,204.50">P&amp;L</b></section></main>')
    const RULE = `[${BOOK_MARK}]::before,[${BOOK_MARK}]::after,[${BOOK_MARK}] *::before,[${BOOK_MARK}] *::after{content:none!important}`
    await takePageShot()
    expect(seen.svg.firstChild.textContent).toContain(RULE)
    // and the surface the rule speaks of is marked in the copy
    expect(seen.copy.querySelector('section').hasAttribute(BOOK_MARK)).toBe(true)
    // the switch off: the pseudo-elements stay, and nothing is marked
    await takePageShot({ hideAmounts: false })
    expect(seen.svg.firstChild.textContent).not.toContain(BOOK_MARK)
    expect(seen.copy.querySelector('section').hasAttribute(BOOK_MARK)).toBe(false)
    // the app's privacy mode hides them whatever the switch says
    document.documentElement.setAttribute('data-privacy', 'on')
    await takePageShot({ hideAmounts: false })
    expect(seen.svg.firstChild.textContent).toContain(RULE)
  })

  it('the scrollbar probe is off screen, marked so it is never pictured, and gone before the copy starts', async () => {
    mount('<main><p>Page</p></main>')
    const added = []
    const append = vi.spyOn(document.body, 'appendChild')
    await takePageShot()
    for (const [node] of append.mock.calls) added.push(node)
    expect(added).toHaveLength(1)
    expect(added[0].hasAttribute(SKIP_MARK)).toBe(true)
    expect(added[0].style.cssText).toMatch(/left: -200px/)
    expect(added[0].isConnected).toBe(false)
    expect(seen.visited).not.toContain(added[0])
    // measured once for the page session
    await takePageShot()
    expect(append.mock.calls).toHaveLength(1)
  })
})

describe('what is left out (C3 steps 3 and 5)', () => {
  const build = () => {
    mount('<main><p id="words">Page</p><div id="menu" data-report-skip=""><button id="menu-row">Report a problem</button></div><div id="card-in-root" data-report-skip=""><i id="card-in">x</i></div></main>')
    // a Sheet: its scrim and its panel are one child of <body>; what the panel put inside carries the mark
    const sheet = document.createElement('div')
    sheet.id = 'sheet-portal'
    sheet.innerHTML = '<div id="scrim"></div><div id="panel" data-sheet-panel=""><div data-sheet-body=""><div id="inside" data-report-skip=""><textarea id="report-text"></textarea></div></div></div>'
    document.body.appendChild(sheet)
    // the desktop card: itself a child of <body>
    const card = document.createElement('div')
    card.id = 'card'
    card.setAttribute(SKIP_MARK, '')
    card.innerHTML = '<textarea id="card-text"></textarea>'
    document.body.appendChild(card)
    kept.push(() => { sheet.remove(); card.remove() })
    return { sheet, card }
  }

  it('⛔ a Sheet\'s portal child is skipped WHOLE (scrim and panel); the card itself; inside #root the marked element alone', () => {
    const { sheet, card } = build()
    const skip = skipSet()
    expect(skip.has(sheet)).toBe(true)
    expect(skip.has(card)).toBe(true)
    expect(skip.has(page.querySelector('#menu'))).toBe(true)
    expect(skip.has(page.querySelector('#card-in-root'))).toBe(true)
    // never the app itself, and nothing else
    expect(skip.has(page)).toBe(false)
    expect(skip.size).toBe(4)
  })

  it('the copy holds the page and none of it: no scrim, no panel, no card, no Help menu', async () => {
    build()
    await takePageShot()
    const ids = [...seen.copy.querySelectorAll('[id]')].map((el) => el.id)
    expect(ids).toEqual(['root', 'words'])
    expect(seen.visited.map((el) => el.id).filter(Boolean)).toEqual(['root', 'words'])
  })

  it('an image that never loaded, and what is display:none, are not copied', async () => {
    mount('<main><img id="broken" src="x.png"><img id="fine" src="data:image/png;base64,AA=="><p id="gone" style="display:none">hidden</p><p id="here">shown</p></main>')
    Object.defineProperty(page.querySelector('#fine'), 'complete', { value: true })
    Object.defineProperty(page.querySelector('#fine'), 'naturalWidth', { value: 10 })
    Object.defineProperty(page.querySelector('#broken'), 'complete', { value: true })
    Object.defineProperty(page.querySelector('#broken'), 'naturalWidth', { value: 0 })
    await takePageShot()
    expect([...seen.copy.querySelectorAll('[id]')].map((el) => el.id)).toEqual(['root', 'fine', 'here'])
  })

  it('wholly below or right of the screen by more than 64 px: not copied. Above or left: ALWAYS copied', async () => {
    mount('<main><p id="above">a</p><p id="left">b</p><p id="just-below">c</p><p id="far-below">d</p><p id="far-right">e</p><p id="just-right">f</p></main>')
    const at = (id, rect) => rectOf(page.querySelector('#' + id), rect)
    at('above', { top: -5000, bottom: -4980 })
    at('left', { left: -9000, right: -8900 })
    at('just-below', { top: 900 + 63 })
    at('far-below', { top: 900 + 64 })
    at('far-right', { left: 1440 + 64 })
    at('just-right', { left: 1440 + 63 })
    expect(SHOT.MARGIN).toBe(64)
    await takePageShot()
    expect([...seen.copy.querySelectorAll('p')].map((el) => el.id)).toEqual(['above', 'left', 'just-below', 'just-right'])
  })
})

describe('a scrolled box is put back with scroll snap (C3 step 6)', () => {
  const scrolledList = () => {
    // (jsdom computes no `position`, so the rows say theirs; a browser always reports one)
    mount('<main><div id="list"><p id="row-a" style="position: static">a</p><p id="pinned" style="position: absolute">pinned</p>'
      + '<p id="row-b" style="position: relative">b</p><p id="row-c" style="position: static">c</p></div></main>')
    const list = page.querySelector('#list')
    Object.defineProperty(list, 'scrollTop', { value: 120 })
    rectOf(list, { top: 100, height: 300 })
    // the list is scrolled 120 px: row-a has left its top edge, row-b straddles it. A pinned child sits at the edge
    // too, and is never the one the box snaps to (it does not scroll with the rest).
    rectOf(page.querySelector('#row-a'), { top: -20, height: 100 })
    rectOf(page.querySelector('#pinned'), { top: 100, height: 30 })
    rectOf(page.querySelector('#row-b'), { top: 80, height: 100 })
    rectOf(page.querySelector('#row-c'), { top: 180, height: 100 })
    return { on: watchScrollRules() }
  }
  /** What the capture wrote on a copy, by the original's id (only scroll rules: jsdom itself calls setProperty when
   *  it reads a style attribute). */
  function watchScrollRules() {
    const calls = []
    const real = CSSStyleDeclaration.prototype.setProperty
    vi.spyOn(CSSStyleDeclaration.prototype, 'setProperty').mockImplementation(function setProperty(...args) {
      calls.push({ style: this, args })
      return real.apply(this, args)
    })
    return (id) => calls.filter((c) => c.style === seen.copy.querySelector('#' + id).style && /^scroll-/.test(c.args[0])).map((c) => c.args)
  }

  it('the box snaps, and the child at the scroll position carries the offset', async () => {
    const { on } = scrolledList()
    expect((await takePageShot()).ok).toBe(true)
    expect(on('list')).toEqual(expect.arrayContaining([['scroll-snap-type', 'y mandatory', 'important'], ['scroll-padding', '0px', 'important']]))
    expect(on('row-b')).toEqual(expect.arrayContaining([['scroll-snap-align', 'start', 'important'], ['scroll-margin-top', '-20px', 'important']]))
    expect(on('row-a')).toEqual([['scroll-snap-align', 'none', 'important']])
    expect(on('row-c')).toEqual([['scroll-snap-align', 'none', 'important']])
    expect(on('pinned')).toEqual([['scroll-snap-align', 'none', 'important']])
  })

  it('a box scrolled sideways snaps on x and carries the offset on its left; one scrolled both ways snaps on both', async () => {
    mount('<main><div id="strip"><p id="col-a" style="position: static">a</p><p id="col-b" style="position: static">b</p></div>'
      + '<div id="grid"><p id="cell-a" style="position: static">a</p><p id="cell-b" style="position: static">b</p></div></main>')
    const strip = page.querySelector('#strip')
    Object.defineProperty(strip, 'scrollLeft', { value: 150 })
    rectOf(strip, { left: 40, width: 400 })
    // scrolled 150 px to the right: col-a (0 to 100) has gone, col-b (100 to 300) straddles the left edge
    rectOf(page.querySelector('#col-a'), { left: -110, width: 100 })
    rectOf(page.querySelector('#col-b'), { left: -10, width: 200 })
    const grid = page.querySelector('#grid')
    Object.defineProperty(grid, 'scrollLeft', { value: 150 })
    Object.defineProperty(grid, 'scrollTop', { value: 60 })
    rectOf(grid, { left: 40, top: 500, width: 400, height: 300 })
    rectOf(page.querySelector('#cell-a'), { left: -110, top: 440, width: 100, height: 40 })
    rectOf(page.querySelector('#cell-b'), { left: -10, top: 470, width: 200, height: 100 })
    const on = watchScrollRules()
    expect((await takePageShot()).ok).toBe(true)
    expect(on('strip')).toEqual(expect.arrayContaining([['scroll-snap-type', 'x mandatory', 'important']]))
    expect(on('col-b')).toEqual([['scroll-snap-align', 'start', 'important'], ['scroll-margin', '0px', 'important'], ['scroll-margin-left', '-50px', 'important']])
    expect(on('col-a')).toEqual([['scroll-snap-align', 'none', 'important']])
    expect(on('grid')).toEqual(expect.arrayContaining([['scroll-snap-type', 'both mandatory', 'important']]))
    expect(on('cell-b')).toEqual([['scroll-snap-align', 'start', 'important'], ['scroll-margin', '0px', 'important'],
      ['scroll-margin-top', '-30px', 'important'], ['scroll-margin-left', '-50px', 'important']])
  })

  it('where the browser does not honour snap in a picture, nothing of it is written', async () => {
    pixel.snap = RED
    const { on } = scrolledList()
    expect((await takePageShot()).ok).toBe(true)
    expect(on('list')).toEqual([])
    expect(on('row-b')).toEqual([])
  })
})

describe('⛔ it stops, and says why', () => {
  const heavy = () => mount('<main>' + '<p>row</p>'.repeat(12) + '</main>')
  const fake = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] })

  it('slow: an automatic picture whose copy is not done in 2 s is stopped, and its context destroyed', async () => {
    heavy()
    await shotSelfCheck()
    fake()
    plan = (context) => walk(context, { perNode: 300 })
    const out = await takePageShot()
    expect(out).toEqual({ ok: false, reason: 'slow' })
    expect(SHOT.COPY_BUDGET_MS).toBe(2000)
    // it stopped at the first checkpoint past 2 s: 7 elements at 300 ms each, not all 14
    expect(seen.visited.length).toBe(7)
    expect(lib.destroyContext).toHaveBeenCalledTimes(1)
    expect(lib.destroyContext).toHaveBeenCalledWith(seen.context)
    expect(shotErrors()).toBe(0)
  })

  it('the 2 s rule is the COPY\'s: once the copy is whole, drawing it may run on towards the 4 s stop', async () => {
    mount('<main><p>Page</p></main>')
    await shotSelfCheck()
    fake()
    // the copy is whole at once; fonts and images then take 2.5 s before the next checkpoint
    plan = (context) => {
      const embed = context.options.onEmbedNode
      context.options.onEmbedNode = (root) => { vi.advanceTimersByTime(2500); return embed(root) }
      return walk(context)
    }
    const out = await takePageShot()
    expect(out.ok).toBe(true)
    expect(out.copyMs).toBeLessThan(SHOT.COPY_BUDGET_MS)
    expect(out.ms).toBeGreaterThanOrEqual(2500)
  })

  it('a picture the member asked for has no 2 s rule', async () => {
    heavy()
    await shotSelfCheck()
    fake()
    plan = (context) => walk(context, { perNode: 300 })
    const out = await takePageShot({ manual: true })
    expect(out.ok).toBe(true)
    expect(out.copyMs).toBe(14 * 300)
    expect(lib.destroyContext).toHaveBeenCalledTimes(1)
  })

  it('timeout: no picture 4 s after the start, and a canvas that still arrives is emptied and dropped', async () => {
    mount('<main><p>Page</p></main>')
    await shotSelfCheck()
    fake()
    const late = fakeCanvas()
    let arrive
    plan = (context) => walk(context, { canvas: late, beforeDraw: () => new Promise((resolve) => { arrive = resolve }) })
    let out = null
    takePageShot().then((r) => { out = r })
    await vi.advanceTimersByTimeAsync(3999)
    expect(out).toBeNull()
    await vi.advanceTimersByTimeAsync(1)
    expect(out).toEqual({ ok: false, reason: 'timeout' })
    expect(SHOT.HARD_STOP_MS).toBe(4000)
    expect(lib.destroyContext).toHaveBeenCalledTimes(1)
    arrive()
    await vi.advanceTimersByTimeAsync(0)
    expect([late.width, late.height]).toEqual([0, 0])
  })

  it('timeout at 8 s when the member asked for it', async () => {
    mount('<main><p>Page</p></main>')
    await shotSelfCheck()
    fake()
    plan = (context) => walk(context, { beforeDraw: () => new Promise(() => {}) })
    let out = null
    takePageShot({ manual: true }).then((r) => { out = r })
    await vi.advanceTimersByTimeAsync(7999)
    expect(out).toBeNull()
    await vi.advanceTimersByTimeAsync(1)
    expect(out).toEqual({ ok: false, reason: 'timeout' })
    expect(SHOT.MANUAL_STOP_MS).toBe(8000)
    expect(lib.destroyContext).toHaveBeenCalledTimes(1)
  })

  it('a copy that runs past the hard stop is stopped at its next checkpoint', async () => {
    heavy()
    await shotSelfCheck()
    fake()
    plan = (context) => walk(context, { perNode: 700 })
    expect(await takePageShot({ manual: true })).toEqual({ ok: false, reason: 'timeout' })
    expect(seen.visited.length).toBe(12)             // 12 x 700 ms is past 8 s; the 13th was never copied
  })

  it('aborted: a signal already aborted takes nothing at all', async () => {
    mount('<main><p>Page</p></main>')
    const ctrl = new AbortController()
    ctrl.abort()
    expect(await takePageShot({ signal: ctrl.signal })).toEqual({ ok: false, reason: 'aborted' })
    expect(lib.createContext).not.toHaveBeenCalled()
  })

  it('aborted while the page is being copied: stopped at the next checkpoint, context destroyed', async () => {
    heavy()
    const ctrl = new AbortController()
    lib.createContext.mockImplementation(async (node, options) => {
      seen.context = { node, options }
      const each = options.onCloneEachNode
      let n = 0
      options.onCloneEachNode = (copy) => { n += 1; if (n === 3) ctrl.abort(); return each(copy) }
      return seen.context
    })
    expect(await takePageShot({ signal: ctrl.signal })).toEqual({ ok: false, reason: 'aborted' })
    expect(seen.visited.length).toBeLessThan(14)
    expect(lib.destroyContext).toHaveBeenCalledTimes(1)
  })

  it('aborted while it is being drawn: resolved at once, context destroyed, the listener taken off the signal', async () => {
    mount('<main><p>Page</p></main>')
    const ctrl = new AbortController()
    const off = vi.spyOn(ctrl.signal, 'removeEventListener')
    const late = fakeCanvas()
    let arrive
    let drawing
    const reached = new Promise((resolve) => { drawing = resolve })
    plan = (context) => walk(context, { canvas: late, beforeDraw: () => new Promise((resolve) => { arrive = resolve; drawing() }) })
    const taking = takePageShot({ signal: ctrl.signal })
    await reached
    ctrl.abort()
    expect(await taking).toEqual({ ok: false, reason: 'aborted' })
    expect(lib.destroyContext).toHaveBeenCalledTimes(1)
    expect(off).toHaveBeenCalledWith('abort', expect.any(Function))
    arrive()
    await new Promise((resolve) => { setTimeout(resolve, 0) })
    expect([late.width, late.height]).toEqual([0, 0])
    expect(shotErrors()).toBe(0)
  })
})

describe('the copy is paced, and the last step waits for a pause in typing', () => {
  it('gives the page back once a slice is used up (30 ms; 100 ms when the member asked)', async () => {
    mount('<main>' + '<p>row</p>'.repeat(10) + '</main>')
    await shotSelfCheck()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] })
    plan = (context) => walk(context, { perNode: 20 })
    await takePageShot()
    const auto = globalThis.scheduler.yield.mock.calls.length
    globalThis.scheduler.yield.mockClear()
    await takePageShot({ manual: true })
    const manual = globalThis.scheduler.yield.mock.calls.length
    expect([SHOT.SLICE_MS, SHOT.MANUAL_SLICE_MS]).toEqual([30, 100])
    // 12 elements at 20 ms each, the first checkpoint at 60 ms (the two wrappers are copied after their rows):
    // a 30 ms slice is used up at 60, 100, 140, 180 and 220 ms; a 100 ms slice at 120 and 240 ms
    expect(auto).toBe(5)
    expect(manual).toBe(2)
  })

  it('automatic: the drawing waits until the last keystroke is 300 ms old, a second at most', async () => {
    mount('<main><p>Page</p></main>')
    await shotSelfCheck()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] })
    let typed = 0
    let hook = null
    plan = async (context) => { hook = context.options.onEmbedNode; return walk(context) }
    // typed 100 ms ago: 200 ms to wait
    typed = performance.now() - 100
    let out = null
    takePageShot({ typedAt: () => typed }).then((r) => { out = r })
    await vi.advanceTimersByTimeAsync(199)
    expect(out).toBeNull()
    await vi.advanceTimersByTimeAsync(2)
    expect(out.ok).toBe(true)
    // typing that never pauses holds it for 1 s and no longer
    let done = false
    typed = performance.now()
    const keepTyping = setInterval(() => { typed = performance.now() }, 50)
    Promise.resolve(hook()).then(() => { done = true })
    await vi.advanceTimersByTimeAsync(999)
    expect(done).toBe(false)
    await vi.advanceTimersByTimeAsync(60)
    expect(done).toBe(true)
    clearInterval(keepTyping)
    expect([SHOT.TYPING_QUIET_MS, SHOT.TYPING_WAIT_MS]).toEqual([300, 1000])
  })

  it('asked for by button: no wait at all', async () => {
    mount('<main><p>Page</p></main>')
    let waited = 'unset'
    plan = async (context) => { waited = context.options.onEmbedNode(); return walk(context) }
    await takePageShot({ manual: true, typedAt: () => performance.now() })
    expect(waited).toBeUndefined()
  })
})

describe('the self-check (C6)', () => {
  it('a browser that cannot draw a page into a picture: unsupported, and nothing is tried', async () => {
    mount('<main><p>Page</p></main>')
    pixel.support = RED
    expect(await shotSelfCheck()).toEqual({ ok: false, snap: false })
    expect(await takePageShot()).toEqual({ ok: false, reason: 'unsupported' })
    expect(await takePageShot({ manual: true })).toEqual({ ok: false, reason: 'unsupported' })
    expect(lib.createContext).not.toHaveBeenCalled()
    expect(shotErrors()).toBe(0)
  })

  it('a browser that will not let the canvas be read back (it taints it): unsupported', async () => {
    tainted = true
    expect(await shotSelfCheck()).toEqual({ ok: false, snap: false })
    expect(await takePageShot()).toEqual({ ok: false, reason: 'unsupported' })
  })

  it('works out the answer once for the page session', async () => {
    expect(await shotSelfCheck()).toEqual({ ok: true, snap: true })
    const after = decodes
    expect(after).toBe(2)
    mount('<main><p>Page</p></main>')
    await takePageShot()
    await takePageShot()
    expect(decodes).toBe(after)
  })

  it('a picture that never decodes is given up after its 500 ms', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] })
    HTMLImageElement.prototype.decode = () => new Promise(() => {})
    let out = null
    shotSelfCheck().then((r) => { out = r })
    await vi.advanceTimersByTimeAsync(499)
    expect(out).toBeNull()
    await vi.advanceTimersByTimeAsync(1)
    expect(out).toEqual({ ok: false, snap: false })
  })
})

describe('⛔ the mask fails closed: a copy that was not masked gives no picture', () => {
  const PRIVATE = '<main><p id="mail">Signed in as m@local.dev</p><section data-code="DROP"><p>A drop would cost about $4,820</p></section></main>'

  it.each([
    ['"Hide my amounts" on', { hideAmounts: true }],
    ['"Hide my amounts" off (the always-on rules run in the same hook)', { hideAmounts: false }],
    ['asked for by button', { hideAmounts: true, manual: true }],
  ])('a library that draws without calling the hook, %s: unmasked, and the canvas is emptied', async (_name, options) => {
    mount(PRIVATE)
    const canvas = fakeCanvas(1440, 900)
    plan = (context) => walk(context, { canvas, hook: false })
    const out = await takePageShot(options)
    expect(out).toEqual({ ok: false, reason: 'unmasked' })
    expect(out.blob).toBeUndefined()                         // there is NO picture: nothing to show, nothing to send
    expect([canvas.width, canvas.height]).toEqual([0, 0])
    // the copy it drew from still shows everything: this is what must never be handed over
    expect(seen.copy.textContent).toContain('m@local.dev')
    expect(seen.copy.textContent).toContain('$4,820')
    expect(lib.destroyContext).toHaveBeenCalledTimes(1)
  })

  it('a canvas that arrives with no copy made at all: unmasked', async () => {
    mount(PRIVATE)
    const canvas = fakeCanvas()
    plan = async () => canvas
    await expect(takePageShot()).resolves.toEqual({ ok: false, reason: 'unmasked' })
    expect([canvas.width, canvas.height]).toEqual([0, 0])
  })

  it('a mask that throws: the capture ends there, with no picture', async () => {
    mount(PRIVATE)
    const broken = { querySelectorAll() { throw new Error('not a copy') } }
    plan = async (context) => { await context.options.onCloneNode(broken); return fakeCanvas() }
    await expect(takePageShot()).resolves.toEqual({ ok: false, reason: 'error' })
  })

  it('a mask that throws inside a library that swallows it: still no picture', async () => {
    mount(PRIVATE)
    const canvas = fakeCanvas()
    const broken = { querySelectorAll() { throw new Error('not a copy') } }
    plan = async (context) => {
      try { await context.options.onCloneNode(broken) } catch { /* a library that goes on regardless */ }
      return canvas
    }
    await expect(takePageShot()).resolves.toEqual({ ok: false, reason: 'unmasked' })
    expect([canvas.width, canvas.height]).toEqual([0, 0])
  })

  it('it is not counted as a thrown capture, and the next one that is masked works', async () => {
    mount(PRIVATE)
    plan = (context) => walk(context, { hook: false })
    await takePageShot()
    expect(shotErrors()).toBe(0)
    plan = (context) => walk(context)
    const out = await takePageShot()
    expect(out.ok).toBe(true)
    expect(seen.copy.textContent).not.toMatch(/m@local\.dev|4,820/)
  })

  it('nothing is written with console.error', async () => {
    mount(PRIVATE)
    plan = (context) => walk(context, { hook: false })
    await takePageShot()
    expect(console.error).not.toHaveBeenCalled()
  })
})

describe('⛔ it never rejects and never writes an error', () => {
  it('the library throws while making its context: error, counted', async () => {
    mount('<main><p>Page</p></main>')
    lib.createContext.mockRejectedValue(new Error('boom'))
    await expect(takePageShot()).resolves.toEqual({ ok: false, reason: 'error' })
    expect(shotErrors()).toBe(1)
    expect(lib.destroyContext).not.toHaveBeenCalled()
  })

  it('the library throws while drawing: error, and the context is destroyed', async () => {
    mount('<main><p>Page</p></main>')
    plan = async () => { throw new TypeError('cannot draw') }
    await expect(takePageShot()).resolves.toEqual({ ok: false, reason: 'error' })
    expect(lib.destroyContext).toHaveBeenCalledTimes(1)
    await takePageShot()
    expect(shotErrors()).toBe(2)
  })

  it('a canvas that cannot be encoded: error', async () => {
    mount('<main><p>Page</p></main>')
    // neither the picture nor its smaller second try gives any bytes
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((cb) => cb(null))
    plan = (context) => walk(context, { canvas: { width: 1440, height: 900, toBlob(cb) { cb(null) } } })
    await expect(takePageShot()).resolves.toEqual({ ok: false, reason: 'error' })
    expect(shotErrors()).toBe(1)
  })

  it('a typedAt or a destroy that throws changes nothing', async () => {
    mount('<main><p>Page</p></main>')
    lib.destroyContext.mockImplementation(() => { throw new Error('gone') })
    const out = await takePageShot({ typedAt: () => { throw new Error('no') } })
    expect(out.ok).toBe(true)
  })

  it('nothing was written with console.error, in any of the cases above', async () => {
    mount('<main><p>Page</p></main>')
    lib.createContext.mockRejectedValueOnce(new Error('boom'))
    await takePageShot()
    pixel.support = RED
    resetPageShot()
    await takePageShot()
    expect(console.error).not.toHaveBeenCalled()
  })
})

// LAST in this file: it takes the capture library away and gives it back, which makes new copies of every module.
describe('the capture\'s code does not arrive', () => {
  it('{ ok: false, reason: "load" }: nothing rejects, nothing is counted as an error, and the next call asks again', async () => {
    mount('<main><p>Page</p></main>')
    vi.resetModules()
    vi.doMock('modern-screenshot', () => { throw new Error('offline') })
    const fresh = await import('./pageShot')
    await expect(fresh.preloadPageShot()).resolves.toBeUndefined()
    expect(await fresh.takePageShot()).toEqual({ ok: false, reason: 'load' })
    expect(fresh.shotErrors()).toBe(0)
    expect(lib.createContext).not.toHaveBeenCalled()
    // back online: the same page session asks for the code again, and takes the picture
    vi.doMock('modern-screenshot', () => ({ createContext: lib.createContext, domToCanvas: lib.domToCanvas, destroyContext: lib.destroyContext }))
    const out = await fresh.takePageShot()
    expect(out.ok).toBe(true)
    expect(lib.createContext).toHaveBeenCalledTimes(1)
    expect(console.error).not.toHaveBeenCalled()
  })
})
