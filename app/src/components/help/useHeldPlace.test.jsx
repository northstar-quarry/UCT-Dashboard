// useHeldPlace.js: a control that was pressed keeps its place on screen when what the press opened would have pushed
// it down the panel's scroller. jsdom lays nothing out, so each control's top is a number the test moves.
import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import useHeldPlace, { HOLD_MS, placeOf } from './useHeldPlace'

/** An element whose place in the scroller's content is `at.top`: on screen it is that, less what the scroller has
 *  scrolled (so scrolling by what a control moved puts it back, as in a browser). */
function placed(el, at) {
  el.getBoundingClientRect = () => {
    const top = at.top - (el.closest('[data-report-scroll], [data-sheet-body]')?.scrollTop || 0)
    return { top, bottom: top + 40, left: 0, right: 100, width: 100, height: 40 }
  }
  return el
}
function inScroller(attr = 'data-report-scroll') {
  const scroller = document.createElement('div')
  scroller.setAttribute(attr, '')
  const button = document.createElement('button')
  scroller.appendChild(button)
  document.body.appendChild(scroller)
  return { scroller, button }
}

afterEach(() => { cleanup(); document.body.innerHTML = ''; vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('placeOf', () => {
  it('pushed down by 80: the scroller scrolls down by 80, and the control is where it was', () => {
    const at = { top: 300 }
    const { scroller, button } = inScroller()
    const restore = placeOf(placed(button, at))
    at.top = 380
    restore()
    expect(scroller.scrollTop).toBe(80)
    expect(button.getBoundingClientRect().top).toBe(300)
    restore()                                         // back in place: asked again, it scrolls no further
    expect(scroller.scrollTop).toBe(80)
  })

  it('pulled up (what was above it closed): the scroller scrolls back up', () => {
    const at = { top: 500 }
    const { scroller, button } = inScroller()
    scroller.scrollTop = 200                          // on screen at 300
    const restore = placeOf(placed(button, at))
    at.top = 320                                      // 180 px of rows above it are gone
    restore()
    expect(scroller.scrollTop).toBe(20)
    expect(button.getBoundingClientRect().top).toBe(300)
  })

  it('it follows a layout that is still changing: each call scrolls by what is left', () => {
    const at = { top: 300 }
    const { scroller, button } = inScroller()
    const restore = placeOf(placed(button, at))
    at.top = 340
    restore()
    expect(scroller.scrollTop).toBe(40)
    at.top = 360                                      // the opening went on
    restore()
    expect(scroller.scrollTop).toBe(60)
  })

  it('a control that did not move, or moved by less than half a pixel, scrolls nothing', () => {
    const at = { top: 300 }
    const { scroller, button } = inScroller()
    const restore = placeOf(placed(button, at))
    restore()
    at.top = 300.4
    restore()
    expect(scroller.scrollTop).toBe(0)
  })

  it("the Sheet's own scroller counts too", () => {
    const at = { top: 100 }
    const { scroller, button } = inScroller('data-sheet-body')
    const restore = placeOf(placed(button, at))
    at.top = 128
    restore()
    expect(scroller.scrollTop).toBe(28)
  })

  it('a control in no scroller (a panel shorter than its limit, the card\'s foot): nothing to do', () => {
    const button = document.createElement('button')
    document.body.appendChild(button)
    expect(placeOf(placed(button, { top: 10 }))).toBeNull()
    expect(placeOf(null)).toBeNull()
    expect(placeOf({})).toBeNull()
  })
})

describe('the hook', () => {
  let frames, now
  const runFrame = () => act(() => { const due = frames.splice(0); for (const fn of due) fn() })
  beforeEach(() => {
    frames = []
    now = 1_000_000
    vi.stubGlobal('requestAnimationFrame', (fn) => { frames.push(fn); return frames.length })
    vi.stubGlobal('cancelAnimationFrame', () => { frames.length = 0 })
    vi.spyOn(Date, 'now').mockImplementation(() => now)
  })

  const at = { top: 300 }
  function Fold({ grows = 80 }) {
    const [open, setOpen] = useState(false)
    const hold = useHeldPlace()
    return (
      <div data-report-scroll="">
        {open ? <p>rows above</p> : null}
        <button ref={(el) => { if (el) placed(el, at) }}
          onClick={(e) => { hold(e.currentTarget); at.top += open ? -grows : grows; setOpen((v) => !v) }}>
          What we send
        </button>
      </div>
    )
  }
  const scroller = () => document.querySelector('[data-report-scroll]')

  it('the press is held in the same commit as the change: no frame is drawn with the control out of place', () => {
    at.top = 300
    render(<Fold />)
    fireEvent.click(screen.getByText('What we send'))
    expect(screen.getByText('rows above')).toBeTruthy()
    expect(scroller().scrollTop).toBe(80)             // before any animation frame has run
  })

  it('then it follows the opening frame by frame, and lets go after the hold', () => {
    at.top = 300
    render(<Fold />)
    fireEvent.click(screen.getByText('What we send'))
    expect(frames).toHaveLength(1)
    at.top += 10                                      // the region is still growing
    now += 16
    runFrame()
    expect(scroller().scrollTop).toBe(90)
    expect(frames).toHaveLength(1)
    now += HOLD_MS                                    // past the hold: this frame is the last
    runFrame()
    expect(frames).toHaveLength(0)
    const settled = scroller().scrollTop
    at.top += 50                                      // a later change is not this press's business
    runFrame()
    expect(scroller().scrollTop).toBe(settled)
  })

  it('a render with no press holds nothing', () => {
    at.top = 300
    const { rerender } = render(<Fold />)
    at.top = 400
    rerender(<Fold grows={20} />)
    expect(scroller().scrollTop).toBe(0)
    expect(frames).toHaveLength(0)
  })

  it('closing the panel stops the following', () => {
    at.top = 300
    const { unmount } = render(<Fold />)
    fireEvent.click(screen.getByText('What we send'))
    expect(frames).toHaveLength(1)
    unmount()
    expect(frames).toHaveLength(0)
  })

  it('the hold covers the fold\'s 160 ms opening', () => {
    expect(HOLD_MS).toBeGreaterThanOrEqual(160 + 3 * 17)
    expect(HOLD_MS).toBeLessThan(500)
  })
})
