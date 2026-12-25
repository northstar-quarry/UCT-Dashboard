// Release 4: a panel opened from inside a layer of the PAGE that is drawn above every Sheet is lifted above that layer.
// The case that showed it on a real phone: Create Indicator's panel is a bottom sheet inside the chart (z 8500), in the
// same place as the report panel's own bottom sheet (z 1000), and "Report issue" opened the panel underneath it.
// (ReportFrame.test.jsx holds the rule for a layer that is a portal on the body, such as the ticker popup.)
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { __resetSheetHistory } from '../mobile/useSheetHistory'
import ReportFrame from './ReportFrame'
import { narrow, restoreWindow, wide } from './testing/reportWindow'

const made = []
beforeEach(() => { __resetSheetHistory(); wide() })
afterEach(() => {
  cleanup(); restoreWindow(); document.body.style.overflow = ''
  while (made.length) made.pop().remove()
})

const dialog = () => screen.getByRole('dialog')
const scrim = () => document.querySelector('[data-sheet-panel]').parentElement
const frame = (props) => (
  <ReportFrame title="Report a problem" onClose={() => {}} {...props}><textarea aria-label="Words" /></ReportFrame>
)

/** The app's own root. */
function appRoot() {
  const root = document.createElement('div')
  root.id = 'root'
  document.body.appendChild(root)
  made.push(root)
  return root
}
/** A box inside `parent` with the given inline styles (inline is where jsdom reads them). */
function box(parent, styles = {}) {
  const el = document.createElement('div')
  Object.assign(el.style, styles)
  parent.appendChild(el)
  return el
}
/** A control inside `parent`. */
function control(parent, label = 'Report issue') {
  const button = document.createElement('button')
  button.textContent = label
  parent.appendChild(button)
  return button
}
/** The page with Create Indicator's panel in it, as on a phone: a chart area, the studio's layer, the control. */
function studioOpener(z = 8500) {
  const chart = box(appRoot(), { position: 'relative' })
  const dock = box(chart, { position: 'absolute', zIndex: String(z) })
  return control(box(dock, { position: 'absolute' }))
}
/** What both layouts got from one opener: the card's inline z-index, then the bottom sheet's scrim's. */
function both(makeOpener) {
  const first = render(frame({ returnTo: makeOpener() }))
  const card = dialog().style.zIndex
  first.unmount()
  while (made.length) made.pop().remove()
  narrow()
  render(frame({ returnTo: makeOpener() }))
  return { card, sheet: scrim().style.zIndex }
}

