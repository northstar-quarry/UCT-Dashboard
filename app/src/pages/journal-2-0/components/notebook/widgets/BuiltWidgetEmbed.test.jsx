// Wave 8 (Tasks 8.13-8.14): a placed built widget, drawn from its params alone: the Number and Table views, "Show as
// table", drill-down and its rows in the card's one "…" (How this is made, Manage this widget, an update, an archived or
// a missing widget). The seven chart views have their own file (builtViews/builtViews.test.jsx). Asserted by RENDERED TEXT.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, within, waitFor, act } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { useRef, useState } from 'react'
import BuiltWidgetEmbed, {
  SAVED_COPY_SENTENCE, RESTORE_ROW, CHECK_FAILED_SENTENCE, UNAVAILABLE_SENTENCE,
} from './BuiltWidgetEmbed'
import DrillPanel, { anchorPosition, PANEL_MAX_H, PANEL_MIN_H } from './builtViews/DrillPanel'
import BarView from './builtViews/BarView'
import LineView from './builtViews/LineView'
import { CARD_MENU } from '../CardMenu'
import { widgetEmbedNode } from '../../../lib/notebookWidgets'
import { __resetBuiltCaches } from '../../../lib/builtWidgets'
import { buildExtensions } from '../../../lib/tiptap'
import { Editor } from '@tiptap/core'
import { openWidgetBuilder } from '../widgetBuilder/openWidgetBuilder.js'
import { openMyTools } from '../myTools/openMyTools.js'
import { closeMenu, menuRow, menuRows, pressRow, queryRow, rowNames } from '../../../lib/testing/card.testkit'

// Ruling R-2: Tasks 8.15 and 8.17 replace these placeholder doors; here they are mocked, so the test sees the call.
vi.mock('../widgetBuilder/openWidgetBuilder.js', () => ({ openWidgetBuilder: vi.fn(() => true) }))
vi.mock('../myTools/openMyTools.js', () => ({ openMyTools: vi.fn(() => true) }))
// Wave 8's flag, switchable per test (a 404 while it is dark is the wave, not a deleted widget).
const flags = vi.hoisted(() => ({ w8: true }))
vi.mock('../../../lib/notebookWidgetsFlags', async (orig) => ({
  ...(await orig()), widgetsWaveOn: (w) => (w === 8 ? flags.w8 : false),
}))

const ASOF = '2026-10-24T14:00:00Z'
const M = (label, fmt, unit = 'trades', kind = 'sum') => ({ label, unit, kind, fmt })
const BASE = {
  asOf: ASOF, source: 'manual', sourceKey: 'closed_trades', title: 'Net P&L by setup', defId: 'd-1', defRev: 1,
  def: { v: 1, source: 'closed_trades' }, scopeLabel: 'Main account', rangeLabel: 'Last 90 days', count: 47,
  sourceDetail: 'Your closed trades in the Journal.', share: false,
}
const NUMBER = {
  ...BASE, view: 'number',
  measures: [M('Net P&L', 'money'), M('Win rate', 'pct', 'decisive', 'rate'), M('Expectancy', 'r', 'trades', 'average')],
  value: { v1: 2140, n1: 47, s1: '', v2: 0.55, n2: 12, s2: 'small', v3: null, n3: 3, s3: 'hide', n: 47 },
}
const ROWS = [
  { label: 'Flag', label2: null, v1: 1500, n1: 20, s1: '', n: 20, flagged: false },
  { label: '__proto__', label2: null, v1: -200, n1: 4, s1: '', n: 4, flagged: false },
  { label: 'VCP', label2: null, v1: null, n1: 0, s1: '', n: 0, flagged: false },
]
const TABLE = { ...BASE, view: 'table', measures: [M('Net P&L', 'money')], value: { v1: 1300, n1: 24, n: 24 }, rows: ROWS }
const attrsOf = (p) => widgetEmbedNode('builtWidget', p).attrs

let fetchSpy
beforeEach(() => {
  fetchSpy = vi.fn(); vi.stubGlobal('fetch', fetchSpy); openWidgetBuilder.mockClear(); openMyTools.mockClear()
  flags.w8 = true
  __resetBuiltCaches()                                  // the shelf is read once per tab: each test starts a new one
})
afterEach(() => vi.unstubAllGlobals())
/** Make the touch tier match (useIsTouch answers true). */
const asTouch = () => vi.stubGlobal('matchMedia', (q) => ({
  matches: true, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
}))

/** A fetch answer the client reads (`ok`, `status`, `json()`). */
const answer = (data, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => data })
/** The JSON body of fetch call `i`. */
const bodyOf = (i) => JSON.parse(fetchSpy.mock.calls[i][1].body)
const urlOf = (i) => fetchSpy.mock.calls[i][0]
const tradeRows = (n) => Array.from({ length: n }, (_, i) => ({
  id: `t-${i}`, symbol: `SYM${i}`, side: 'long', day: '2026-10-02', net: 100 + i, r: 1.5, setup: 'Flag',
  flagged: i === 1,
}))
/** A press of the row that stands there once the menu's read has come back. */
const pressWhenThere = async (name) => { await waitFor(() => expect(queryRow(name)).toBeTruthy()); pressRow(name) }
/** The menu has asked what it asks and heard back: the test's answer has settled. */
const settled = async () => { menuRows(); await act(async () => { await new Promise((r) => setTimeout(r, 5)) }) }

/** The drill list ANCHORED in its own box, as a view drawn outside a card's window opens it: `View` with a panel in it. */
function Anchored(props) {
  const { View, params } = props
  const box = useRef(null)
  const [drill, setDrill] = useState(null)
  return (
    <div data-snapshot-frame="" data-testid="frame">
      <div ref={box} data-testid="box">
        <View params={params} onDrill={(cell, what, opener) => { if (drill?.opener !== opener) setDrill({ cell, what, opener }) }} />
        {drill && <DrillPanel params={params} {...drill} container={box} onClose={() => setDrill(null)} />}
      </div>
    </div>
  )
}

