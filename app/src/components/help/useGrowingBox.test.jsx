// The report's text box grows with the words (2026-12-26). A browser with field-sizing does it from the stylesheet
// alone; this is the other kind, where useGrowingBox.js sets the height. jsdom lays nothing out, so the box's
// measurements are given by hand.
import { useRef } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import useGrowingBox from './useGrowingBox'

const realCSS = globalThis.CSS
function Box({ value, measure }) {
  const ref = useRef(null)
  useGrowingBox(ref, value, 'card')
  return (
    <div data-report-scroll="">
      <textarea ref={(el) => { ref.current = el; if (el) measure(el) }} value={value} readOnly />
    </div>
  )
}
/** A box whose content is `content` px tall, inside a 2 px border. */
const sized = (content) => (el) => {
  Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => content() })
  Object.defineProperty(el, 'offsetHeight', { configurable: true, get: () => 118 })
  Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => 116 })
}
const box = () => document.querySelector('textarea')

afterEach(() => { cleanup(); globalThis.CSS = realCSS; vi.restoreAllMocks() })

describe('a browser without field-sizing', () => {
  it('the box is as tall as its words, borders included, and again after each change', () => {
    globalThis.CSS = { supports: () => false }
    let content = 116
    const view = render(<Box value="a" measure={sized(() => content)} />)
    expect(box().style.height).toBe('118px')
    content = 210
    view.rerender(<Box value={'a\n'.repeat(8)} measure={sized(() => content)} />)
    expect(box().style.height).toBe('212px')
    content = 116
    view.rerender(<Box value="" measure={sized(() => content)} />)
    expect(box().style.height).toBe('118px')                 // and it comes back down when words are deleted
  })

  it('a window that changes width: the words wrap differently, and the height is set again without a keystroke', () => {
    globalThis.CSS = { supports: () => false }
    let content = 116
    const view = render(<Box value="a long line of words" measure={sized(() => content)} />)
    expect(box().style.height).toBe('118px')
    content = 180                                            // narrower: the same words take more lines
    act(() => { window.dispatchEvent(new Event('resize')) })
    expect(box().style.height).toBe('182px')
    view.unmount()
    content = 300
    expect(() => window.dispatchEvent(new Event('resize'))).not.toThrow()   // and it stops listening when the box goes
  })

  it('where the browser grows the box itself, a change of width is left to it', () => {
    globalThis.CSS = { supports: () => true }
    const add = vi.spyOn(window, 'addEventListener')
    render(<Box value="a" measure={sized(() => 210)} />)
    expect(add.mock.calls.filter(([type]) => type === 'resize')).toEqual([])
    expect(box().style.height).toBe('')
  })

  it('a box that is not laid out keeps the stylesheet\'s own height', () => {
    globalThis.CSS = { supports: () => false }
    render(<Box value="a" measure={sized(() => 0)} />)
    expect(box().style.height).toBe('')
  })

  it('⛔ nothing jumps: the panel\'s scroller is put back where it was', () => {
    globalThis.CSS = { supports: () => false }
    let top = 64
    let pulls = false
    // measuring makes the box short for a moment, and a scroller near its end is pulled up by it
    const measure = sized(() => { if (pulls) top = 20; return 210 })
    const view = render(<Box value="a" measure={measure} />)
    const scroller = document.querySelector('[data-report-scroll]')
    const put = vi.fn((v) => { top = v })
    Object.defineProperty(scroller, 'scrollTop', { configurable: true, get: () => top, set: put })
    pulls = true
    view.rerender(<Box value={'a\n'.repeat(8)} measure={measure} />)
    expect(put).toHaveBeenCalledWith(64)
    expect(top).toBe(64)
  })
})

describe('a browser with field-sizing', () => {
  it('the stylesheet does it: no height is set from here', () => {
    globalThis.CSS = { supports: (prop, value) => prop === 'field-sizing' && value === 'content' }
    render(<Box value={'a\n'.repeat(8)} measure={sized(() => 210)} />)
    expect(box().style.height).toBe('')
  })
})
