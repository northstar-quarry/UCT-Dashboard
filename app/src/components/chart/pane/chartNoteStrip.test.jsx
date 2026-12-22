// app/src/components/chart/pane/chartNoteStrip.test.jsx
// The strip: what it says first, what it never loses, the space it keeps, and when it draws again.
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
// `lineCountOf` is asked exactly once per render of the strip: its calls ARE the render count
vi.mock('./chartNoteList', async (original) => { const m = await original(); return { ...m, lineCountOf: vi.fn(m.lineCountOf) } })
import AttachedPineDisclosures from './AttachedPineDisclosures'
import { chartNotesOf, lineCountOf, namesText } from './chartNoteList'
import { setChartClockNotes, resetChartClockNotes } from '../engine/chartClockNotice'
import { setRuntimeErrorNotice, resetRuntimeErrorNotices } from '../engine/runtimeErrorNotice'
import { CHART_CLOCK_WITHHELD } from '../engine/ast/interpret'
import { memberNote } from '../engine/ast/memberNoteText'

const ALERT = { name: 'alertcondition', note: "This script's alert condition 'Up' is available under Alerts; it is not drawn on the chart." }
const FOLD = { name: 'baseTimeframeFolds', note: "This script's daily request.security is read as the chart's own daily bars. On any other chart timeframe that read is withheld rather than drawn." }
const DRAWINGS = { name: 'Drawings', note: "5 of 12 drawing elements in this script aren't supported yet, so what it draws is incomplete. (The 12 are every drawing step.)" }
const BAR_BY_BAR = { name: 'Drawn bar by bar', note: 'This script is drawn by running it bar by bar, the way TradingView does, because a single formula per line cannot hold it.' }
const UNKNOWN = { name: 'New', note: 'A sentence of tomorrow, which no table knows.' }

const chart = (defs) => {
  const byId = Object.fromEntries(Object.entries(defs).map(([id, d]) => [id, {
    id, compute: { kind: 'ast' }, meta: { name: d.name || id, disclosures: d.notes || [], requirementTags: d.tags || [] } }]))
  return {
    registry: { getDefinition: (id) => byId[id] || null, registryGeneration: () => 1 },
    settings: { indicatorInstances: Object.keys(defs).map((id) => ({ instanceId: `i-${id}`, defId: id, hidden: false })) },
  }
}
const show = (defs, props = {}) => { const c = chart(defs); return render(<AttachedPineDisclosures {...c} {...props} />) }
const items = () => [...screen.getByTestId('pine-attached-disclosures').querySelectorAll('li')]
const seen = () => items().filter((li) => !li.hidden)
const line = (li) => (li.querySelector('[data-note-line]') || li.querySelector('[data-note-full]')).textContent
const slot = () => (screen.queryByTestId('pine-notes-space') || screen.getByTestId('pine-attached-disclosures').parentElement.parentElement)
const kept = () => slot().style.getPropertyValue('--note-lines')

afterEach(() => { cleanup(); resetChartClockNotes(); resetRuntimeErrorNotices() })

