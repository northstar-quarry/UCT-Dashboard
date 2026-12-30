// Where a list that opens while one writes stands: beside the caret, on screen, also when its rows change under it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import caretList from './caretList'

let size
let told // what the browser would call when the box changes its size
beforeEach(() => {
  size = { w: 200, h: 300 }
  told = null
  vi.stubGlobal('innerHeight', 800)
  vi.stubGlobal('innerWidth', 390)
  vi.stubGlobal('ResizeObserver', class { constructor(fn) { told = fn } observe() {} disconnect() { told = null } })
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(() => size.h)
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(() => size.w)
})
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); document.body.innerHTML = '' })

const at = (top, left = 20) => ({ top, bottom: top + 20, left })
const open = (caret) => { const rows = document.createElement('div'); const list = caretList(rows, 'wrap', caret); return { list, rows, box: list.box } }

describe('a list beside the caret', () => {
  it('opens under the line, and above it where there is no room below', () => {
    expect(open(() => at(100)).box.style.top).toBe('126px')
    expect(open(() => at(600)).box.style.top).toBe('294px') // 600 - 6 - 300
  })

  it('stays beside the caret when its rows get fewer or more', () => {
    const { box } = open(() => at(600))
    size.h = 40
    told()
    expect(box.style.top).toBe('626px') // it fits under the line again
    size.h = 200
    told()
    expect(box.style.top).toBe('394px')
  })

  it('never crosses the edges of the window', () => {
    expect(open(() => at(100, 380)).box.style.left).toBe('182px') // 390 - 200 - 8
    expect(open(() => at(100, -5)).box.style.left).toBe('8px')
    size.h = 780
    expect(open(() => at(400)).box.style.top).toBe('12px') // room neither above nor below: as low as it fits
  })

  it("opens above the line when a phone's keyboard covers what is below", () => {
    const seen = Object.assign(new EventTarget(), { offsetTop: 0, height: 800 })
    vi.stubGlobal('visualViewport', seen)
    const { box, list } = open(() => at(400))
    expect(box.style.top).toBe('426px')
    seen.height = 460
    seen.dispatchEvent(new Event('resize'))
    expect(box.style.top).toBe('94px') // 400 - 6 - 300
    list.close()
  })

  it('follows the note as it scrolls, and leaves nothing behind when it closes', () => {
    let top = 100
    const { box, rows, list } = open(() => at(top))
    expect(box.contains(rows)).toBe(true)
    top = 60
    window.dispatchEvent(new Event('scroll'))
    expect(box.style.top).toBe('86px')
    list.close()
    expect(document.body.children).toHaveLength(0)
    top = 10
    window.dispatchEvent(new Event('scroll'))
    expect(box.style.top).toBe('86px')
    expect(told).toBeNull()
  })

  it('stays where it is while the caret cannot be measured', () => {
    let caret = at(100)
    const { box, list } = open(() => caret)
    caret = null
    list.place()
    expect(box.style.top).toBe('126px')
  })
})
