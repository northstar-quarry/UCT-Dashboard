import { useRef, useState } from 'react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
// The Insert panel: the "/" menu for people who do not reach for "/". It rides the SAME rows (SlashMenu.jsx `menuItems`), the
// SAME grammar (parseChartSlashArgs & friends) and each row's OWN command: a second hand-written insert payload is the "one
// grammar, four copies" defect. Every case drives a real editor.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, cleanup, render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { Editor } from '@tiptap/core'

const touch = vi.hoisted(() => ({ on: false }))
vi.mock('../../../../hooks/useBreakpoint', async (original) => ({ ...(await original()), useIsTouch: () => touch.on }))

import WidgetPalette, { INSERT_PANEL } from './WidgetPalette'
import { SLASH_SECTIONS, menuItems, __mineLoad, __resetBuilt, __resetBuiltIn, __resetMine, __resetPicks, __resetTools } from './SlashMenu'
import { __resetSetsCache } from '../../lib/notebookSets'
import { buildExtensions } from '../../lib/tiptap'
import { latchNotebookFlags, __resetNotebookFlags } from '../../lib/offline/notebookFlags'
import { featureCalls, telemetryBodies } from '../../lib/testing/telemetryFetch'
import { choose, choices, chosen } from '../../lib/testing/card.testkit'
// jsdom has no Range layout; an editor focus() scrolls the caret into view on the next frame.
if (!Range.prototype.getClientRects) Range.prototype.getClientRects = () => []
if (!Range.prototype.getBoundingClientRect) {
  Range.prototype.getBoundingClientRect = () => ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 })
}

const realFetch = global.fetch
let ed
let notify
beforeEach(() => {
  touch.on = false
  global.fetch = vi.fn(async () => ({ ok: false, status: 500, json: async () => ({}) }))
  for (const reset of [__resetSetsCache, __resetMine, __resetPicks, __resetBuilt, __resetTools, __resetBuiltIn]) reset()
})
afterEach(() => {
  cleanup()
  global.fetch = realFetch
  __resetNotebookFlags()
  ed?.destroy()
  ed = null
})

const paragraph = (text) => ({ type: 'paragraph', content: [{ type: 'text', text }] })
function mount(content = [paragraph('Plan')]) {
  const el = document.createElement('div')
  document.body.appendChild(el)
  ed = new Editor({ element: el, extensions: buildExtensions(), content: { type: 'doc', content } })
  notify = vi.fn()
  ed.storage.uctJournalWidgets = { ...ed.storage.uctJournalWidgets, uid: 'u1', notify }
  return ed
}
const embeds = () => { const o = []; ed.state.doc.descendants((n) => { if (n.type.name === 'widgetEmbed') o.push(n) }); return o }
const panel = () => screen.getByRole('dialog', { name: INSERT_PANEL })
const names = () => screen.getAllByRole('option').map((o) => o.firstElementChild.textContent)
const row = (name) => screen.getAllByRole('option').find((o) => o.firstElementChild.textContent === name)
const press = (name) => fireEvent.click(row(name))
const search = () => screen.getByRole('combobox', { name: 'Search what to insert' })
const insertButton = () => screen.getByRole('button', { name: 'Insert' })
const ticker = (value) => fireEvent.change(screen.getByLabelText('Ticker'), { target: { value } })
const labels = () => [...document.querySelectorAll('[data-slash-label]')].map((n) => n.textContent)
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })

const ALL_ON = { notebook_journal_styles_enabled: true, journal_tier3_enabled: true, ...Object.fromEntries(
  [1, 2, 3, 4, 5, 6, 8, 9, 10].map((n) => [`notebook_widgets_w${n}_enabled`, true])) }

