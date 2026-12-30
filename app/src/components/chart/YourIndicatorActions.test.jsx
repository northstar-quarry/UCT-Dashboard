// The doors on one of the member's own indicators in the Indicators window (Studio lane R1, second slice).
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import YourIndicatorActions, { nameOfDefinition } from './YourIndicatorActions'
import WINDOW_SRC from './ChartSettingsIndicators.jsx?raw'
import { WorkspaceContext } from '../../pages/charts/WorkspaceContext'
import { PIN_ADDED, PIN_ALREADY, PIN_NEW, PIN_CONFIRM, PIN_REFUSED, PIN_LABEL, PIN_TABLE_LABEL, pinSentence, tableKeyOf } from '../../pages/charts/widgets/indicatorsWidgetModel'
import { BOARD_LABEL } from './builder/studio/SaveReceipt'
import { SCREENER_COLUMN_LABEL } from './builder/studio/saveInsight'
import { SCREENER_COLUMN_LABEL as RECEIPT_COLUMN_LABEL } from './builder/studio/SaveReceipt'
import { SET_ALERT_LABEL, ALERT_NEEDS_CHART, alertTargetOf, receiptAlertTarget } from './builder/studio/receiptAlert'
import { screenerColumnHref } from '../../pages/watchlist/indicatorColumns'
import TOOLBAR_SRC from './ChartToolbar.jsx?raw'
import PANE_SRC from './pane/ChartPane.jsx?raw'
import STOCKCHART_SRC from '../StockChart.jsx?raw'

// (2026-12-28) which indicators can draw a table: the server's list, stood in for (`hooks/useIndicatorTables`)
const tablesIo = vi.hoisted(() => ({ list: [], asked: [] }))
vi.mock('../../hooks/useIndicatorTables', () => ({
  useIndicatorTableCatalog: (enabled, how) => { tablesIo.asked.push([enabled, how]); return enabled ? tablesIo.list : [] },
}))

afterEach(() => { cleanup(); vi.restoreAllMocks(); tablesIo.list = []; tablesIo.asked.length = 0 })

const MINE = { id: 'u_0123456789ab', label: 'My indicator' }
const doors = (over = {}) => ({ canModify: () => true, modify: vi.fn(), editFormula: vi.fn(), customCopy: vi.fn(), ...over })
/** The two reads the share panel makes on opening; returns the list of calls it saw. */
function shareRoutes() {
  const calls = []
  global.fetch = vi.fn(async (url, opts = {}) => {
    calls.push(`${opts.method || 'GET'} ${url}`)
    const body = /\/share$/.test(url) ? { token: null }
      : /\/list$/.test(url) ? { listed: false, requested: false, shared: false } : null
    return body ? { ok: true, status: 200, json: async () => body }
      : { ok: false, status: 404, json: async () => ({ detail: 'no route' }) }
  })
  return calls
}
const code = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')