describe('⛔ opened from inside a layer of the page drawn above every Sheet (Create Indicator on a phone)', () => {
  it('the bottom sheet: its scrim is one above that layer, so the panel is not under it', () => {
    narrow()
    render(frame({ returnTo: studioOpener(8500) }))
    expect(scrim().style.zIndex).toBe('8501')
  })

  it('the card: one above that layer too', () => {
    render(frame({ returnTo: studioOpener(8500) }))
    expect(dialog().hasAttribute('data-report-card')).toBe(true)
    expect(dialog().style.zIndex).toBe('8501')
  })

  it('the docked pane the same', () => {
    narrow({ dock: true })
    render(frame({ returnTo: studioOpener(8500) }))
    expect(dialog().className).toMatch(/panel_docked/)
    expect(scrim().style.zIndex).toBe('8501')
  })

  it('no opener named: the layer that holds focus as the panel opens', () => {
    narrow()
    const inside = studioOpener(8500)
    inside.focus()
    render(frame({}))
    expect(scrim().style.zIndex).toBe('8501')
  })

  it('CONTROL: a control of the page in no layer leaves both rungs alone (no inline z-index at all)', () => {
    expect(both(() => control(box(box(appRoot(), { position: 'relative' }))))).toEqual({ card: '', sheet: '' })
  })

  it('a layer of the page at or under the Sheet rung lifts nothing: those rungs are as they were', () => {
    expect(both(() => studioOpener(1000))).toEqual({ card: '', sheet: '' })
    while (made.length) made.pop().remove()
    cleanup(); wide()
    // the studio docked beside a desktop chart (z 40), a drawer (z 400), the phone dock (z 370)
    expect(both(() => studioOpener(40))).toEqual({ card: '', sheet: '' })
    while (made.length) made.pop().remove()
    cleanup(); wide()
    expect(both(() => studioOpener(400))).toEqual({ card: '', sheet: '' })
    while (made.length) made.pop().remove()
    cleanup(); wide()
    // and the first one over it is climbed
    expect(both(() => studioOpener(1001))).toEqual({ card: '1002', sheet: '1002' })
  })

  it('the OUTERMOST layer decides: a high layer held inside a low one is drawn at the low one', () => {
    expect(both(() => {
      const outer = box(appRoot(), { position: 'relative', zIndex: '5' })
      return control(box(outer, { position: 'absolute', zIndex: '8500' }))
    })).toEqual({ card: '', sheet: '' })
    while (made.length) made.pop().remove()
    cleanup(); wide()
    expect(both(() => {
      const outer = box(appRoot(), { position: 'absolute', zIndex: '8500' })
      return control(box(outer, { position: 'relative', zIndex: '2' }))
    })).toEqual({ card: '8501', sheet: '8501' })
  })

  it('a layer held by an ancestor that makes its own layer with no z-index (a transform) is drawn at the page level', () => {
    for (const held of [{ transform: 'translate(0px, 10px)' }, { opacity: '0.5' }, { filter: 'blur(1px)' }, { isolation: 'isolate' }]) {
      expect(both(() => {
        const holder = box(appRoot(), held)
        return control(box(holder, { position: 'absolute', zIndex: '8500' }))
      }), JSON.stringify(held)).toEqual({ card: '', sheet: '' })
      while (made.length) made.pop().remove()
      cleanup(); wide()
    }
    // CONTROL: the same ancestor INSIDE the layer changes nothing, and neither does one that is not a layer
    expect(both(() => {
      const dock = box(appRoot(), { position: 'absolute', zIndex: '8500' })
      return control(box(dock, { transform: 'translate(0px, 10px)' }))
    })).toEqual({ card: '8501', sheet: '8501' })
    while (made.length) made.pop().remove()
    cleanup(); wide()
    expect(both(() => {
      const holder = box(appRoot(), { transform: 'none', opacity: '1', filter: 'none' })
      return control(box(holder, { position: 'absolute', zIndex: '8500' }))
    })).toEqual({ card: '8501', sheet: '8501' })
  })

  it('a z-index on a box that is not positioned is not a layer', () => {
    expect(both(() => control(box(appRoot(), { position: 'static', zIndex: '8500' })))).toEqual({ card: '', sheet: '' })
  })

  it('an opener inside another open sheet is not read by this rule: the sheets stack as before', () => {
    // a sheet's scrim on the body (lifted to 2000), its panel, and a control in it
    const makeOpener = () => {
      const other = box(document.body, { position: 'fixed', zIndex: '2000' })
      made.push(other)
      const panel = box(other)
      panel.setAttribute('data-sheet-panel', '')
      return control(panel, 'inside a sheet')
    }
    narrow()
    render(frame({ returnTo: makeOpener(), overModal: true }))
    const mine = [...document.querySelectorAll('[data-sheet-panel]')].find((p) => p.querySelector('textarea'))
    expect(mine.parentElement.style.zIndex).toBe('')
  })

  it('CONTROL: a layer that is a portal on the body is still read by the first rule (the ticker popup, 8600)', () => {
    const makeOpener = () => {
      const popup = box(document.body, { position: 'fixed', zIndex: '8600' })
      made.push(popup)
      return control(popup, 'inside the popup')
    }
    expect(both(makeOpener)).toEqual({ card: '8601', sheet: '8601' })
    while (made.length) made.pop().remove()
    cleanup(); wide()
    // and a low portal is not rescued by the page rule: the card climbs it, the Sheet is already above
    const low = () => {
      const layer = box(document.body, { position: 'fixed', zIndex: '500' })
      made.push(layer)
      return control(layer, 'inside a low layer')
    }
    expect(both(low)).toEqual({ card: '501', sheet: '' })
  })

  it('an opener that has left the page lifts nothing (and does not throw)', () => {
    const gone = studioOpener(8500)
    gone.remove()
    narrow()
    expect(() => render(frame({ returnTo: gone }))).not.toThrow()
    expect(scrim().style.zIndex).toBe('')
  })
})
