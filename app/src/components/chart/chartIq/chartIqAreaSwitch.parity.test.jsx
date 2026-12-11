// app/src/components/chart/chartIq/chartIqAreaSwitch.parity.test.jsx
//
// ─── CHART IQ'S AREA ROWS RENDER THE SHARED Switch, AND NOTHING A MEMBER CAN SEE CHANGED ──────────────────────────────
//
// #4717 drew each area row as a hand-rolled `<button role="switch">` holding the ✓ square, the name and the glyph; the
// form-control census (formControls.census.test.js) forbids a new hand-rolled switch. The rows now render
// components/ui/Switch in its explicit row mode (`knob={false}`, the row's content as children).
//
// ⛔ THE ORACLE IS THE RETIRED ROW, RESTATED ONCE, HERE: `oldRow` is #4717's JSX verbatim, built from the panel's own CSS
// module, SoftSquare and AreaGlyph. It was run GREEN against the hand-rolled rows BEFORE they were migrated, then kept.
// Two comparisons per row, on and off, popover and sheet: Node.isEqualNode (the DOM spec's "same node": element, every
// attribute and value, children) and the outerHTML string with each element's attributes in sorted order (exact class
// text and markup). The ONE serialized difference, approved 12-11: Switch writes `class` before the caller's data-*
// attributes (#4717 wrote it after). Attribute order is not part of node equality and changes no CSS, layout, a11y
// tree or query; reordering it inside Switch would move the serialization of every existing caller.
// The ONE added attribute, approved 12-11: `aria-label` on each row button, equal to the row's visible name, char for
// char. The form-control census reads a primitive's name from aria-label / labelledby / title only (never its children),
// so the row needs it to stay a named control; the accessible name it gives is the name the row already had (pinned
// below, every row, against the oracle's own computed name). The identity is asserted with that one attribute removed.
// Then the accessibility a member meets: role, aria-checked, the focus target, Space / Enter / click each toggling once.

import { describe, it, expect, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderToStaticMarkup } from 'react-dom/server'
import { computeAccessibleName } from 'dom-accessibility-api'
import FIX from './__fixtures__/syntheticV6.json'
import { AREAS, SENS_DEFAULT, defaultAreas, levelOf } from './chartIqPlan'
import { ChartIqSwitches, SoftSquare, AreaGlyph } from './ChartIqPanel'
import css from './ChartIqSwitches.module.css'

afterEach(cleanup)

/** #4717's row, verbatim (ChartIqPanel.jsx at 14991950, the AREAS map). The oracle. */
function oldRow(a, on, sheet) {
  return renderToStaticMarkup(
    <button key={a.id} type="button" role="switch" aria-checked={on} data-testid="chart-iq-area-switch" data-area={a.id}
      className={`${css.row} ${css.toggleRow}${on ? '' : ' ' + css.rowOff}${sheet ? ' ' + css.tall : ''}`}
      onClick={() => {}}>
      <SoftSquare on={on} />
      <span className={css.rowName}>{a.label}</span>
      <AreaGlyph id={a.id} />
    </button>)
}
const node = (html) => { const t = document.createElement('template'); t.innerHTML = html; return t.content.firstChild }
/** outerHTML with every element's attributes in sorted order: the canonical form the row is compared in. */
function canonical(el) {
  const c = el.cloneNode(true)
  for (const e of [c, ...c.querySelectorAll('*')]) {
    const attrs = [...e.attributes].map((a) => [a.name, a.value]).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    for (const [n] of attrs) e.removeAttribute(n)
    for (const [n, v] of attrs) e.setAttribute(n, v)
  }
  return c.outerHTML
}

// some areas on, some off: both states in one board
const LAYERS = { ...defaultAreas(), gap: 0, candle: 0 }

/** the oracle row's computed accessible name (attached to the document for the computation, then removed) */
function oldName(a, on, sheet) {
  const host = document.createElement('div')
  host.innerHTML = oldRow(a, on, sheet)
  document.body.appendChild(host)
  try { return computeAccessibleName(host.firstChild) } finally { host.remove() }
}