describe('BuiltWidgetEmbed', () => {
  it('renders_number_and_table_from_params_without_fetch', () => {
    const { unmount } = render(<BuiltWidgetEmbed attrs={attrsOf(NUMBER)} editable onUpdateParams={() => true} />)
    expect(screen.getByText('Net P&L by setup')).toBeInTheDocument()            // the frame title is the member's
    const view = screen.getByTestId('built-number-view')
    expect(within(view).getByText('+$2,140.00')).toBeInTheDocument()
    // what each figure was made from stands under it; a small sample keeps its value and says so in words
    expect(within(view).getAllByTestId('figure-count').map((n) => n.textContent)).toEqual(['47 trades', '12 trades, small sample', '3 trades'])
    expect(within(view).getByText('55.0%')).toBeInTheDocument()
    // a hidden one says why, never a zero: in two words on the card, in full to a screen reader
    expect(within(view).getByRole('button', { name: 'Expectancy: Not enough trades yet (3)' })).toHaveTextContent('Too few')
    expect(screen.getByText('Main account · Last 90 days')).toBeInTheDocument()
    unmount()
    render(<BuiltWidgetEmbed attrs={attrsOf(TABLE)} />)
    const table = screen.getByTestId('built-table-view')
    const flag = within(table).getByText('Flag').closest('tr')
    expect(within(flag).getByText('+$1,500.00')).toBeInTheDocument()
    // a label that names an Object.prototype member is an ordinary row
    expect(within(within(table).getByText('__proto__').closest('tr')).getByText('-$200.00')).toBeInTheDocument()
    // an unknown value is a dash that reads "no data", never $0.00
    expect(within(within(table).getByText('VCP').closest('tr')).getByLabelText('no data')).toHaveTextContent('—')
    expect(screen.queryByRole('button', { name: CARD_MENU })).toBeNull()         // a table is one already
    expect(fetchSpy).toHaveBeenCalledTimes(0)
  })

  it('table_alt_matches_rows', () => {
    const bar = { ...TABLE, view: 'bar' }
    render(<BuiltWidgetEmbed attrs={attrsOf(bar)} />)
    expect(menuRow('Show as table')).toHaveAttribute('aria-checked', 'false')
    pressRow('Show as table')
    const alt = screen.getByTestId('built-table-alt')
    const rows = [...alt.querySelectorAll('tbody tr')].map((tr) => [...tr.querySelectorAll('td')].map((td) => td.textContent))
    expect(rows).toEqual([['Flag', '+$1,500.00'], ['__proto__', '-$200.00'], ['VCP', 'no data']])
    expect(alt.querySelector('caption').textContent).toBe('Net P&L by setup, as a table')
    // M2: one fixed label; the state is its tick
    expect(menuRow('Show as table')).toHaveAttribute('aria-checked', 'true')
    pressRow('Show as table')
    expect(screen.queryByTestId('built-table-alt')).toBeNull()
    expect(menuRow('Show as table')).toHaveAttribute('aria-checked', 'false')
  })

  it('W10.7 walk fix: the editor body never relabels (no client relabel table); a public render shows no control', () => {
    // R-25's client half is gone: a public page draws this body from the params the SERVER reduced and numbered
    // (public_note_payload), never from an image of the editor. So the member's own body draws their own labels,
    // shared or not, and the client keeps no second table that could drift from the server's.
    const CANARY = 'CANARY-ACCT-Roth'
    const byAccount = { ...TABLE, view: 'table', labelKind: 'account', label2Kind: 'account', rows: [
      { label: CANARY, label2: 'Main', v1: 10, n1: 1, s1: '', n: 1 },
      { label: 'Main', label2: CANARY, v1: 20, n1: 1, s1: '', n: 1 },
    ] }
    const shared = render(<BuiltWidgetEmbed attrs={attrsOf({ ...byAccount, share: true })} />)
    expect(shared.container.textContent).toContain('shown on shared pages')
    expect(shared.container.textContent).toContain(CANARY)
    expect(shared.container.textContent).not.toContain('Account 1')
    expect(shared.container.textContent).not.toContain('Main account')           // the scope label stays hidden
    shared.unmount()
    // A public render (shareView) of the server's reduced params draws exactly those, and none of the member's
    // controls: no Show as table, no See it now, no Change, no tick to share it: no menu at all (the W8.7 walk fix).
    const reduced = { ...byAccount, view: 'bar', share: true, rows: [
      { label: 'Account 1', label2: 'Account 2', v1: 10, n1: 1, s1: '', n: 1 },
      { label: 'Account 2', label2: 'Account 1', v1: 20, n1: 1, s1: '', n: 1 }] }
    const pub = render(<BuiltWidgetEmbed attrs={attrsOf(reduced)} shareView editable={false} />)
    expect(pub.container.textContent).toContain('Account 1')
    expect(pub.container.textContent).not.toContain('shown on shared pages')     // said to the member, never to a visitor
    expect(screen.queryByRole('button', { name: CARD_MENU })).toBeNull()
    pub.unmount()
    // control: the member's own page DOES offer Show as table (the public absence is the shareView rule)
    render(<BuiltWidgetEmbed attrs={attrsOf(reduced)} />)
    expect(rowNames()).toEqual(['Show as table'])
  })

  it('M5: a hidden value with no count says Not enough trades yet, with no number', () => {
    render(<BuiltWidgetEmbed attrs={attrsOf({ ...NUMBER, value: { v1: 5, n1: 4, s1: '', v2: null, s2: 'hide', v3: null, s3: 'hide',
      n3: 2, n: 4 } })} />)
    expect(screen.getByText('Not enough trades yet')).toBeInTheDocument()
    // control: with a count, the count stands under it
    const counted = screen.getByRole('button', { name: 'Expectancy: Not enough trades yet (2)' })
    expect(within(counted).getByTestId('figure-count')).toHaveTextContent('2 trades')
  })

  it('the number view as a table is its total, one row per measure slot', () => {
    render(<BuiltWidgetEmbed attrs={attrsOf(NUMBER)} />)
    pressRow('Show as table')
    const alt = screen.getByTestId('built-table-alt')
    const head = [...alt.querySelectorAll('thead th')].map((th) => th.textContent)
    // one count column, then the figures as the card draws them
    expect(head).toEqual(['Group', 'Trades', 'Net P&L', 'Win rate', 'Expectancy'])
    const cells = [...alt.querySelectorAll('tbody td')]
    expect(cells[0].textContent).toBe('All')
    expect(cells.slice(2).map((td) => td.textContent)).toEqual(['+$2,140.00', '55.0%, small sample', 'Too few'])
    expect(cells[4]).toHaveAttribute('title', 'Not enough trades yet (3)')
  })

  it('an empty payload shows its sentence, never a zero or a blank chart', () => {
    render(<BuiltWidgetEmbed attrs={attrsOf({ ...NUMBER, count: 0, value: { v1: null, n1: 0, s1: '', n: 0 },
      empty: 'No closed share trades in this range. Widen the range, or log a trade.' })} />)
    expect(document.body).toHaveTextContent('No closed share trades in this range. Widen the range, or log a trade.')
    expect(screen.queryByTestId('built-number-view')).toBeNull()
    expect(screen.queryByText('$0.00')).toBeNull()
  })

  it('a shared widget does not draw its scope label (an account name) in the body the archive rasterises', () => {
    render(<BuiltWidgetEmbed attrs={attrsOf({ ...NUMBER, share: true })} />)
    expect(screen.queryByText(/Main account/)).toBeNull()
    expect(screen.getByText('Last 90 days')).toBeInTheDocument()
  })

  it("the card's one menu holds the frame's rows and the widget's own", async () => {
    fetchSpy.mockImplementation(() => answer({ id: 'd-1', rev: 1, placedRev: 1, etag: 4, archived: false, summary: 'x' }))
    render(<BuiltWidgetEmbed attrs={attrsOf(NUMBER)} editable onUpdateParams={() => true} />)
    expect(rowNames()).toEqual(['See it now', 'Change', 'Show on shared pages', 'Show as table', 'How this is made', 'Manage this widget'])
    expect(menuRow('Show on shared pages')).toHaveAttribute('aria-checked', 'false')
    await settled()
  })

  it('the too-large form shows its sentence through the frame', () => {
    render(<BuiltWidgetEmbed attrs={attrsOf({ asOf: ASOF, source: 'manual', title: 'Big one', tooLarge: true,
      empty: "This widget's data was too large to save. Narrow it and try again." })} />)
    expect(screen.getByText("This widget's data was too large to save. Narrow it and try again.")).toBeInTheDocument()
  })
  it('table_alt_available_for_every_chart_view', () => {
    const rows = [{ label: 'Flag', v1: 10, n1: 1, s1: '', n: 1 }]
    const views = {
      number: {}, compare: { compare: { v1: 4, n1: 1, n: 1 }, compareLabel: 'Sep' }, bar: { rows },
      line: { series: rows }, heat: { cells: [{ label: '2026-10-20', v1: 10, n1: 1, s1: '' }] }, list: { rows },
      progress: { def: { display: { target: 100 } } },
      scatter: { measures: [M('R', 'r'), M('Net P&L', 'money')], points: [{ x: 1, y: 2, d: '2026-10-02', r: 'win' }] },
    }
    for (const [view, extra] of Object.entries(views)) {
      const { unmount } = render(<BuiltWidgetEmbed attrs={attrsOf({ ...TABLE, view, ...extra })} />)
      pressRow('Show as table')
      const alt = screen.getByTestId('built-table-alt')
      expect(alt.querySelector('table'), view).not.toBeNull()
      expect(alt.querySelectorAll('tbody tr').length, view).toBe(1)
      unmount()
    }
  })

  it('drill_opens_on_enter_and_escape_returns_focus', async () => {
    fetchSpy.mockImplementation(() => answer({ rows: tradeRows(2), more: 0, count: 2, live: false, note: null }))
    render(<BuiltWidgetEmbed attrs={attrsOf({ ...TABLE, view: 'bar' })} />)
    const bars = screen.getByTestId('built-bar-view')
    const marks = bars.querySelectorAll('[data-built-cell]')
    expect(marks.length).toBe(3)
    // one Tab stop for the group; the arrow keys move it
    expect([...marks].map((m) => m.getAttribute('tabindex'))).toEqual(['0', '-1', '-1'])
    act(() => marks[0].focus())
    fireEvent.keyDown(marks[0], { key: 'ArrowDown' })
    expect(document.activeElement).toBe(marks[1])
    expect([...marks].map((m) => m.getAttribute('tabindex'))).toEqual(['-1', '0', '-1'])
    expect(fetchSpy).toHaveBeenCalledTimes(0)                       // nothing is asked until a mark is opened
    fireEvent.keyDown(marks[1], { key: 'Enter' })
    const panel = await screen.findByRole('dialog', { name: 'Behind __proto__' })
    await within(panel).findByText('SYM0 long')
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(urlOf(0)).toBe('/api/j2/widget-definitions/drill')
    const body = bodyOf(0)
    expect(body.cell).toEqual({ label: '__proto__' })
    expect(body).toMatchObject({ defId: 'd-1', defRev: 1, snapshotCount: 47, snapshotAt: ASOF })
    // a window over the page, never a list squeezed into a card that is as tall as its figures
    expect(panel).toHaveAttribute('aria-modal', 'true')
    expect(screen.getByTestId('built-widget-embed').contains(panel)).toBe(false)
    await waitFor(() => expect(panel.contains(document.activeElement)).toBe(true))
    fireEvent.keyDown(document.activeElement, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(marks[1])                  // focus is back on the bar that opened it
  })

  it('drill_absent_in_share_view', () => {
    const r = render(<BuiltWidgetEmbed attrs={attrsOf({ ...TABLE, view: 'bar' })} shareView />)
    const bars = screen.getByTestId('built-bar-view')
    expect(bars.querySelectorAll('[data-built-cell]').length).toBe(0)
    expect(bars.querySelectorAll('[tabindex]').length).toBe(0)
    fireEvent.click(within(bars).getByText('Flag'))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(fetchSpy).toHaveBeenCalledTimes(0)
    r.unmount()
    // the table rows and the number too
    const t = render(<BuiltWidgetEmbed attrs={attrsOf(TABLE)} shareView />)
    expect(t.container.querySelectorAll('[data-built-cell]').length).toBe(0)
    t.unmount()
    const n = render(<BuiltWidgetEmbed attrs={attrsOf(NUMBER)} shareView />)
    expect(n.container.querySelectorAll('[data-built-cell]').length).toBe(0)
    n.unmount()
    // control: the same widget off a public page drills
    render(<BuiltWidgetEmbed attrs={attrsOf({ ...TABLE, view: 'bar' })} />)
    expect(screen.getByTestId('built-bar-view').querySelectorAll('[data-built-cell]').length).toBe(3)
  })

  it('drill_lists_40_and_more_and_flagged_label', async () => {
    fetchSpy.mockImplementation(() => answer({
      rows: tradeRows(40), more: 7, count: 46, live: true,
      note: 'That account is no longer in your Journal; showing all accounts. Live data; the snapshot was taken on Oct 24',
    }))
    render(<BuiltWidgetEmbed attrs={attrsOf(NUMBER)} />)
    fireEvent.click(screen.getByRole('button', { name: /^Net P&L:/ }))
    const panel = await screen.findByRole('dialog')
    const list = await within(panel).findByTestId('built-drill-rows')
    expect(list.querySelectorAll('li').length).toBe(40)
    expect(within(panel).getByText('and 7 more')).toBeInTheDocument()
    // the note is rendered as given
    expect(within(panel).getByTestId('built-drill-note').textContent)
      .toBe('That account is no longer in your Journal; showing all accounts. Live data; the snapshot was taken on Oct 24')
    // each trade links into the Journal; the flagged one says so
    const first = within(panel).getByRole('link', { name: 'SYM0 long' })
    expect(first).toHaveAttribute('href', '/journal-2-0/trade/t-0')        // ruling R-30
    const flagged = within(panel).getByRole('link', { name: 'SYM1 long' }).closest('li')
    expect(within(flagged).getByText('Flagged')).toBeInTheDocument()
    expect(within(first.closest('li')).queryByText('Flagged')).toBeNull()
    expect(bodyOf(0).cell).toEqual({})                             // a total drills the whole widget
  })

  it('a refused drill shows its sentence, and nothing else changes', async () => {
    fetchSpy.mockImplementation(() => answer({ detail: { code: 'rate', message: 'x' } }, 429))
    render(<BuiltWidgetEmbed attrs={attrsOf(NUMBER)} />)
    fireEvent.click(screen.getByRole('button', { name: /^Net P&L:/ }))
    const panel = await screen.findByRole('dialog')
    expect(await within(panel).findByText('Too many refreshes in a minute. Try again shortly.')).toBeInTheDocument()
    expect(screen.getByText('+$2,140.00')).toBeInTheDocument()
  })

  it('proto_label_groups_safely: a row labelled __proto__ renders and drills', async () => {
    fetchSpy.mockImplementation(() => answer({ rows: [], more: 0, count: 0, live: false, note: null }))
    const rows = [{ label: '__proto__', label2: 'constructor', v1: 5, n1: 1, s1: '', n: 1 },
      { label: 'hasOwnProperty', label2: '__proto__', v1: -3, n1: 1, s1: '', n: 1 }]
    render(<BuiltWidgetEmbed attrs={attrsOf({ ...TABLE, rows })} />)
    const table = screen.getByTestId('built-table-view')
    const row = within(table).getAllByText('__proto__')[0].closest('tr')
    expect(within(row).getByText('+$5.00')).toBeInTheDocument()
    expect(within(row).getByText('constructor')).toBeInTheDocument()
    fireEvent.keyDown(row, { key: 'Enter' })
    await screen.findByRole('dialog')
    expect(bodyOf(0).cell).toEqual({ label: '__proto__', label2: 'constructor' })
    expect(Object.prototype.polluted).toBeUndefined()
    expect({}.constructor).toBe(Object)
  })

  it('shared_body_has_no_summary_or_filter_text', () => {
    const p = {
      ...TABLE, view: 'bar', share: true, summary: 'Net P&L of CANARY-SUMMARY trades, split by setup',
      def: { v: 1, source: 'closed_trades', filters: [{ field: 'setup', op: 'in', values: ['CANARY-FILTER'], overridable: true }],
        display: { subtitle: 'CANARY-SUBTITLE', title: 'Net P&L by setup' } },
      filter: ['CANARY-FILTER'],
    }
    const shared = render(<BuiltWidgetEmbed attrs={attrsOf(p)} editable onUpdateParams={() => true} />)
    const body = shared.getByTestId('built-widget-embed')
    for (const canary of ['CANARY-SUMMARY', 'CANARY-FILTER', 'CANARY-SUBTITLE', 'Main account']) {
      expect(body.textContent, canary).not.toContain(canary)
    }
    expect(rowNames()).toEqual(['See it now', 'Change', 'Show on shared pages', 'Show as table'])   // nor how it is made
    shared.unmount()
    // control: private, the member sees their subtitle and gets the row (the summary is behind it)
    const own = render(<BuiltWidgetEmbed attrs={attrsOf({ ...p, share: false })} editable onUpdateParams={() => true} />)
    expect(own.getByTestId('built-widget-embed').textContent).toContain('CANARY-SUBTITLE')
    expect(rowNames()).toEqual(expect.arrayContaining(['How this is made', 'Manage this widget']))
  })

  it('How this is made shows the summary and opens the builder at this node; Manage opens My tools', async () => {
    fetchSpy.mockImplementation(() => answer({ id: 'd-1', rev: 1, placedRev: 1, etag: 4, archived: false, summary: 'x' }))
    const editor = { id: 'editor' }
    const getPos = () => 7
    render(<BuiltWidgetEmbed attrs={attrsOf({ ...NUMBER, summary: 'Net P&L of every closed trade in the last 90 days.' })}
      editable onUpdateParams={() => true} editor={editor} getPos={getPos} />)
    expect(fetchSpy).toHaveBeenCalledTimes(0)                       // nothing is read until the menu opens
    menuRows()
    expect(urlOf(0)).toBe('/api/j2/widget-definitions/d-1')
    pressRow('How this is made')
    const sheet = await screen.findByRole('dialog', { name: 'How this is made' })
    expect(within(sheet).getByText('Net P&L of every closed trade in the last 90 days.')).toBeInTheDocument()
    fireEvent.click(within(sheet).getByRole('button', { name: 'Edit widget' }))
    await waitFor(() => expect(openWidgetBuilder).toHaveBeenCalledTimes(1))
    expect(openWidgetBuilder).toHaveBeenCalledWith({ editor, from: { defId: 'd-1', getPos }, returnFocus: expect.any(HTMLElement) })
    pressRow('Manage this widget')
    await waitFor(() => expect(openMyTools).toHaveBeenCalledTimes(1))
    expect(openMyTools).toHaveBeenCalledWith({ editor, defId: 'd-1' })
  })

  it('a firm example says Edit a copy, and is not read from the member\'s widgets', async () => {
    fetchSpy.mockImplementation(() => answer({ examples: [] }))
    render(<BuiltWidgetEmbed attrs={attrsOf({ ...NUMBER, defId: 'shelf:pnl-by-setup' })} editable onUpdateParams={() => true} />)
    pressRow('How this is made')
    const sheet = await screen.findByRole('dialog', { name: 'How this is made' })
    expect(within(sheet).getByRole('button', { name: 'Edit a copy' })).toBeInTheDocument()
    expect(within(sheet).queryByRole('button', { name: 'Edit widget' })).toBeNull()
    // the only read is the shelf's; the member's own widget route is never asked about a firm example
    expect(fetchSpy.mock.calls.map(([u]) => u)).toEqual(['/api/j2/widget-definitions/shelf'])
  })

  it('updated_version_control_previews_then_applies', async () => {
    const OLD = 'Net P&L of every closed trade.'
    const NEW = 'Net P&L of closed trades tagged Flag.'
    const payload = { ...NUMBER, defRev: 3, summary: NEW, value: { v1: 900, n1: 10, s1: '', n: 10 }, share: true }
    fetchSpy.mockImplementation((url) => (url.endsWith('/run') ? answer(payload)
      : answer({ id: 'd-1', rev: 3, placedRev: 2, etag: 9, archived: false, summary: NEW })))
    const onUpdateParams = vi.fn(() => true)
    render(<BuiltWidgetEmbed attrs={attrsOf({ ...NUMBER, defRev: 2, summary: OLD })} editable onUpdateParams={onUpdateParams} />)
    await pressWhenThere('Updated version available')
    const sheet = await screen.findByRole('dialog', { name: 'How this is made' })
    // the new sentence beside the one this note runs
    expect(within(sheet).getAllByText(OLD).length).toBeGreaterThan(0)
    expect(within(sheet).getByTestId('built-how-latest').textContent).toBe(NEW)
    expect(onUpdateParams).not.toHaveBeenCalled()                   // a preview writes nothing
    fireEvent.click(within(sheet).getByRole('button', { name: 'Use the updated version' }))
    await waitFor(() => expect(onUpdateParams).toHaveBeenCalledTimes(1))
    const run = fetchSpy.mock.calls.findIndex(([u]) => u.endsWith('/run'))
    expect(bodyOf(run)).toMatchObject({ defId: 'd-1', defRev: 3 })
    const written = onUpdateParams.mock.calls[0][0]
    expect(written.defRev).toBe(3)
    expect(written.value.v1).toBe(900)
    expect(written.share).toBe(false)                               // a refresh never publishes
  })

  it('a widget at its latest revision offers no update', async () => {
    fetchSpy.mockImplementation(() => answer({ id: 'd-1', rev: 2, placedRev: 2, etag: 9, archived: false, summary: 's' }))
    render(<BuiltWidgetEmbed attrs={attrsOf({ ...NUMBER, defRev: 2 })} editable onUpdateParams={() => true} />)
    await settled()
    expect(rowNames()).toContain('How this is made')
    expect(queryRow('Updated version available')).toBeUndefined()
  })

  it('archived_shows_restore', async () => {
    fetchSpy.mockImplementation((url, init) => (init?.method === 'POST'
      ? answer({ id: 'd-1', archived: false })
      : answer({ id: 'd-1', rev: 1, placedRev: 1, etag: 3, archived: true, summary: 's' })))
    render(<BuiltWidgetEmbed attrs={attrsOf(NUMBER)} editable onUpdateParams={() => true} />)
    await pressWhenThere(RESTORE_ROW)
    expect(await screen.findByText('It is back in your widgets.')).toBeInTheDocument()
    expect(queryRow(RESTORE_ROW)).toBeUndefined()
    const post = fetchSpy.mock.calls.findIndex(([, init]) => init?.method === 'POST')
    expect(urlOf(post)).toBe('/api/j2/widget-definitions/d-1/unarchive')
  })

  it('a widget that could not be put back says that, and can be asked for again', async () => {
    fetchSpy.mockImplementation((url, init) => (init?.method === 'POST' ? answer({ detail: 'boom' }, 500)
      : answer({ id: 'd-1', rev: 1, placedRev: 1, etag: 3, archived: true, summary: 's' })))
    render(<BuiltWidgetEmbed attrs={attrsOf(NUMBER)} editable onUpdateParams={() => true} />)
    await pressWhenThere(RESTORE_ROW)
    expect(await screen.findByText('It could not be put back. Try again.')).toBeInTheDocument()
    expect(queryRow(RESTORE_ROW)).toBeTruthy()
  })

  it('consolidation: a 402 says the plan sentence, on the menu read and on Restore, never a generic failure', async () => {
    let plan = true
    fetchSpy.mockImplementation((url, init) => {
      if (init?.method === 'POST') return answer({ detail: 'Built widgets require a paid plan' }, 402)
      return plan ? answer({ detail: 'Built widgets require a paid plan' }, 402)
        : answer({ id: 'd-1', rev: 1, placedRev: 1, etag: 3, archived: true, summary: 's' })
    })
    render(<BuiltWidgetEmbed attrs={attrsOf(NUMBER)} editable onUpdateParams={() => true} />)
    await waitFor(() => expect(queryRow('Widgets need a paid plan.')).toBeTruthy())
    expect(menuRow('Widgets need a paid plan.')).toBeDisabled()       // it says so; there is nothing to press
    expect(queryRow("Couldn't check for updates.")).toBeUndefined()
    closeMenu()                                                      // closed, then reopened: read again
    plan = false
    await pressWhenThere(RESTORE_ROW)
    expect(await screen.findByText('Widgets need a paid plan.')).toBeInTheDocument()
    expect(screen.queryByText("Couldn't refresh. The saved snapshot is unchanged.")).toBeNull()
  })

  it('missing_definition_says_saved_copy', async () => {
    fetchSpy.mockImplementation(() => answer({ detail: 'Not Found' }, 404))
    render(<BuiltWidgetEmbed attrs={attrsOf(NUMBER)} editable onUpdateParams={() => true} />)
    await waitFor(() => expect(queryRow(SAVED_COPY_SENTENCE)).toBeTruthy())
    expect(SAVED_COPY_SENTENCE).toBe('Running from the saved copy in this note.')
    // the widget still draws its snapshot
    expect(screen.getByText('+$2,140.00')).toBeInTheDocument()
  })

  it('a read-only placed widget offers its table and nothing that changes it', () => {
    render(<BuiltWidgetEmbed attrs={attrsOf(NUMBER)} />)
    expect(rowNames()).toEqual(['Show as table'])
    expect(fetchSpy).toHaveBeenCalledTimes(0)
  })

  it('an empty closed-trades widget asks for a trade once, and that is the link', () => {
    render(<BuiltWidgetEmbed attrs={attrsOf({ ...NUMBER, count: 0, value: { v1: null, n1: 0, s1: '', n: 0 },
      empty: 'No closed share trades in this range. Widen the range, or log a trade.' })} />)
    expect(screen.getByRole('link', { name: 'log a trade' })).toHaveAttribute('href', '/journal/trades')
    expect(document.body.textContent.match(/log a trade/gi)).toHaveLength(1)
  })

  it('the foot says only what the name leaves open: one account, never "all" and never where the trades are from', () => {
    const { unmount } = render(<BuiltWidgetEmbed attrs={attrsOf({ ...NUMBER, scopeLabel: 'All my accounts' })} />)
    expect(screen.queryByText(/All my accounts/)).toBeNull()
    expect(screen.queryByText(/Your closed trades in the Journal/)).toBeNull()
    unmount()
    render(<BuiltWidgetEmbed attrs={attrsOf({ ...NUMBER, scopeLabel: 'Main account' })} />)
    expect(screen.getByText(/Main account/)).toBeInTheDocument()
  })

  it('the notice and footnotes render under the body', () => {
    render(<BuiltWidgetEmbed attrs={attrsOf({ ...TABLE, view: 'bar', notice: 'Based on your newest 5,000 trades.',
      footnotes: ['Max drawdown: within your newest 5,000 trades.'] })} />)
    expect(screen.getByText('Based on your newest 5,000 trades.')).toBeInTheDocument()
    expect(screen.getByTestId('built-footnotes').textContent).toBe('Max drawdown: within your newest 5,000 trades.')
  })
  it('an anchored drill panel closes on an outside click, and NOT when focus leaves it (non-modal)', async () => {
    fetchSpy.mockImplementation(() => answer({ rows: tradeRows(1), more: 0, count: 1, live: false, note: null }))
    render(<><button type="button">Elsewhere</button><Anchored View={BarView} params={{ ...TABLE, view: 'bar' }} /></>)
    const marks = screen.getByTestId('built-bar-view').querySelectorAll('[data-built-cell]')
    fireEvent.click(marks[0])
    await screen.findByRole('dialog')
    fireEvent.mouseDown(screen.getByRole('button', { name: 'Elsewhere' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    // focus leaving it (Tab out) does not close it
    fireEvent.click(marks[0])
    const panel = await screen.findByRole('dialog')
    const elsewhere = screen.getByRole('button', { name: 'Elsewhere' })
    fireEvent.blur(within(panel).getByRole('button', { name: 'Close' }), { relatedTarget: elsewhere })
    act(() => elsewhere.focus())
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    // Close closes it
    fireEvent.click(within(panel).getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('the anchored panel sits under its mark, clamped inside the widget, and flips above when there is no room', () => {
    const box = { left: 100, top: 50, width: 500, bottom: 350 }
    expect(anchorPosition(box, { left: 150, top: 92, bottom: 120 }, 360)).toEqual({ left: 50, top: 74, width: 360, maxHeight: PANEL_MAX_H })
    expect(anchorPosition(box, { left: 560, top: 92, bottom: 120 }, 360).left).toBe(140)
    expect(anchorPosition({ left: 0, top: 0, width: 300 }, { left: 250, top: 12, bottom: 40 }, 360)).toEqual({ left: 0, top: 44, width: 300, maxHeight: PANEL_MAX_H })
    // in a visible frame: no taller than the room under the mark (minus the gap and an 8 px margin), at most 320
    const frame = { top: 0, bottom: 300 }
    const under = anchorPosition({ left: 0, top: 0, width: 600, bottom: 300 }, { left: 0, top: 30, bottom: 58 }, 360, frame)
    expect(under).toEqual({ left: 0, top: 62, width: 360, maxHeight: 230 })
    expect(under.top + under.maxHeight).toBeLessThanOrEqual(frame.bottom)                 // nothing overflows
    expect(anchorPosition({ left: 0, top: 0, width: 600 }, { left: 0, top: 30, bottom: 58 }, 360, { top: 0, bottom: 2000 }).maxHeight)
      .toBe(PANEL_MAX_H)
    // too little room under the mark: it opens ABOVE, still inside the frame
    const above = anchorPosition({ left: 0, top: 0, width: 600, bottom: 300 }, { left: 0, top: 222, bottom: 250 }, 360, frame)
    expect(above.above).toBe(true)
    expect(above.bottom).toBe(300 - 222 + 4)
    expect(above.maxHeight).toBe(222 - 4 - 8)
    expect(300 - above.bottom - above.maxHeight).toBeGreaterThanOrEqual(frame.top)
  })

  it('a mouse or touch drill returns focus to the MARK when it closes, not to the editor that held it', async () => {
    asTouch()
    fetchSpy.mockImplementation(() => answer({ rows: [], more: 0, count: 0, live: false, note: null }))
    render(<><div contentEditable suppressContentEditableWarning data-testid="editor" tabIndex={0}>note text</div>
      <BuiltWidgetEmbed attrs={attrsOf({ ...TABLE, view: 'bar' })} /></>)
    const editor = screen.getByTestId('editor')
    act(() => editor.focus())                                       // the member was typing in the note
    const mark = screen.getByTestId('built-bar-view').querySelectorAll('[data-built-cell]')[0]
    fireEvent.click(mark)                                           // a tap: no keyboard focus moved to the mark
    const sheet = await screen.findByRole('dialog')
    fireEvent.click(within(sheet).getByRole('button', { name: /close/i }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(document.activeElement).toBe(mark)
    expect(document.activeElement).not.toBe(editor)
  })

  it('the window opened from the menu gives the focus back to the "…" when it closes', async () => {
    fetchSpy.mockImplementation(() => answer({ id: 'd-1', rev: 1, placedRev: 1, etag: 3, archived: false, summary: 's' }))
    render(<BuiltWidgetEmbed attrs={attrsOf(NUMBER)} editable onUpdateParams={() => true} />)
    await settled()
    pressRow('How this is made')
    const sheet = await screen.findByRole('dialog', { name: 'How this is made' })
    expect(screen.queryByRole('menu')).toBeNull()
    await waitFor(() => expect(sheet.contains(document.activeElement)).toBe(true))
    fireEvent.keyDown(sheet, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(document.activeElement).toBe(screen.getByRole('button', { name: CARD_MENU }))
  })

  it('a menu read that fails, or offline, says it could not check; a 404 while wave 8 is dark says Not available', async () => {
    fetchSpy.mockImplementation(() => answer({ detail: 'boom' }, 500))
    const r = render(<BuiltWidgetEmbed attrs={attrsOf(NUMBER)} editable onUpdateParams={() => true} />)
    await waitFor(() => expect(queryRow(CHECK_FAILED_SENTENCE)).toBeTruthy())
    expect(CHECK_FAILED_SENTENCE).toBe("Couldn't check for updates.")
    r.unmount()
    // offline: no request, the same sentence
    fetchSpy.mockClear()
    const online = vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false)
    const off = render(<BuiltWidgetEmbed attrs={attrsOf(NUMBER)} editable onUpdateParams={() => true} />)
    await waitFor(() => expect(queryRow(CHECK_FAILED_SENTENCE)).toBeTruthy())
    expect(fetchSpy).toHaveBeenCalledTimes(0)
    off.unmount()
    online.mockRestore()
    // dark wave: a 404 is the wave
    flags.w8 = false
    fetchSpy.mockImplementation(() => answer({ detail: 'Not Found' }, 404))
    render(<BuiltWidgetEmbed attrs={attrsOf(NUMBER)} editable onUpdateParams={() => true} />)
    await waitFor(() => expect(queryRow(UNAVAILABLE_SENTENCE)).toBeTruthy())
    expect(UNAVAILABLE_SENTENCE).toBe('Not available right now.')
    expect(queryRow(SAVED_COPY_SENTENCE)).toBeUndefined()
  })
  it('the anchored panel re-anchors when the window resizes, and its height fits the widget\u2019s visible area', async () => {
    fetchSpy.mockImplementation(() => answer({ rows: tradeRows(1), more: 0, count: 1, live: false, note: null }))
    render(<Anchored View={BarView} params={{ ...TABLE, view: 'bar' }} />)
    const mark = screen.getByTestId('built-bar-view').querySelectorAll('[data-built-cell]')[1]
    fireEvent.click(mark)
    const panel = await screen.findByRole('dialog')
    expect(panel.style.left).toBe('0px')
    // the layout moves: the mark is now 200 px in, the widget 600 wide, the frame 300 tall
    const frame = screen.getByTestId('frame')
    Object.defineProperty(frame, 'clientHeight', { configurable: true, get: () => 300 })
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function rect() {
      if (this === mark) return { left: 200, top: 30, bottom: 58, right: 600, width: 400, height: 28 }
      return { left: 0, top: 0, bottom: 300, right: 600, width: 600, height: 300 }
    })
    act(() => { window.dispatchEvent(new Event('resize')) })
    expect(panel.style.left).toBe('200px')
    expect(panel.style.top).toBe('62px')
    // the room under the mark inside the 300 px frame (300 - 58 - 4 - 8): the panel cannot overflow it
    expect(panel.style.maxHeight).toBe('230px')
    expect(62 + 230).toBeLessThanOrEqual(300)
    vi.restoreAllMocks()
  })
  it('a click on the Line overlay while its panel is open neither closes nor reopens it', async () => {
    fetchSpy.mockImplementation(() => answer({ rows: tradeRows(1), more: 0, count: 1, live: false, note: null }))
    render(<BuiltWidgetEmbed attrs={attrsOf({ ...TABLE, view: 'line', rows: [],
      series: [{ label: '2026-09', v1: 1, n1: 1, s1: '' }, { label: '2026-10', v1: 2, n1: 1, s1: '' }] })} />)
    const overlay = screen.getByTestId('built-line-view').querySelector('[data-overlay]')
    fireEvent.pointerDown(overlay, { pointerType: 'mouse' })
    fireEvent.click(overlay, { clientX: 9999 })
    const panel = await screen.findByRole('dialog', { name: 'Behind Oct 2026' })
    fireEvent.mouseDown(overlay)
    fireEvent.pointerDown(overlay, { pointerType: 'mouse' })
    fireEvent.click(overlay, { clientX: 9999 })
    expect(screen.getByRole('dialog')).toBe(panel)                   // the same element: never closed
    expect(fetchSpy).toHaveBeenCalledTimes(1)                        // nor asked again
  })

  // ── fix round 4 ─────────────────────────────────────────────────────────────────────────────────────────
  const LINE = { ...TABLE, view: 'line', rows: [],
    series: [{ label: '2026-09', v1: 1, n1: 1, s1: '' }, { label: '2026-10', v1: 2, n1: 1, s1: '' }] }

  it('a press on ANOTHER widget\u2019s drill surface closes this widget\u2019s panel (only its own is exempt)', async () => {
    fetchSpy.mockImplementation(() => answer({ rows: tradeRows(1), more: 0, count: 1, live: false, note: null }))
    render(<><Anchored View={LineView} params={LINE} /><Anchored View={LineView} params={LINE} /></>)
    const [a, b] = screen.getAllByTestId('built-line-view').map((svg) => svg.querySelector('[data-overlay]'))
    fireEvent.pointerDown(a, { pointerType: 'mouse' })
    fireEvent.click(a, { clientX: 9999 })
    const panel = await screen.findByRole('dialog', { name: 'Behind Oct 2026' })
    expect(screen.getAllByTestId('box')[0].contains(panel)).toBe(true)
    // control: a press on its OWN surface leaves it open
    fireEvent.mouseDown(a)
    expect(screen.getByRole('dialog')).toBe(panel)
    // a press on the other widget's surface closes it
    fireEvent.mouseDown(b)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('a mouse drill leaves no readout behind when its panel closes', async () => {
    fetchSpy.mockImplementation(() => answer({ rows: tradeRows(1), more: 0, count: 1, live: false, note: null }))
    render(<BuiltWidgetEmbed attrs={attrsOf(LINE)} />)
    const overlay = screen.getByTestId('built-line-view').querySelector('[data-overlay]')
    fireEvent.pointerDown(overlay, { pointerType: 'mouse' })
    fireEvent.click(overlay, { clientX: 9999 })
    const panel = await screen.findByRole('dialog', { name: 'Behind Oct 2026' })
    expect(screen.queryByTestId('built-line-readout')).toBeNull()            // a click selects nothing
    fireEvent.mouseDown(within(panel).getByRole('button', { name: 'Close' }))
    fireEvent.click(within(panel).getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    const mark = screen.getByTestId('built-line-view').querySelector('[data-period="1"]')
    expect(document.activeElement).toBe(mark)                                // focus came back to the mark...
    expect(screen.queryByTestId('built-line-readout')).toBeNull()            // ...and no readout stands there
    // control: Escape (a key) brings focus back AND its readout, which is the keyboard's to have
    fireEvent.pointerDown(overlay, { pointerType: 'mouse' })
    fireEvent.click(overlay, { clientX: 9999 })
    const again = await screen.findByRole('dialog', { name: 'Behind Oct 2026' })
    await waitFor(() => expect(again.contains(document.activeElement)).toBe(true))
    fireEvent.keyDown(again, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.getByTestId('built-line-readout').firstChild.textContent).toBe('Oct 2026')
  })

  it('a short widget: with no room above, the panel keeps a floor of min(PANEL_MIN_H, frame client height - 16)', () => {
    const box = { left: 0, top: 0, width: 600, bottom: 100 }
    // 20 px under the mark and 28 above: no room either side
    const short = anchorPosition(box, { left: 0, top: 40, bottom: 68 }, 360, { top: 0, bottom: 100, clientHeight: 100 })
    expect(short.above).toBeUndefined()
    expect(short.top).toBe(72)
    expect(short.maxHeight).toBe(Math.min(PANEL_MIN_H, 100 - 16))                       // 84, not a 20 px sliver
    // the floor is the frame's CLIENT height (its rect includes a border or a scrollbar)
    expect(anchorPosition(box, { left: 0, top: 40, bottom: 68 }, 360, { top: 0, bottom: 100, clientHeight: 90 }).maxHeight)
      .toBe(74)
    // a tall frame: the floor is PANEL_MIN_H
    expect(anchorPosition({ ...box, bottom: 400 }, { left: 0, top: 40, bottom: 380 }, 360, { top: 0, bottom: 400, clientHeight: 400 }).maxHeight)
      .toBe(PANEL_MIN_H)
    // control: with room under the mark, the room is the height (no floor needed)
    expect(anchorPosition(box, { left: 0, top: 0, bottom: 10 }, 360, { top: 0, bottom: 400, clientHeight: 400 }).maxHeight)
      .toBe(Math.min(PANEL_MAX_H, 400 - 10 - 4 - 8))
  })

  it('the panel reads its frame\u2019s client height for that floor', async () => {
    fetchSpy.mockImplementation(() => answer({ rows: tradeRows(1), more: 0, count: 1, live: false, note: null }))
    render(<Anchored View={BarView} params={{ ...TABLE, view: 'bar' }} />)
    const mark = screen.getByTestId('built-bar-view').querySelectorAll('[data-built-cell]')[1]
    fireEvent.click(mark)
    const panel = await screen.findByRole('dialog')
    const frame = screen.getByTestId('frame')
    Object.defineProperty(frame, 'clientHeight', { configurable: true, get: () => 90 })
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function rect() {
      if (this === mark) return { left: 0, top: 40, bottom: 68, right: 600, width: 600, height: 28 }
      return { left: 0, top: 0, bottom: 100, right: 600, width: 600, height: 100 }
    })
    act(() => { window.dispatchEvent(new Event('resize')) })
    expect(panel.style.top).toBe('72px')
    expect(panel.style.maxHeight).toBe('74px')                                            // 90 - 16
    vi.restoreAllMocks()
  })

  it('the card is as tall as what stands in it: its frame neither has a height of its own nor scrolls', () => {
    const css = readFileSync(join(process.cwd(), 'src/pages/journal-2-0/components/notebook/widgets/SnapshotFrame.module.css'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
    const rule = /(?:^|\})\s*\.frame\s*\{([^}]*)\}/.exec(css)[1]
    expect(rule).not.toMatch(/overflow|(?:^|[^-])height\s*:|scrollbar-gutter/)
  })
})

// Task 10.19: "Updated version available" for a ready-made (shelf:) widget, applied only on the member's click.
describe('a ready-made widget and its newer revision', () => {
  const SHELF_ID = 'shelf:pnl-by-setup'
  const OLD = 'Net P&L of every closed trade.'
  const NEW = 'Net P&L of closed trades, split by setup.'
  const NEW_PLAN = { v: 1, source: 'closed_trades', groupBy: 'setup' }
  const shelfBody = (rev) => ({
    examples: [{ id: SHELF_ID, rev, name: 'Net P&L by setup', description: 'd', keywords: [], plan: NEW_PLAN, summary: NEW }],
  })
  const RUN = {
    ...NUMBER, defId: SHELF_ID, defRev: 2, summary: NEW, def: NEW_PLAN, latestRev: 2, share: true,
    value: { v1: 900, n1: 10, s1: '', n: 10 },
  }
  const { defRev: _none, ...NUMBER_NO_REV } = NUMBER
  const PLACED = { ...NUMBER_NO_REV, defId: SHELF_ID, summary: OLD }   // no defRev: a wave 8 placement, revision 1
  const serveShelf = (rev, { run = RUN } = {}) => fetchSpy.mockImplementation((url) => (url.endsWith('/run') ? answer(run)
    : url.endsWith('/shelf') ? answer(shelfBody(rev)) : answer({}, 404)))
  const runCalls = () => fetchSpy.mock.calls.filter(([u]) => u.endsWith('/run'))

  /** A real editor holding the placed widget: the host's write is ONE `setNodeMarkup` transaction (as the note's
   *  `updateAttributes` is), and every transaction that changes the document is counted. */
  function hosted(params) {
    const node = widgetEmbedNode('builtWidget', params)
    const ed = new Editor({
      extensions: buildExtensions(),
      content: { type: 'doc', content: [{ type: 'widgetEmbed', attrs: node.attrs }, { type: 'paragraph' }] },
    })
    const changes = []
    ed.on('transaction', ({ transaction }) => { if (transaction.docChanged) changes.push(transaction) })
    const onUpdateParams = (next) => {
      const cur = ed.state.doc.firstChild
      ed.view.dispatch(ed.state.tr.setNodeMarkup(0, undefined, { ...cur.attrs, params: next, fallback: null }))
      return true
    }
    return { ed, changes, onUpdateParams, attrs: node.attrs }
  }
  const placedParams = (ed) => ed.getJSON().content[0].attrs.params

  it('shelf_placement_without_def_rev_is_rev_one: no defRev is offered revision 2, and is not offered revision 1', async () => {
    serveShelf(2)
    const { unmount } = render(<BuiltWidgetEmbed attrs={attrsOf(PLACED)} editable onUpdateParams={() => true} />)
    await waitFor(() => expect(queryRow('Updated version available')).toBeTruthy())
    unmount()
    __resetBuiltCaches()
    serveShelf(1)
    render(<BuiltWidgetEmbed attrs={attrsOf(PLACED)} editable onUpdateParams={() => true} />)
    await settled()
    expect(rowNames()).toContain('How this is made')
    expect(queryRow('Updated version available')).toBeUndefined()
  })

  it('newer_rev_shows_control_and_side_by_side_summaries', async () => {
    serveShelf(2)
    render(<BuiltWidgetEmbed attrs={attrsOf(PLACED)} editable onUpdateParams={() => true} />)
    expect(fetchSpy).toHaveBeenCalledTimes(0)                       // nothing is read until the menu opens
    await pressWhenThere('Updated version available')
    const sheet = await screen.findByRole('dialog', { name: 'How this is made' })
    expect(within(sheet).getByText('In this note')).toBeInTheDocument()
    expect(within(sheet).getByText('Updated')).toBeInTheDocument()
    // each sentence in its OWN column: the top summary of the sheet also says OLD, so it cannot stand in for this
    const mine = within(sheet).getByText('In this note').parentElement
    expect(within(mine).getByText(OLD)).toBeInTheDocument()
    expect(within(mine).queryByText(NEW)).toBeNull()
    expect(within(within(sheet).getByText('Updated').parentElement).queryByText(OLD)).toBeNull()
    expect(within(sheet).getByTestId('built-how-latest').textContent).toBe(NEW)  // beside the newer one
    expect(within(sheet).getByRole('button', { name: 'Use the updated version' })).toBeInTheDocument()
    expect(within(sheet).getByRole('button', { name: 'Edit a copy' })).toBeInTheDocument()   // still there
    expect(runCalls()).toHaveLength(0)
    expect(fetchSpy.mock.calls.map(([u]) => u)).toEqual(['/api/j2/widget-definitions/shelf'])
  })

  it('same_rev_no_control', async () => {
    serveShelf(2)
    render(<BuiltWidgetEmbed attrs={attrsOf({ ...PLACED, defRev: 2 })} editable onUpdateParams={() => true} />)
    await settled()
    expect(rowNames()).toContain('How this is made')
    expect(queryRow('Updated version available')).toBeUndefined()
    expect(queryRow("Couldn't check for updates.")).toBeUndefined()
  })

  it('no_change_until_click: opening the menu and the sheet and closing them makes zero document transactions', async () => {
    serveShelf(2)
    const host = hosted(PLACED)
    render(<BuiltWidgetEmbed attrs={host.attrs} editable onUpdateParams={host.onUpdateParams} />)
    await pressWhenThere('Updated version available')
    const sheet = await screen.findByRole('dialog', { name: 'How this is made' })
    fireEvent.keyDown(sheet, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'How this is made' })).toBeNull())
    menuRows()                                                       // and the menu reopened and closed again
    closeMenu()
    expect(host.changes).toHaveLength(0)
    expect(runCalls()).toHaveLength(0)                               // the widget was not even re-run
    expect(placedParams(host.ed).defRev).toBeUndefined()             // the placement is exactly what it was
    host.ed.destroy()
  })

  it('apply_is_one_transaction_with_new_def: one click re-runs at the new revision and writes ONE document change', async () => {
    serveShelf(2)
    const host = hosted(PLACED)
    render(<BuiltWidgetEmbed attrs={host.attrs} editable onUpdateParams={host.onUpdateParams} />)
    await pressWhenThere('Updated version available')
    const sheet = await screen.findByRole('dialog', { name: 'How this is made' })
    fireEvent.click(within(sheet).getByRole('button', { name: 'Use the updated version' }))
    await waitFor(() => expect(host.changes).toHaveLength(1))        // counted: ONE transaction changed the note
    expect(runCalls()).toHaveLength(1)
    expect(JSON.parse(runCalls()[0][1].body)).toMatchObject({ defId: SHELF_ID, defRev: 2 })
    const written = placedParams(host.ed)
    expect(written.defRev).toBe(2)
    expect(written.def).toEqual(NEW_PLAN)                            // the new frozen copy, in the same write
    expect(written.summary).toBe(NEW)
    expect(written.value.v1).toBe(900)
    expect(written.share).toBe(false)                                // a refresh never publishes
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'How this is made' })).toBeNull())
    expect(host.changes).toHaveLength(1)                             // and nothing else followed it
    host.ed.destroy()
  })

  it('a failed re-run changes nothing and says so', async () => {
    fetchSpy.mockImplementation((url) => (url.endsWith('/run') ? answer({ detail: { code: 'busy', message: '' } }, 503)
      : answer(shelfBody(2))))
    const host = hosted(PLACED)
    render(<BuiltWidgetEmbed attrs={host.attrs} editable onUpdateParams={host.onUpdateParams} />)
    await pressWhenThere('Updated version available')
    const sheet = await screen.findByRole('dialog', { name: 'How this is made' })
    fireEvent.click(within(sheet).getByRole('button', { name: 'Use the updated version' }))
    expect(await screen.findByText('Busy right now. Try again in a moment.')).toBeInTheDocument()
    expect(host.changes).toHaveLength(0)
    host.ed.destroy()
  })

  it('shelf_get_failure_sentence: a failed read says the check did not happen, and offers no update', async () => {
    fetchSpy.mockImplementation(() => answer({ detail: 'boom' }, 500))
    render(<BuiltWidgetEmbed attrs={attrsOf(PLACED)} editable onUpdateParams={() => true} />)
    await waitFor(() => expect(queryRow("Couldn't check for updates.")).toBeTruthy())
    expect(queryRow('Updated version available')).toBeUndefined()
    expect(rowNames()).toContain('How this is made')
  })

  it('a shelf read refused while wave 8 is dark says Not available right now.', async () => {
    fetchSpy.mockImplementation(() => answer({ detail: 'Not Found' }, 404))
    render(<BuiltWidgetEmbed attrs={attrsOf(PLACED)} editable onUpdateParams={() => true} />)
    await waitFor(() => expect(queryRow(UNAVAILABLE_SENTENCE)).toBeTruthy())
  })

  it('the shelf is read once per tab: a SECOND embed mounted later asks nobody', async () => {
    serveShelf(2)
    const first = render(<BuiltWidgetEmbed attrs={attrsOf(PLACED)} editable onUpdateParams={() => true} />)
    await waitFor(() => expect(queryRow('Updated version available')).toBeTruthy())
    first.unmount()
    render(<BuiltWidgetEmbed attrs={attrsOf(PLACED)} editable onUpdateParams={() => true} />)   // another widget, same tab
    await waitFor(() => expect(queryRow('Updated version available')).toBeTruthy())
    expect(fetchSpy.mock.calls.filter(([u]) => u.endsWith('/shelf'))).toHaveLength(1)
  })
})