describe('what it says, and in which order', () => {
  it('⭐ missing first, limited next, information last, whatever order they were saved in', () => {
    show({ a: { name: 'Vol', notes: [ALERT, FOLD, DRAWINGS] } })
    expect(items().map((li) => li.dataset.note)).toEqual(['drawings', 'daily-request', 'alert'])
    expect(line(items()[0])).toBe("Vol: 5 of 12 drawing steps aren't supported yet, so the drawings are incomplete.")
  })

  it('⭐ the full text is behind Why, word for word', () => {
    show({ a: { name: 'Vol', notes: [DRAWINGS] } })
    const why = screen.getByRole('button', { name: /^Why/ })
    const full = document.getElementById(why.getAttribute('aria-controls'))
    expect(why.getAttribute('aria-expanded')).toBe('false')
    expect(full.hidden).toBe(true)
    fireEvent.click(why)
    expect(why.getAttribute('aria-expanded')).toBe('true')
    expect(full.hidden).toBe(false)
    expect(full.textContent).toBe(DRAWINGS.note)
    fireEvent.keyDown(why, { key: 'Escape' })
    expect(full.hidden).toBe(true)
  })

  it('⛔ a note with no entry shows its present text, first, never nothing', () => {
    show({ a: { name: 'Vol', notes: [ALERT, UNKNOWN] } })
    expect(items()[0].dataset.note).toBe('present-text')
    expect(line(items()[0])).toBe(UNKNOWN.note)
  })

  it('⭐ pure information takes no line: it is behind the control', () => {
    show({ a: { name: 'Vol', notes: [BAR_BY_BAR] } })
    expect(seen()).toHaveLength(0)
    const about = screen.getByTestId('pine-notes-more')
    expect(about.textContent).toContain('About this indicator')
    fireEvent.click(about)
    expect(seen()).toHaveLength(1)
    expect(seen()[0].textContent).toContain(BAR_BY_BAR.note)
  })

  it('⭐ several indicators with one note say it once, naming them; a different full text is never merged', () => {
    show({ a: { name: 'Vol', notes: [FOLD] }, b: { name: 'Trend', notes: [FOLD] },
      c: { name: 'Third', notes: [{ ...FOLD, note: `${FOLD.note} And more.` }] } })
    expect(items()).toHaveLength(2)
    expect(line(items()[0])).toMatch(/^Vol and Trend: /)
    expect(line(items()[1])).toMatch(/^Third: /)
    expect(namesText(['A', 'B', 'C', 'D'])).toBe('A, B and 2 more')
  })

  it('two stopped scripts with one reason: one line, both names, both full sentences', () => {
    const c = chart({ a: { name: 'Vol' }, b: { name: 'Trend' } })
    setRuntimeErrorNotice('i-a', 'not drawn on this chart (runtime:limit): too much', '')
    setRuntimeErrorNotice('i-b', 'not drawn on this chart (runtime:limit): too much', '')
    render(<AttachedPineDisclosures {...c} />)
    expect(items()).toHaveLength(1)
    expect(line(items()[0])).toBe('Vol and Trend: Not drawn: this script needs more work than one chart allows.')
    expect([...items()[0].querySelectorAll('[data-note-full]')].map((p) => p.textContent))
      .toEqual(['Vol — not drawn on this chart: too much', 'Trend — not drawn on this chart: too much'])
  })

  it('⛔ NEVER DROPPED: every sentence handed in is on the page, whatever it is and however many', () => {
    const codes = Object.keys(CHART_CLOCK_WITHHELD)
    const notes = codes.map((code) => ({ code, reason: CHART_CLOCK_WITHHELD[code]('30') }))
    const c = chart({ a: { name: 'Vol', notes: [ALERT, FOLD, DRAWINGS, BAR_BY_BAR, UNKNOWN] } })
    act(() => setChartClockNotes('i-a', 'plots', notes, ''))
    render(<AttachedPineDisclosures {...c} />)
    const said = items().flatMap((li) => [...li.querySelectorAll('[data-note-full]')].map((p) => p.textContent))
    const owed = [ALERT, FOLD, DRAWINGS, BAR_BY_BAR, UNKNOWN].map((n) => n.note).concat(notes.map((n) => memberNote(n.reason)))
    expect(owed.filter((t) => !said.includes(t))).toEqual([])
    expect(items()).toHaveLength(owed.length)
    expect(screen.getByTestId('pine-notes-more').textContent).toContain(`${owed.length - 3} more`)
    fireEvent.click(screen.getByTestId('pine-notes-more'))
    expect(seen()).toHaveLength(owed.length)
  })

  it('⛔ a note filed as "about" that says a loss gets its own line all the same', () => {
    const lossy = { ...BAR_BY_BAR, full: `${BAR_BY_BAR.note} Its lines are not drawn.` }
    expect(chartNotesOf([lossy]).map((n) => n.tier)).toEqual([2])
    expect(chartNotesOf([{ ...BAR_BY_BAR, full: BAR_BY_BAR.note }]).map((n) => n.tier)).toEqual([3])
  })
})