describe('the area rows: DOM identical to #4717 but for ONE added attribute, aria-label = the visible name', () => {
  for (const sheet of [false, true]) {
    it(`${sheet ? 'sheet' : 'popover'}: every row, on and off: exactly aria-label added; without it, the retired row`, () => {
      render(<ChartIqSwitches data={FIX} layers={LAYERS} onLayer={() => {}} sheet={sheet} />)
      const rows = screen.getAllByTestId('chart-iq-area-switch')
      expect(rows.map((r) => r.dataset.area)).toEqual(AREAS.map((a) => a.id))
      const states = new Set()
      for (const [i, a] of AREAS.entries()) {
        const on = levelOf(LAYERS, a.id) > 0
        states.add(on)
        const old = node(oldRow(a, on, sheet))
        const names = (el) => [...el.attributes].map((x) => x.name)
        expect(names(rows[i]).filter((n) => !names(old).includes(n))).toEqual(['aria-label'])    // exactly one added
        expect(names(old).filter((n) => !names(rows[i]).includes(n))).toEqual([])                // none removed
        const stripped = rows[i].cloneNode(true)
        stripped.removeAttribute('aria-label')
        expect(stripped.isEqualNode(old)).toBe(true)
        expect(canonical(stripped)).toBe(canonical(old))
      }
      expect([...states].sort()).toEqual([false, true])                      // both states were compared
    })
  }
})

describe('the name: label-in-name, and the computed name is the one the row had before', () => {
  for (const sheet of [false, true]) {
    it(`${sheet ? 'sheet' : 'popover'}: every toggle row the panel renders`, () => {
      render(<ChartIqSwitches data={FIX} layers={LAYERS} onLayer={() => {}} sheet={sheet} />)
      const rows = screen.getAllByRole('switch')                               // every toggle row, from the rendered panel
      expect(rows.length).toBeGreaterThan(0)
      for (const r of rows) {
        const a = AREAS.find((x) => x.id === r.dataset.area)
        const visible = r.querySelector(`.${css.rowName}`).textContent
        expect(r.getAttribute('aria-label')).toBe(visible)                     // char for char
        const before = oldName(a, r.getAttribute('aria-checked') === 'true', sheet)
        expect(computeAccessibleName(r)).toBe(before)                          // the oracle's own computed name
      }
    })
  }
})

describe('the area rows: what a keyboard and a screen reader meet is unchanged', () => {
  const setup = () => {
    const seen = []
    render(<ChartIqSwitches data={FIX} layers={LAYERS} onLayer={(id, v) => seen.push([id, v])} />)
    return seen
  }
  it('role switch, aria-checked from the level, the name from the row text, one tab stop per row, in AREAS order', async () => {
    setup()
    const sw = screen.getAllByRole('switch')
    expect(sw).toHaveLength(AREAS.length)
    for (const [i, a] of AREAS.entries()) {
      expect(sw[i].tagName).toBe('BUTTON')
      expect(sw[i].getAttribute('type')).toBe('button')
      expect(sw[i].getAttribute('aria-checked')).toBe(String(levelOf(LAYERS, a.id) > 0))
      expect(screen.getByRole('switch', { name: new RegExp(a.label.replace('&', '\\&')) })).toBe(sw[i])
    }
    // focus order: the rows are consecutive tab stops (nothing inside a row is focusable on its own)
    for (const r of sw) expect(r.querySelectorAll('button, a, input, select, textarea, [tabindex]')).toHaveLength(0)
    const user = userEvent.setup()
    sw[0].focus()
    for (let i = 1; i < sw.length; i++) { await user.tab(); expect(document.activeElement).toBe(sw[i]) }
  })
  it('click, Enter and Space each toggle once: an off row asks for the default level, an on row for 0', async () => {
    const seen = setup()
    const user = userEvent.setup()
    const off = screen.getByRole('switch', { name: /Candlesticks/ })
    const on = screen.getAllByRole('switch').find((r) => r.getAttribute('aria-checked') === 'true')
    fireEvent.click(off)
    off.focus(); await user.keyboard('{Enter}')
    off.focus(); await user.keyboard(' ')
    on.focus(); await user.keyboard(' ')
    expect(seen).toEqual([['candle', SENS_DEFAULT], ['candle', SENS_DEFAULT], ['candle', SENS_DEFAULT], [on.dataset.area, 0]])
  })
})