describe('the doors on a member’s own indicator', () => {
  it('Modify, Edit formula and Custom copy call the host’s doors with this indicator', () => {
    const d = doors()
    render(<YourIndicatorActions def={MINE} doors={d} />)
    fireEvent.click(screen.getByTestId('your-indicator-modify'))
    fireEvent.click(screen.getByTestId('your-indicator-edit'))
    fireEvent.click(screen.getByTestId('your-indicator-copy'))
    expect(d.modify).toHaveBeenCalledWith(MINE.id)
    expect(d.editFormula).toHaveBeenCalledWith(MINE.id)
    expect(d.customCopy).toHaveBeenCalledWith(MINE, {})
  })

  it('"Run over a list" opens the Screener’s address for this indicator, in this tab', () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null)
    render(<YourIndicatorActions def={MINE} doors={doors()} />)
    const run = screen.getByTestId('your-indicator-run')
    expect(run.textContent).toBe('Run over a list')
    fireEvent.click(run)
    expect(open).toHaveBeenCalledWith(`/screener?scan=${MINE.id}`, '_self')
  })

  it('a press on a door never also presses the row behind it', () => {
    vi.spyOn(window, 'open').mockImplementation(() => null)
    const rowClick = vi.fn()
    render(<div onClick={rowClick}><YourIndicatorActions def={MINE} doors={doors()} /></div>)
    for (const id of ['your-indicator-modify', 'your-indicator-edit', 'your-indicator-copy', 'your-indicator-run']) {
      fireEvent.click(screen.getByTestId(id))
    }
    expect(rowClick).not.toHaveBeenCalled()
  })

  it('CONTROL: an indicator with no stored id (a draft) offers no run, and no Modify without access', () => {
    render(<YourIndicatorActions def={{ id: 'draft_1' }} doors={doors({ canModify: () => false })} />)
    expect(screen.queryByTestId('your-indicator-run')).toBeNull()
    expect(screen.queryByTestId('your-indicator-modify')).toBeNull()
    expect(screen.getByTestId('your-indicator-edit')).toBeTruthy()
  })

  it('CONTROL: nothing renders without a definition or without doors', () => {
    const { container, rerender } = render(<YourIndicatorActions def={null} doors={doors()} />)
    expect(container.firstChild).toBeNull()
    rerender(<YourIndicatorActions def={MINE} doors={null} />)
    expect(container.firstChild).toBeNull()
  })

  it('Share opens the builder’s own share panel for THIS indicator, in a window named after it', async () => {
    const calls = shareRoutes()
    render(<YourIndicatorActions def={MINE} doors={doors()} />)
    expect(screen.queryByRole('dialog')).toBeNull()                    // nothing is opened, or read, until asked
    expect(calls).toEqual([])
    fireEvent.click(screen.getByTestId('your-indicator-share'))
    const dialog = await screen.findByRole('dialog', { name: 'Share My indicator' })
    // the real panel, reading both consents for this id and granting neither
    // in the member's word for it: this is an indicator's row (the Screener's panel says "formula")
    await within(dialog).findByText(/This indicator is private/i)
    expect(within(dialog).getByRole('heading', { name: 'Share this indicator' })).toBeTruthy()
    expect(dialog.textContent).not.toMatch(/this formula/i)
    expect(within(dialog).getByTestId('library-block')).toBeTruthy()
    // ⛔ WAIT FOR THE READS; THE TEXT DOES NOT PROVE THEM. The panel says "private" from its FIRST
    // render, and its two reads are effects React runs in a LATER task: when that text first shows,
    // zero reads have been made (measured, every time). This used to check `calls` right after the
    // text and passed only while React's effect task beat Testing Library's setTimeout(0) -- not on a
    // busy runner (2026-11-17 run 44108868048, a 499-file shard: `Set{}`). The share read has LANDED
    // when the panel offers to make a link (it refuses to before, so the disclosure cannot be skipped).
    await waitFor(() => expect(within(dialog).getByRole('button', { name: /Create a share link/ })).toBeEnabled())
    await waitFor(() => expect(new Set(calls)).toEqual(new Set([
      `GET /api/user-definitions/${MINE.id}/share`,
      `GET /api/user-definitions/${MINE.id}/list`,
    ])))
    expect(calls.some((c) => !c.startsWith('GET'))).toBe(false)
  })

  it('a press or a key inside the share window never reaches the row behind it, and closing it leaves the row alone', async () => {
    shareRoutes()
    const rowClick = vi.fn(); const rowDown = vi.fn(); const rowKey = vi.fn()
    render(<div onClick={rowClick} onMouseDown={rowDown} onKeyDown={rowKey}>
      <YourIndicatorActions def={MINE} doors={doors()} /></div>)
    fireEvent.click(screen.getByTestId('your-indicator-share'))
    const dialog = await screen.findByRole('dialog')
    const inside = await within(dialog).findByTestId('library-block')
    fireEvent.mouseDown(inside); fireEvent.click(inside); fireEvent.keyDown(inside, { key: 'a' })
    fireEvent.click(within(dialog).getByRole('button', { name: /close/i }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(rowClick).not.toHaveBeenCalled()
    expect(rowDown).not.toHaveBeenCalled()
    expect(rowKey).not.toHaveBeenCalled()
    // CONTROL: the same three events on the row itself do reach it, so the check above can fail
    const row = screen.getByTestId('your-indicator-actions')
    fireEvent.mouseDown(row); fireEvent.click(row); fireEvent.keyDown(row, { key: 'a' })
    expect([rowClick, rowDown, rowKey].map((f) => f.mock.calls.length)).toEqual([1, 1, 1])
  })

  it('CONTROL: a draft (no stored id) has nothing to share, and the name is read wherever the definition keeps it', () => {
    render(<YourIndicatorActions def={{ id: 'draft_1' }} doors={doors()} />)
    expect(screen.queryByTestId('your-indicator-share')).toBeNull()
    expect(nameOfDefinition({ label: ' A ' })).toBe('A')
    expect(nameOfDefinition({ meta: { name: 'B' } })).toBe('B')
    expect(nameOfDefinition({ label: 7 })).toBe('')
    expect(nameOfDefinition(null)).toBe('')
  })

  it('⛔ the doors sit on a line of their own under the name (stylesheet + source rail)', () => {
    // Five doors on the name's line left the name no room (production, 2026-11-17). jsdom does no
    // layout, so this pins the rules that make the second line AND the nesting they depend on; the
    // measurement itself is a real-browser check on the live page.
    const css = fs.readFileSync(path.resolve(__dirname, './ChartSettingsIndicators.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    // a rule's body by its WHOLE selector (anchored at the start of a rule, so `.resRowOwn` is not
    // found inside `.resRowOwn .resMain`)
    const rule = (sel) => {
      const at = new RegExp(`(?:^|[}])\\s*${sel.replace(/[.]/g, '[.]')}\\s*[{]([^}]*)[}]`).exec(css)
      return at ? at[1] : null
    }
    // ⛔ THE DOORS ARE INSIDE `.resMain`, so `.resMain` is what wraps. The first fix wrapped the ROW
    // and gave the doors a whole-line basis inside a `.resMain` that could not wrap: the name was
    // squeezed to zero width on production.
    expect(rule('.resRowOwn .resMain')).toMatch(/flex-wrap:\s*wrap/)
    expect(rule('.resRowOwn .resActions')).toMatch(/flex:\s*1 0 100%/)        // the whole second line
    expect(rule('.resRowOwn .resActions')).toMatch(/flex-wrap:\s*wrap/)        // and it wraps when narrow
    expect(rule('.resRowOwn')).not.toMatch(/flex-wrap/)                         // the row itself stays one line
    expect(rule('.resRowOwn .resMain')).not.toMatch(/flex:\s*1 1 0\b/)
    // ⛔ on a phone (2026-12-30) the "On chart" corner takes no room from the doors: beside it they had 178px, three lines
    const phone = [...css.matchAll(/@media \(max-width: 620px\) \{((?:[^{}]*\{[^{}]*\})*)/g)].map((m) => m[1]).join('')
    expect(phone).toMatch(/\.resRowOwn \.resAdd, \.resRowOwn \.resActive \{[^}]*position:\s*absolute/)
    expect(phone).toMatch(/\.resRowOwn \.resAction \{[^}]*height:\s*34px/)
    // CONTROL: the reader sees a real rule, and a rule that is not there is null
    expect(rule('.resActions')).toMatch(/display:\s*flex/)
    expect(rule('.noSuchRule')).toBeNull()
    // the window marks the member's own rows, and only those that have doors
    const w = code(WINDOW_SRC)
    expect(w).toMatch(/row\.userDefined && definitionDoors \? styles\.resRowOwn : ''/)
    // and the nesting the rules assume: between `.resMain` opening and the doors, every span and
    // button that opened has closed, so the doors are a direct child of `.resMain`
    const open = w.indexOf('<span className={`${styles.resMain}')
    const doors = w.indexOf('<YourIndicatorActions', open)
    expect(open).toBeGreaterThan(-1)
    expect(doors).toBeGreaterThan(open)
    const between = w.slice(w.indexOf('>', open) + 1, doors)
    const count = (needle) => between.split(needle).length - 1
    expect(count('<span')).toBeGreaterThan(0)
    expect(count('<span')).toBe(count('</span>'))
    expect(count('<button')).toBe(count('</button>'))
    // CONTROL: the count sees a missing close (the doors moved out of `.resMain` would read so)
    const moved = `${between}</span>`
    expect(moved.split('<span').length).not.toBe(moved.split('</span>').length)
  })

  it('the Indicators window uses these doors for the member’s own rows (source rail; comments stripped)', () => {
    const w = code(WINDOW_SRC)
    expect(w).toMatch(/<YourIndicatorActions def=\{d\} doors=\{definitionDoors\}/)
    expect(w).not.toMatch(/data-testid="your-indicator-edit"/)       // one implementation, not two
  })
})


// ─── "Show on my board" (2026-12-28) ─────────────────────────────────────────────────────────────────────────
describe('"Show on my board" on a row of Your indicators', () => {
  const STORED = {
    id: 'u_0123456789ab', label: 'My indicator', compute: { kind: 'ast', ast: { type: 'series', name: 'close' } },
    plots: [{ key: 'guide', style: 'hlines' }, { key: 'line', style: 'line' }, { key: 'sig', style: 'markers' }],
  }
  const onBoard = (door, ui) => (
    <WorkspaceContext.Provider value={{ showIndicatorOnBoard: door }}>{ui}</WorkspaceContext.Provider>
  )

  it('asks the board for the output a column of it shows, and says the board’s own sentence', () => {
    const door = vi.fn(() => PIN_ADDED)
    render(onBoard(door, <YourIndicatorActions def={STORED} doors={doors()} />))
    const press = screen.getByTestId('your-indicator-board')
    expect(press.textContent).toBe(PIN_LABEL)
    expect(screen.queryByTestId('your-indicator-board-said')).toBeNull()
    fireEvent.click(press)
    // its signal (a markers plot) before its line, never a level guide: `saveInsight.columnOutputOf`
    expect(door).toHaveBeenCalledTimes(1)
    expect(door).toHaveBeenCalledWith('ind:u_0123456789ab.sig')
    const said = screen.getByTestId('your-indicator-board-said')
    expect(said.textContent).toBe(pinSentence(PIN_ADDED))
    expect(said.getAttribute('role')).toBe('status')
  })

  it('says each answer the board can give', () => {
    for (const how of [PIN_ALREADY, PIN_NEW, PIN_CONFIRM, PIN_REFUSED]) {
      render(onBoard(() => how, <YourIndicatorActions def={STORED} doors={doors()} />))
      fireEvent.click(screen.getByTestId('your-indicator-board'))
      expect(screen.getByTestId('your-indicator-board-said').textContent).toBe(pinSentence(how))
      cleanup()
    }
  })

  it('the press never also presses the row behind it', () => {
    const rowClick = vi.fn()
    render(onBoard(() => PIN_ADDED, <div onClick={rowClick}><YourIndicatorActions def={STORED} doors={doors()} /></div>))
    fireEvent.click(screen.getByTestId('your-indicator-board'))
    expect(rowClick).not.toHaveBeenCalled()
  })

  it('CONTROL: where no board supplies the door, the row does not offer it', () => {
    render(<YourIndicatorActions def={STORED} doors={doors()} />)
    expect(screen.queryByTestId('your-indicator-board')).toBeNull()
    cleanup()
    render(onBoard(null, <YourIndicatorActions def={STORED} doors={doors()} />))
    expect(screen.queryByTestId('your-indicator-board')).toBeNull()
    expect(screen.getByTestId('your-indicator-share')).toBeTruthy()      // the other doors are still there
  })

  it('CONTROL: a draft, and an indicator with no output a column can show, are not offered it', () => {
    const door = vi.fn(() => PIN_ADDED)
    render(onBoard(door, <YourIndicatorActions def={{ ...STORED, id: 'draft_1' }} doors={doors()} />))
    expect(screen.queryByTestId('your-indicator-board')).toBeNull()
    cleanup()
    render(onBoard(door, <YourIndicatorActions def={{ ...STORED, plots: [{ key: 'guide', style: 'hlines' }] }} doors={doors()} />))
    expect(screen.queryByTestId('your-indicator-board')).toBeNull()
    expect(door).not.toHaveBeenCalled()
  })

  it('the Indicators window hands the row a place for the sentence, and the stylesheet defines it', () => {
    expect(code(WINDOW_SRC)).toMatch(/saidClassName=\{styles\.resSaid\}/)
    // the stylesheet the window's `styles` reads (`ChartSettingsIndicators.module.css`), where the doors already wrap
    const css = fs.readFileSync(path.resolve(process.cwd(), 'src/components/chart/ChartSettingsIndicators.module.css'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
    expect(css).toMatch(/\.resSaid\s*\{[^}]*flex:\s*1 1 100%/)
    expect(css).toMatch(/\.resRowOwn \.resActions\s*\{[^}]*flex-wrap:\s*wrap/)
  })

  it('the receipt and the row call the door by one name', () => {
    expect(BOARD_LABEL).toBe(PIN_LABEL)
  })
})

// ─── "Show its table on my board" (2026-12-28) ────────────────────────────────────────────────────────────────
describe('"Show its table on my board" on a row of Your indicators', () => {
  const SCRIPT = { id: 'u_0123456789ab', label: 'Stats', compute: { kind: 'script', source: 'indicator({})' }, plots: [{ key: 'avg', style: 'line' }] }
  const BARE = { id: 'u_ba9876543210', label: 'Dashboard', compute: { kind: 'script', source: 'indicator({})' }, plots: [] }
  const onBoard = (door, ui) => (
    <WorkspaceContext.Provider value={{ showIndicatorOnBoard: door }}>{ui}</WorkspaceContext.Provider>
  )

  it('an indicator the server lists as table-drawing offers it, sends the table’s own key, and says the board’s sentence', () => {
    tablesIo.list = [{ def_id: SCRIPT.id, name: 'Stats' }]
    const door = vi.fn(() => PIN_NEW)
    render(onBoard(door, <YourIndicatorActions def={SCRIPT} doors={doors()} />))
    const press = screen.getByTestId('your-indicator-board-table')
    expect(press.textContent).toBe(PIN_TABLE_LABEL)
    fireEvent.click(press)
    expect(door).toHaveBeenCalledTimes(1)
    expect(door).toHaveBeenCalledWith(tableKeyOf(SCRIPT.id))
    expect(screen.getByTestId('your-indicator-board-said').textContent).toBe(pinSentence(PIN_NEW))
    // its value still has its own door beside it
    expect(screen.getByTestId('your-indicator-board').textContent).toBe(PIN_LABEL)
  })

  it('an indicator that plots nothing and only draws a table has the table door alone', () => {
    tablesIo.list = [{ def_id: BARE.id, name: 'Dashboard' }]
    render(onBoard(() => PIN_ADDED, <YourIndicatorActions def={BARE} doors={doors()} />))
    expect(screen.queryByTestId('your-indicator-board')).toBeNull()
    expect(screen.getByTestId('your-indicator-board-table')).toBeTruthy()
  })

  it('⛔ an indicator the server does not list has no table door', () => {
    tablesIo.list = [{ def_id: BARE.id, name: 'Dashboard' }]
    render(onBoard(() => PIN_ADDED, <YourIndicatorActions def={SCRIPT} doors={doors()} />))
    expect(screen.queryByTestId('your-indicator-board-table')).toBeNull()
  })

  it('⛔ the press is the row’s own: the row behind it is not pressed', () => {
    tablesIo.list = [{ def_id: SCRIPT.id, name: 'Stats' }]
    const rowClick = vi.fn()
    render(onBoard(() => PIN_ADDED, <div onClick={rowClick}><YourIndicatorActions def={SCRIPT} doors={doors()} /></div>))
    fireEvent.click(screen.getByTestId('your-indicator-board-table'))
    expect(rowClick).not.toHaveBeenCalled()
  })

  it('⛔ CONTROL: with no board the list is not even asked for, and there is no door', () => {
    tablesIo.list = [{ def_id: SCRIPT.id, name: 'Stats' }]
    render(<YourIndicatorActions def={SCRIPT} doors={doors()} />)
    expect(screen.queryByTestId('your-indicator-board-table')).toBeNull()
    expect(tablesIo.asked.at(-1)[0]).toBe(false)
    cleanup()
    render(onBoard(() => PIN_ADDED, <YourIndicatorActions def={SCRIPT} doors={doors()} />))
    // over a board it is asked for, fresh: the list is opened right after a save
    expect(tablesIo.asked.at(-1)).toEqual([true, { fresh: true }])
  })
})

// ─── The receipt's other two doors, on the row (2026-12-29) ─────────────────────────────────────────
describe('"Use as a screener column" and "Set an alert" on a row of Your indicators', () => {
  const STORED = {
    id: 'u_0123456789ab', label: 'My indicator', compute: { kind: 'ast', ast: { type: 'series', name: 'close' } },
    plots: [{ key: 'guide', style: 'hlines' }, { key: 'line', style: 'line' }, { key: 'sig', style: 'markers' }],
  }
  const order = () => [...screen.getByTestId('your-indicator-actions').querySelectorAll('button')].map((b) => b.getAttribute('data-testid'))

  it('the column door opens the Screener with THIS indicator\'s column added, under the receipt\'s own name', () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null)
    render(<YourIndicatorActions def={STORED} doors={doors()} />)
    const press = screen.getByTestId('your-indicator-column')
    expect(press.textContent).toBe(SCREENER_COLUMN_LABEL)
    expect(RECEIPT_COLUMN_LABEL).toBe(SCREENER_COLUMN_LABEL)
    fireEvent.click(press)
    // the output a column of it shows: its signal before its line, never a level guide (`saveInsight.columnOutputOf`)
    expect(open).toHaveBeenCalledWith(screenerColumnHref('ind:u_0123456789ab.sig'), '_self')
    expect(screenerColumnHref('ind:u_0123456789ab.sig')).toMatch(/^\/screener\?/)
  })

  it('the alert door asks the chart for its own form on this indicator; opened, the row says nothing', () => {
    const setAlert = vi.fn(() => true)
    render(<YourIndicatorActions def={STORED} doors={doors({ setAlert })} />)
    const press = screen.getByTestId('your-indicator-alert')
    expect(press.textContent).toBe(SET_ALERT_LABEL)
    fireEvent.click(press)
    expect(setAlert).toHaveBeenCalledWith('u_0123456789ab')
    expect(screen.queryByTestId('your-indicator-board-said')).toBeNull()
  })

  it('⭐ not on this chart: nothing opens and the row says what to do first', () => {
    const setAlert = vi.fn(() => false)
    render(<YourIndicatorActions def={STORED} doors={doors({ setAlert })} />)
    fireEvent.click(screen.getByTestId('your-indicator-alert'))
    const said = screen.getByTestId('your-indicator-board-said')
    expect(said.textContent).toBe(ALERT_NEEDS_CHART)
    expect(said.getAttribute('role')).toBe('status')
    expect(ALERT_NEEDS_CHART).toMatch(/^Add it to this chart first/)
  })

  it('neither press also presses the row behind it', () => {
    vi.spyOn(window, 'open').mockImplementation(() => null)
    const row = vi.fn()
    render(<div onClick={row}><YourIndicatorActions def={STORED} doors={doors({ setAlert: () => true })} /></div>)
    fireEvent.click(screen.getByTestId('your-indicator-column'))
    fireEvent.click(screen.getByTestId('your-indicator-alert'))
    expect(row).not.toHaveBeenCalled()
  })

  it('⛔ CONTROL: a draft has neither; one with no output a column can show has no column door; no host door, no alert door', () => {
    const { unmount } = render(<YourIndicatorActions def={{ ...STORED, id: 'draft' }} doors={doors({ setAlert: () => true })} />)
    expect(screen.queryByTestId('your-indicator-column')).toBeNull()
    expect(screen.queryByTestId('your-indicator-alert')).toBeNull()
    unmount()
    const none = render(<YourIndicatorActions def={{ ...STORED, plots: [{ key: 'guide', style: 'hlines' }] }} doors={doors({ setAlert: () => true })} />)
    expect(screen.queryByTestId('your-indicator-column')).toBeNull()
    expect(screen.getByTestId('your-indicator-alert')).toBeTruthy()
    none.unmount()
    render(<YourIndicatorActions def={STORED} doors={doors()} />)
    expect(screen.queryByTestId('your-indicator-alert')).toBeNull()
    expect(screen.getByTestId('your-indicator-column')).toBeTruthy()
  })

  const board = (ui) => render(<WorkspaceContext.Provider value={{ showIndicatorOnBoard: () => PIN_ADDED }}>{ui}</WorkspaceContext.Provider>)
  const shown = () => [...screen.getByTestId('your-indicator-actions').querySelectorAll('button')].filter((b) => !b.closest('[hidden]')).map((b) => b.getAttribute('data-testid'))
  const LINE = ['your-indicator-modify', 'your-indicator-edit', 'your-indicator-alert', 'your-indicator-run', 'your-indicator-share', 'your-indicator-more']
  const REST = ['your-indicator-copy', 'your-indicator-column', 'your-indicator-board', 'your-indicator-board-table', 'manage']

  it('⭐ one line: the doors used every day, and More opens the rest in place', () => {
    tablesIo.list = [{ def_id: 'u_0123456789ab' }]
    const row = vi.fn()
    board(<div onClick={row}><YourIndicatorActions def={STORED} doors={doors({ setAlert: () => true })}>
      <button type="button" data-testid="manage">Delete</button></YourIndicatorActions></div>)
    expect(shown()).toEqual(LINE)
    expect(order()).toEqual([...LINE, ...REST])
    const more = screen.getByRole('button', { name: 'More for My indicator' })
    expect(more.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(more)
    expect(shown()).toEqual([...LINE, ...REST])
    expect(screen.getByTestId('your-indicator-rest').style.flex).toBe('1 1 100%')       // a line of its own
    expect(more.getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: 'Less for My indicator' }))
    expect(shown()).toEqual(LINE)
    expect(row).not.toHaveBeenCalled()
  })

  it('CONTROL: a draft has too few doors to fold: no More, and nothing is hidden', () => {
    render(<YourIndicatorActions def={{ ...STORED, id: 'draft' }} doors={doors()} />)
    expect(screen.queryByTestId('your-indicator-more')).toBeNull()
    expect(shown()).toEqual(['your-indicator-modify', 'your-indicator-copy'])
  })
})

describe('which alert form a saved indicator opens', () => {
  const INST = [{ instanceId: 'i1', defId: 'u_0123456789ab' }, { instanceId: 'i2', defId: 'u_aaaaaaaaaaaa' }, { instanceId: 'i3', defId: 'u_0123456789ab' }]
  it('its newest instance on this chart; the receipt asks the same question', () => {
    expect(alertTargetOf('u_0123456789ab', INST, 'NVDA')).toEqual({ instanceId: 'i3' })
    expect(receiptAlertTarget({ insight: { defId: 'u_0123456789ab' } }, INST, 'NVDA')).toEqual({ instanceId: 'i3' })
  })
  it('⛔ null when it is not on this chart, the chart has no symbol, or there is no id', () => {
    expect(alertTargetOf('u_ffffffffffff', INST, 'NVDA')).toBeNull()
    expect(alertTargetOf('u_0123456789ab', INST, null)).toBeNull()
    expect(alertTargetOf('u_0123456789ab', null, 'NVDA')).toBeNull()
    expect(alertTargetOf(null, INST, 'NVDA')).toBeNull()
    expect(receiptAlertTarget({ insight: {} }, INST, 'NVDA')).toBeNull()
  })
  it('the chart\'s door opens the form on that target and answers false with none; the window closes only when it opened (source rails; comments stripped)', () => {
    const t = code(TOOLBAR_SRC)
    expect(t).toMatch(/openAlertsOnDefinition: \(defId\) => \{\s+const target = alertTargetOf\(defId, chartInstances, currentSym\)\s+if \(!target\) return false\s+setAlertInitial\(target\)\s+setAlertPopoverOpen\(true\)\s+return true\s+\}/)
    const deps = t.slice(t.indexOf('openAlertsOnDefinition'))
    expect(deps.slice(0, deps.indexOf('])') + 2)).toMatch(/chartInstances\]\)$/)
    // ⛔ AND THE CHART HANDS THAT DOOR ON. The settings window reaches the toolbar through the chart's own short list
    // of doors; a door the toolbar has and that list lacks answers `undefined` to every press. (Found in a real
    // browser: the first build had the toolbar's half and the pane's half, both tested, and this one missing.)
    expect(code(STOCKCHART_SRC)).toMatch(/openAlertsOnDefinition: \(defId\) => \{\s+try \{ return toolbarRef\.current\?\.openAlertsOnDefinition\?\.\(defId\) \?\? false \} catch \{ return false \}\s+\}/)
    const p = code(PANE_SRC)
    expect(p).toMatch(/setAlert: \(defId\) => \{\s+let opened = false\s+try \{ opened = !!paneToolbarApi\.current\?\.openAlertsOnDefinition\?\.\(defId\) \} catch \{ opened = false \}\s+if \(opened\) setSettingsOpen\(false\)\s+return opened\s+\}/)
  })
})