describe('one catalogue: the panel holds the "/" menu\'s own rows', () => {
  for (const [what, flags] of [['everything off', {}], ['everything on', ALL_ON]]) {
    it(`the same rows, in the same order and under the same names (${what})`, () => {
      latchNotebookFlags(flags)
      render(<WidgetPalette editor={mount()} />)
      const menu = menuItems('', ed)
      expect(names()).toEqual(menu.map((it) => it.title))
      expect(names().length).toBeGreaterThan(20)
      const used = new Set(menu.map((it) => it.section))
      expect(labels()).toEqual(SLASH_SECTIONS.filter((s) => used.has(s.id)).map((s) => s.label))
      // Each says what it is, in the menu's words.
      expect(row('Chart')).toHaveTextContent(menu.find((it) => it.title === 'Chart').description)
    })
  }

  it('typing narrows it the way "/" does, and Enter takes the first answer', () => {
    const onClose = vi.fn()
    render(<WidgetPalette editor={mount()} onClose={onClose} />)
    fireEvent.change(search(), { target: { value: 'tab' } })
    expect(names()).toEqual(menuItems('tab', ed).map((it) => it.title))
    expect(names()[0]).toBe('Table')
    expect(screen.getAllByRole('option')[0]).toHaveAttribute('aria-selected', 'true')
    expect(search()).toHaveAttribute('aria-activedescendant', screen.getAllByRole('option')[0].id)
    fireEvent.keyDown(search(), { key: 'Enter' })
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(ed.getJSON().content.map((n) => n.type)).toContain('table')
  })

  it('reads the whole of a command: "chart AMD 15m" is a chart of AMD', () => {
    render(<WidgetPalette editor={mount()} />)
    fireEvent.change(search(), { target: { value: 'chart AMD 15m' } })
    expect(names()).toEqual(['Chart — AMD · 15m'])
    fireEvent.keyDown(search(), { key: 'Enter' })
    expect(embeds()[0].attrs.params).toMatchObject({ symbol: 'AMD', tf: '15' })
  })

  it('nothing is marked until something is typed or an arrow is pressed, so a stray Enter inserts nothing', () => {
    render(<WidgetPalette editor={mount()} />)
    expect(screen.queryByRole('option', { selected: true })).toBeNull()
    fireEvent.keyDown(search(), { key: 'Enter' })
    expect(ed.state.doc.textContent).toBe('Plan')
    expect(ed.state.doc.childCount).toBe(1)
    fireEvent.keyDown(search(), { key: 'ArrowDown' })
    expect(screen.getByRole('option', { selected: true }).firstElementChild.textContent).toBe('Heading 1')
    fireEvent.keyDown(search(), { key: 'ArrowUp' })
    expect(screen.getByRole('option', { selected: true }).firstElementChild.textContent).toBe(names().at(-1))
  })

  it('a name that is not there says so, and where the thing lives when the menu knows', () => {
    render(<WidgetPalette editor={mount()} />)
    fireEvent.change(search(), { target: { value: 'screener' } })
    expect(screen.getByRole('status')).toHaveTextContent('No block called "screener". A screen comes in from the Screener page, with Save to Notebook.')
    fireEvent.change(search(), { target: { value: '12' } })
    expect(screen.getByRole('status')).toHaveTextContent('Nothing by that name.')
  })

  it('the names of the sections stand above the list; a press goes there and marks it', () => {
    latchNotebookFlags(ALL_ON)
    render(<WidgetPalette editor={mount()} />)
    const go = screen.getByRole('group', { name: 'Go to' })
    expect(within(go).getAllByRole('button').map((b) => b.textContent)).toEqual(labels())
    expect(within(go).getByRole('button', { current: true })).toHaveTextContent('Text')
    fireEvent.click(within(go).getByRole('button', { name: 'My trading' }))
    expect(within(go).getByRole('button', { current: true })).toHaveTextContent('My trading')
    // Typed, there is one short list and nothing to go to.
    fireEvent.change(search(), { target: { value: 'chart' } })
    expect(screen.queryByRole('group', { name: 'Go to' })).toBeNull()
    expect(labels()).toEqual([])
  })

  it("the member's own rows join the open panel when their read lands", async () => {
    latchNotebookFlags({ notebook_widgets_w5_enabled: true })
    let answer
    global.fetch = vi.fn((url) => (url === '/api/auth/preferences' ? new Promise((r) => { answer = r }) : Promise.resolve({ ok: false, status: 500, json: async () => ({}) })))
    render(<WidgetPalette editor={mount()} />)
    expect(row('Set — Semis')).toBeUndefined()
    await waitFor(() => expect(answer).toBeTypeOf('function'))
    await act(async () => {
      answer({ ok: true, status: 200, json: async () => ({ notebook_chart_sets: JSON.stringify({ v: 1, presets: [], sets: [{ id: 's1', name: 'Semis', charts: [{ symbol: 'NVDA', tf: 'D' }] }] }) }) })
      await __mineLoad()
    })
    await waitFor(() => expect(row('Set — Semis')).toBeTruthy())
    expect(labels().at(-1)).toBe('My tools')
  })
})