describe('the space it keeps', () => {
  it.each([[1, '1', 0], [5, '3', 2], [20, '3', 17]])('%i notes: at most three lines, the rest behind "N more"', (n, lines, more) => {
    show({ a: { name: 'Vol', notes: Array.from({ length: n }, (_, i) => ({ name: `P${i}`, note: `\`P${i}\` is not drawn: why.` })) } })
    expect(kept()).toBe(lines)
    expect(seen()).toHaveLength(Math.min(n, 3))
    if (more) expect(screen.getByTestId('pine-notes-more').textContent).toContain(`${more} more`)
    // touch shows one row, so its own count is one short of the total
    if (n > 1) expect(screen.getByTestId('pine-notes-more-touch').textContent).toBe(`${n - 1} more`)
  })

  it('⛔ a note that comes and goes while the chart updates never changes the space', () => {
    const c = chart({ a: { name: 'Vol' } })
    render(<AttachedPineDisclosures {...c} />)
    expect(kept()).toBe('1')                                   // quiet, and the line is kept
    expect(screen.queryByTestId('pine-attached-disclosures')).toBeNull()
    act(() => setRuntimeErrorNotice('i-a', 'the background worker is still computing this script bar by bar on this chart; it is drawn when that finishes', ''))
    expect(seen()).toHaveLength(1)
    expect(kept()).toBe('1')
    act(() => setChartClockNotes('i-a', 'plots', ['history:before-chart', 'tie', 'x'].map((code) => ({ code, reason: `${code} why` })), ''))
    expect(seen()).toHaveLength(1)
    expect(kept()).toBe('1')
    act(() => { setRuntimeErrorNotice('i-a', null, ''); setChartClockNotes('i-a', 'plots', [], '') })
    expect(kept()).toBe('1')
  })

  it('a chart with no member indicator keeps nothing', () => {
    const { container } = render(<AttachedPineDisclosures settings={{ indicatorInstances: [] }} registry={chart({}).registry} />)
    expect(container.innerHTML).toBe('')
  })

  it('⛔ the stylesheet: the space has a height of its own, the panel is out of the flow, and touch rows are 44 px', () => {
    const css = fs.readFileSync(path.resolve(process.cwd(), 'src/components/chart/pane/AttachedPineDisclosures.module.css'), 'utf8')
    expect(css).toMatch(/\.slot \{[^}]*height: calc\(var\(--note-row\) \* var\(--note-lines, 1\) \+ 1px\)/)
    expect(css).toMatch(/\.panel \{\s*position: absolute/)
    const touch = css.slice(css.indexOf('@media (max-width: 1024px), (pointer: coarse)'))
    expect(touch).toContain('--note-row: var(--tap-min)')
    expect(touch).toMatch(/\.why,\s*\.more,\s*\.retry \{ min-width: var\(--tap-min\); min-height: var\(--tap-min\); \}/)
    // "N more" follows the text: at the right edge the joystick and the Compass orb cover it
    expect(css).toMatch(/\.notes \{[^}]*flex: 0 1 auto/)
    expect(touch).toMatch(/\.line \{[^}]*max-width: 46ch/)
    expect(css).toMatch(/:focus-visible \{\s*outline: 2px solid var\(--ut-gold\)/)
  })
})

describe('when it draws again', () => {
  it('⛔ not on a tick: the pane above re-renders with new objects and the same notes', () => {
    const c = chart({ a: { name: 'Vol', notes: [DRAWINGS, FOLD], tags: ['window_dependent'] } })
    const at = (barsLoaded) => <AttachedPineDisclosures registry={c.registry} settings={{ ...c.settings }} barsLoaded={barsLoaded} />
    lineCountOf.mockClear()
    const { rerender } = render(at(500))
    expect(lineCountOf).toHaveBeenCalledTimes(1)
    for (let i = 0; i < 50; i += 1) rerender(at(500))
    expect(lineCountOf).toHaveBeenCalledTimes(1)
    rerender(at(501))                                          // CONTROL: a note's own number moved
    expect(lineCountOf).toHaveBeenCalledTimes(2)
  })
})