describe('a row that needs a stock or a day first', () => {
  it('chart: ticker, timeframe, Insert lands the exact /chart payload, no settings stored', () => {
    render(<WidgetPalette editor={mount()} />)
    press('Chart')
    expect(chosen('Timeframe')).toBe('Day')
    expect(choices('Timeframe')).toEqual(['1 minute', '5 minutes', '15 minutes', '30 minutes', '1 hour', 'Day', 'Week', 'Month'])
    ticker('amd')
    choose('Timeframe', '15 minutes')
    fireEvent.click(insertButton())
    expect(embeds()).toHaveLength(1)
    expect(embeds()[0].attrs.params).toMatchObject({ symbol: 'AMD', tf: '15' })
    expect(embeds()[0].attrs.params.settings ?? null).toBeNull()
  })

  it('Insert stays disabled until the ticker parses (same strictness as the slash grammar)', () => {
    render(<WidgetPalette editor={mount()} />)
    press('Chart')
    expect(insertButton()).toBeDisabled()
    ticker('123')
    expect(insertButton()).toBeDisabled()
    fireEvent.click(insertButton())
    expect(embeds()).toHaveLength(0)
  })

  it('before / after needs a day; a valid one inserts the half-width pair', () => {
    render(<WidgetPalette editor={mount()} />)
    press('Before / after')
    ticker('AMD')
    expect(insertButton()).toBeDisabled()
    fireEvent.change(screen.getByLabelText('Day to compare with today'), { target: { value: '2026-03-13' } })
    fireEvent.click(insertButton())
    const [then, now] = embeds()
    expect(embeds()).toHaveLength(2)
    expect(then.attrs.params.to).toBe('2026-03-13')
    expect(then.attrs.layout.width).toBe('half')
    expect(now.attrs.params.to == null).toBe(true)
  })

  it('MTF stack inserts the three charts', () => {
    render(<WidgetPalette editor={mount()} />)
    press('MTF stack')
    expect(screen.queryByRole('button', { name: /^Timeframe: / })).toBeNull()   // it has its own three
    ticker('NVDA')
    fireEvent.click(insertButton())
    expect(embeds().map((n) => n.attrs.params.tf)).toEqual(['D', '60', '15'])
  })

  it('the ticker field is ONE token: whitespace never smuggles grammar slots', () => {
    render(<WidgetPalette editor={mount()} />)
    press('Chart')
    ticker('AMD 3/13')
    expect(screen.getByLabelText('Ticker').value).not.toContain(' ')
    expect(insertButton()).toBeDisabled()
    fireEvent.click(insertButton())
    expect(embeds()).toHaveLength(0)
  })

  it('a day ahead of us never arms the insert, and says why (identical before/after halves trap)', () => {
    render(<WidgetPalette editor={mount()} />)
    press('Before / after')
    ticker('AMD')
    fireEvent.change(screen.getByLabelText('Day to compare with today'), { target: { value: '2099-01-02' } })
    expect(insertButton()).toBeDisabled()
    expect(within(panel()).getByRole('status')).toHaveTextContent('That day has not happened yet.')
  })

  it('a day past what the timeframe has bars for is refused with a sentence, not inserted dead', () => {
    render(<WidgetPalette editor={mount()} />)
    press('Chart')
    ticker('AMD')
    choose('Timeframe', '1 minute')
    fireEvent.change(screen.getByLabelText('Day (optional)'), { target: { value: '2026-01-05' } }) // >60d back
    expect(insertButton()).toBeDisabled()
    expect(within(panel()).getByRole('status')).toHaveTextContent('There are no bars that far back at that timeframe.')
    fireEvent.click(insertButton())
    expect(embeds()).toHaveLength(0)
  })

  it('a market of the futures positioning can be looked up by its name', async () => {
    latchNotebookFlags({ notebook_widgets_w4_enabled: true })
    global.fetch = vi.fn(async (url) => (String(url).startsWith('/api/cot/symbols')
      ? { ok: true, status: 200, json: async () => ({ groups: { METALS: [{ symbol: 'GC', name: 'Gold' }, { symbol: 'SI', name: 'Silver' }] } }) }
      : { ok: false, status: 500, json: async () => ({}) }))
    render(<WidgetPalette editor={mount()} />)
    press('COT positioning')
    await settle()
    fireEvent.change(screen.getByLabelText('Market'), { target: { value: 'gold' } })
    const near = await screen.findByRole('group', { name: 'Markets' })
    expect(within(near).getAllByRole('button').map((b) => b.textContent)).toEqual(['GCGold'])
    fireEvent.click(within(near).getByRole('button'))
    expect(screen.getByLabelText('Market')).toHaveValue('GC')
    expect(insertButton()).toBeEnabled()
  })

  it('"Back to the list" goes back, to the search field', () => {
    render(<WidgetPalette editor={mount()} />)
    press('Chart')
    expect(document.activeElement).toBe(screen.getByLabelText('Ticker'))
    fireEvent.click(screen.getByRole('button', { name: 'Back to the list' }))
    expect(document.activeElement).toBe(search())
    expect(row('Chart')).toBeTruthy()
  })
})

describe('where it goes in', () => {
  // Clicking an embed leaves a NodeSelection ON it; insertContent over a NodeSelection REPLACES the node. Typing "/" cannot
  // reach that (typing collapses the selection), this panel can.
  it('steps off a selected embed first: the chart that was selected is still there', () => {
    render(<WidgetPalette editor={mount()} />)
    press('Chart'); ticker('AMD'); fireEvent.click(insertButton())
    cleanup()
    let at = -1
    ed.state.doc.descendants((n, pos) => { if (n.type.name === 'widgetEmbed') at = pos })
    ed.commands.setNodeSelection(at)
    render(<WidgetPalette editor={ed} />)
    press('Chart'); ticker('NVDA'); fireEvent.click(insertButton())
    expect(embeds().map((n) => n.attrs.params.symbol)).toEqual(['AMD', 'NVDA'])
  })

  it('selected words are never overwritten: a heading is made of them, a divider goes in after them', () => {
    mount([paragraph('Watch the open'), paragraph('Then wait')])
    ed.commands.setTextSelection({ from: 1, to: 15 })
    render(<WidgetPalette editor={ed} />)
    press('Heading 2')
    expect(ed.getJSON().content[0]).toMatchObject({ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Watch the open' }] })
    cleanup()
    ed.commands.setTextSelection({ from: 1, to: 15 })
    render(<WidgetPalette editor={ed} />)
    press('Divider')
    const doc = ed.getJSON().content.map((n) => n.content?.[0]?.text || n.type)
    expect(doc.slice(0, 2)).toEqual(['Watch the open', 'horizontalRule'])
    expect(doc).toContain('Then wait')
  })

  // ⛔ Audit 2026-11-05, spec S3 (detail #36): the chart picker stayed open after Insert, over the chart it had just made.
  it('a chart closes the panel and lands selected, so its head and its type-to-search answer at once', () => {
    const onClose = vi.fn()
    render(<WidgetPalette editor={mount()} onClose={onClose} />)
    press('Chart'); ticker('AMD'); fireEvent.click(insertButton())
    expect(onClose).toHaveBeenCalledTimes(1)
    const sel = ed.state.selection
    expect(sel.node?.type.name).toBe('widgetEmbed')
    expect(sel.node.attrs.params.symbol).toBe('AMD')
  })
})

/**
 * ⛔⛔ THIS WAS A role="dialog" WITH NO KEYBOARD ESCAPE HATCH AT ALL — a real
 * WAI-ARIA dialog-pattern violation. Competitive audit finding UX #13,
 * 2026-09-22.
 */
describe('leaving it (UX #13)', () => {
  it('Escape closes it, from the list and from inside a form', () => {
    const onClose = vi.fn()
    render(<WidgetPalette editor={mount()} onClose={onClose} />)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
    press('Chart')
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  it('⛔ CONTROL — an unrelated key does not call onClose', () => {
    const onClose = vi.fn()
    render(<WidgetPalette editor={mount()} onClose={onClose} />)
    fireEvent.keyDown(document, { key: 'a' })
    expect(onClose).not.toHaveBeenCalled()
  })

  it('Escape in an open Timeframe list closes the list, not the panel', () => {
    const onClose = vi.fn()
    render(<WidgetPalette editor={mount()} onClose={onClose} />)
    press('Chart')
    const time = screen.getByRole('button', { name: 'Timeframe: Day' })
    fireEvent.click(time)
    expect(screen.getByRole('listbox', { name: 'Timeframe' })).toBeInTheDocument()
    fireEvent.keyDown(time, { key: 'Escape' })
    expect(onClose).not.toHaveBeenCalled()
  })

  it('a press on the page closes it; a press inside it or on its button does not', () => {
    const onClose = vi.fn()
    function Page() {
      const ref = useRef(null)
      return (
        <>
          <p>The note</p>
          <button ref={ref} type="button">Insert</button>
          <WidgetPalette editor={ed} onClose={onClose} returnFocusTo={ref} />
        </>
      )
    }
    mount()
    render(<Page />)
    fireEvent.pointerDown(search())
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Insert' }))
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.pointerDown(screen.getByText('The note'))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  // VIS-5 (audit 2026-11-05, issue 25): "Insert's Esc sends focus to the top of the page". Escape and ✕
  // hand focus back to the button that opened the panel.
  function Host({ editor }) {
    const [open, setOpen] = useState(false)
    return (
      <div>
        <button type="button" onClick={() => setOpen(true)}>Open it</button>
        {open && <WidgetPalette editor={editor} onClose={() => setOpen(false)} />}
      </div>
    )
  }
  it.each([['Escape', () => fireEvent.keyDown(document, { key: 'Escape' })],
    ['the ✕ button', () => fireEvent.click(screen.getByRole('button', { name: 'Close insert panel' }))]])(
    '%s returns focus to the button that opened it', (_n, close) => {
      render(<Host editor={mount()} />)
      const opener = screen.getByRole('button', { name: 'Open it' })
      opener.focus()
      fireEvent.click(opener)
      expect(document.activeElement).not.toBe(opener)   // focus moved into the panel
      close()
      expect(screen.queryByRole('dialog', { name: INSERT_PANEL })).toBeNull()
      expect(document.activeElement).toBe(opener)
    },
  )

  // Fix round 1 (review Minor 13): the opener is NAMED, not guessed from whatever held focus at the first render -- a
  // toolbar button that keeps the editor's selection on a press (mousedown prevented) never takes focus itself.
  it('with returnFocusTo, Escape returns to THAT button even when focus was elsewhere at open', () => {
    mount()
    function Named() {
      const [open, setOpen] = useState(false)
      const ref = useRef(null)
      return (
        <div>
          <input aria-label="Elsewhere" />
          <button ref={ref} type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => setOpen(true)}>Open it</button>
          {open && <WidgetPalette editor={ed} onClose={() => setOpen(false)} returnFocusTo={ref} />}
        </div>
      )
    }
    render(<Named />)
    screen.getByLabelText('Elsewhere').focus()
    fireEvent.click(screen.getByRole('button', { name: 'Open it' }))
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Open it' }))
  })

  it('Tab from the last control wraps to the first (focus trap)', () => {
    render(<WidgetPalette editor={mount()} onClose={vi.fn()} />)
    const stops = [...panel().querySelectorAll('button:not([disabled]):not([tabindex="-1"]), input')]
    expect(stops.length).toBeGreaterThan(2)
    stops.at(-1).focus()
    fireEvent.keyDown(document, { key: 'Tab' })
    expect(document.activeElement).toBe(stops[0])
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(stops.at(-1))
  })
})

describe('its size and its first focus', () => {
  it('stops 16 px above the bottom of the screen, measured from where it opened', () => {
    const css = readFileSync(join(process.cwd(), 'src', 'pages', 'journal-2-0', 'components', 'notebook', 'WidgetPalette.module.css'), 'utf8')
    const rule = css.slice(css.indexOf('.panel {'), css.indexOf('}', css.indexOf('.panel {')))
    expect(rule).toMatch(/max-height: min\(560px, calc\(100vh - var\(--palette-top, 160px\) - 16px\)\)/)
    render(<WidgetPalette editor={mount()} onClose={vi.fn()} />)
    expect(panel().style.getPropertyValue('--palette-top')).toMatch(/^\d+px$/)
  })

  // 13Q-3 (Q20): focus goes into the panel as it opens, so no Tab has to find it; a letter typed next is already a search.
  it('opens with the cursor in the search field; a form opens in its ticker field', () => {
    render(<WidgetPalette editor={mount()} />)
    expect(document.activeElement).toBe(search())
    press('MTF stack')
    expect(document.activeElement).toBe(screen.getByLabelText('Ticker'))
  })

  it('on a phone or tablet it is a sheet from below, and the keyboard stays down until asked for', async () => {
    touch.on = true
    const onClose = vi.fn()
    render(<WidgetPalette editor={mount()} onClose={onClose} />)
    await waitFor(() => expect(panel().contains(document.activeElement)).toBe(true))
    expect(document.activeElement).not.toBe(search())
    expect(names()).toEqual(menuItems('', ed).map((it) => it.title))
    press('Divider')
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(ed.getJSON().content.map((n) => n.type)).toContain('horizontalRule')
  })
})

// Notebook widgets Task 8: a widget filled from the member's data or the market, fetched and frozen by the "/" menu's own command.
describe('snapshot widgets (Task 8)', () => {
  const ok = (body) => ({ ok: true, status: 200, json: async () => ({ asOf: '2026-10-20T14:00:00Z', source: 'market', ...body }) })
  const text = () => panel().textContent

  it('offers none while every wave is off, and only the kinds of the waves that are on', () => {
    const { unmount } = render(<WidgetPalette editor={mount()} />)
    for (const t of ['My watchlist today', 'Ticker card', 'My rules check', 'Market on my names', 'News and catalysts']) expect(row(t), t).toBeUndefined()
    unmount()
    const only = (flags, there, notThere) => {
      __resetNotebookFlags()
      latchNotebookFlags(flags)
      const view = render(<WidgetPalette editor={ed} />)
      for (const t of there) expect(row(t), t).toBeTruthy()
      for (const t of notThere) expect(row(t), t).toBeUndefined()
      view.unmount()
    }
    only({ notebook_widgets_w1_enabled: true }, ['My watchlist today', 'Ticker card', 'My P&L and stats'], ['My rules check', 'Market on my names', 'News and catalysts'])
    only({ notebook_widgets_w2_enabled: true }, ['My rules check', 'My recurring mistakes'], ['My watchlist today', 'Market on my names'])
    only({ notebook_widgets_w3_enabled: true }, ['Market on my names', 'Options flow on a ticker'], ['My watchlist today', 'My rules check'])
    only({ notebook_widgets_w4_enabled: true }, ['News and catalysts'], ['My watchlist today'])
  })

  it("the member's own numbers stand under My trading, the market's under From the market", () => {
    latchNotebookFlags({ notebook_widgets_w1_enabled: true, notebook_widgets_w2_enabled: true, notebook_widgets_w3_enabled: true })
    render(<WidgetPalette editor={mount()} />)
    const at = (t) => text().indexOf(t, text().indexOf('Heading 1'))
    for (const mine of ['My watchlist today', 'My P&L and stats', 'My rules check', 'Market on my names']) {
      expect(at(mine), mine).toBeGreaterThan(at('My trading'))
      expect(at(mine), mine).toBeLessThan(at('From the market'))
    }
    for (const market of ['Ticker card', 'Options flow on a ticker']) expect(at(market), market).toBeGreaterThan(at('From the market'))
  })

  it('a press closes the panel, says "Adding …" in the note, then puts the frozen widget in and says so', async () => {
    latchNotebookFlags({ notebook_widgets_w1_enabled: true })
    let answer
    global.fetch = vi.fn((url) => (String(url).includes('myWatchlistToday') ? new Promise((r) => { answer = r }) : Promise.resolve(ok({}))))
    const onClose = vi.fn()
    render(<WidgetPalette editor={mount()} onClose={onClose} />)
    press('My watchlist today')
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(notify).toHaveBeenLastCalledWith('Adding My watchlist today…', 'busy')
    await waitFor(() => expect(answer).toBeTypeOf('function'))
    answer(ok({ listLabel: 'Watchlist', rows: [], truncated: 0 }))
    await waitFor(() => expect(notify).toHaveBeenLastCalledWith('My watchlist today added.', 'info'))
    expect(featureCalls(global.fetch).map(([url]) => url)).toEqual(['/api/j2/notebook-widgets/myWatchlistToday'])
    expect(embeds().map((n) => n.attrs.widgetId)).toEqual(['myWatchlistToday'])
    // Follow-up A fix round 1 (I4): the widget lands after its fetch and counts once, under the panel's door.
    expect(telemetryBodies(global.fetch)).toEqual([
      { event: 'block_inserted', props: { kind: 'myWatchlistToday', via: 'palette' } },
    ])
  })

  it('a failed fetch inserts nothing and says nothing was added', async () => {
    latchNotebookFlags({ notebook_widgets_w1_enabled: true })
    render(<WidgetPalette editor={mount()} />)
    press('My watchlist today')
    await waitFor(() => expect(notify).toHaveBeenLastCalledWith('My watchlist today could not be loaded just now, so nothing was added.', 'error'))
    expect(embeds()).toHaveLength(0)
  })

  it('Ticker card asks for a ticker, not for a timeframe, and inserts the card for it', async () => {
    latchNotebookFlags({ notebook_widgets_w1_enabled: true })
    global.fetch = vi.fn(async () => ok({ symbol: 'AMD', price: 150 }))
    render(<WidgetPalette editor={mount()} />)
    press('Ticker card')
    expect(insertButton()).toBeDisabled()
    expect(screen.queryByRole('button', { name: /^Timeframe: / })).toBeNull()
    ticker('123')
    expect(insertButton()).toBeDisabled()
    ticker('amd')
    fireEvent.click(insertButton())
    await waitFor(() => expect(notify).toHaveBeenLastCalledWith('Ticker card added.', 'info'))
    expect(global.fetch).toHaveBeenCalledWith('/api/j2/notebook-widgets/tickerCard?symbol=AMD', expect.anything())
    expect(embeds().map((n) => n.attrs.params.symbol)).toEqual(['AMD'])
  })
})
