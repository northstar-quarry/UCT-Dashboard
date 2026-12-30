// Lane FIN-A11Y (review R4, I-6). A plan level could only be made or moved by drawing on
// the chart canvas with a pointer, and everything downstream (R:R, size, alerts, the
// Setups board) needs a level. The panel now has a keyboard and screen-reader door:
//   * "Add a level at price": a number field, a role, a button;
//   * each level's price is a number field with step keys;
//   * a level's role is ONE Tab stop, picked with the arrow keys in its list.
// The door lives in the panel. It writes the same drawing shape the canvas writes
// (a horizontal line whose anchor is the level), through the same updateAttributes.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { SWRConfig } from 'swr'
import { useState } from 'react'
import ChartPlanPanel from './ChartPlanPanel'
import { canCarryPlanRole, drawingLevelPrice } from '../../lib/chartPlan'
import { _resetBoundAlertSync } from '../../../../components/chart/useBoundDrawingAlerts'
import { chosen, choiceButton, choices, choose, menuButton, rowNames } from '../../lib/testing/card.testkit'

vi.mock('lightweight-charts', () => ({
  createChart: () => ({
    addSeries: () => ({ setData: () => {}, update: () => {}, createPriceLine: () => {} }),
    timeScale: () => ({ setVisibleRange: () => {} }),
    remove: () => {},
  }),
  createSeriesMarkers: () => ({ setMarkers: () => {} }),
  CandlestickSeries: {},
  LineStyle: { Dashed: 2 },
  ColorType: { Solid: 'solid' },
}))

const line = (id, price, extra = {}) => ({ id, type: 'horizontal', points: [{ time: 1758000000, price }], ...extra })
const ANNS = [
  line('e', 101.5, { role: 'entry' }),
  line('s', 97.25),
  line('t', 112),
  { id: 'tx', type: 'text', points: [{ time: 1, price: 99 }], text: 'note' },
]
const attrsWith = (annotations) => ({
  widgetId: 'chart', embedId: 'emb-1', params: { symbol: 'NVDA', tf: 'D', to: '2026-03-13' },
  annotations, ta: null, capturedAt: '2026-03-13T20:00:00Z',
})

const realFetch = global.fetch
beforeEach(() => {
  _resetBoundAlertSync()
  global.fetch = vi.fn(async (url) => {
    const ok = (data) => ({ ok: true, status: 200, json: async () => data })
    if (url === '/api/j2/chart-plan/size') {
      return ok({ plan: { entry: null, stop: null, target: null, side: null }, account: {}, compass: { ok: false } })
    }
    if (url === '/api/watchlist-alerts') return ok([])
    return { ok: true, status: 200, json: async () => ({}) }
  })
})
afterEach(() => { global.fetch = realFetch })

/** The panel over attrs that really change, as the editor's updateAttributes makes them. */
function Host({ initial, spy }) {
  const [attrs, setAttrs] = useState(initial)
  const updateAttributes = (patch) => { spy?.(patch); setAttrs((a) => ({ ...a, ...patch })) }
  return (
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <ChartPlanPanel noteId="note-1" open attrs={attrs} updateAttributes={updateAttributes} />
    </SWRConfig>
  )
}
const renderHost = (annotations = ANNS) => {
  const spy = vi.fn()
  render(<Host initial={attrsWith(annotations)} spy={spy} />)
  return { spy, last: () => spy.mock.calls[spy.mock.calls.length - 1][0].annotations }
}

const role = (price) => 'Role of the line at ' + price
const NEW_ROLE = 'Role of the new level'

describe('I-6 -- a level\'s role is one Tab stop, picked with the arrow keys', () => {
  it('each level has one button that says its role; the list is not in the page until it is asked for', () => {
    renderHost()
    expect(chosen(role('101.50'))).toBe('Entry')
    expect(chosen(role('97.25'))).toBe('No role yet')
    expect(screen.queryByRole('option')).toBeNull()
    expect(screen.getByRole('button', { name: 'Role of the line at 97.25: No role yet' }).tabIndex).toBe(0)
  })

  it('Enter opens it on the role in use, the arrows move, Enter picks and focus is back on the button', async () => {
    const user = userEvent.setup()
    const { last } = renderHost()
    choiceButton(role('97.25')).focus()
    await user.keyboard('{Enter}')
    expect(screen.getAllByRole('option').map((o) => o.getAttribute('aria-selected'))).toEqual(['true', 'false', 'false', 'false'])
    await user.keyboard('{ArrowDown}{ArrowDown}{Enter}')   // Entry, Stop
    expect(last().find((d) => d.id === 's').role).toBe('stop')
    expect(chosen(role('97.25'))).toBe('Stop')
    expect(choiceButton(role('97.25'))).toHaveFocus()
    expect(screen.queryByRole('option')).toBeNull()
  })

  it('the arrows stop at the ends, and Escape closes it without writing', async () => {
    const user = userEvent.setup()
    const { spy, last } = renderHost()
    choiceButton(role('112.00')).focus()
    await user.keyboard('{ArrowDown}{ArrowUp}{Escape}')
    expect(screen.queryByRole('option')).toBeNull()
    expect(choiceButton(role('112.00'))).toHaveFocus()
    expect(spy).not.toHaveBeenCalled()
    await user.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}{Enter}')
    expect(last().find((d) => d.id === 't').role).toBe('target')
  })

  it('the role in use is ticked in the list, not only coloured', () => {
    renderHost()
    fireEvent.click(choiceButton(role('101.50')))
    expect(screen.getByRole('option', { name: /^Entry/ })).toHaveTextContent('✓')
    expect(screen.getByRole('option', { name: 'Stop' })).not.toHaveTextContent('✓')
  })
})

describe('I-6 -- every level has a typed price with step keys', () => {
  it('each level has a number field named for the line', () => {
    renderHost()
    expect(screen.getByRole('spinbutton', { name: 'Price of the Entry line, 101.50' })).toHaveValue(101.5)
    expect(screen.getByRole('spinbutton', { name: 'Price of the line at 97.25' })).toHaveValue(97.25)
  })

  it('typing a price and pressing Enter moves the line: the anchor changes, no price copy is written', async () => {
    const user = userEvent.setup()
    const { last } = renderHost()
    const field = screen.getByRole('spinbutton', { name: 'Price of the line at 97.25' })
    await user.clear(field)
    await user.type(field, '96.4{Enter}')
    const s = last().find((d) => d.id === 's')
    expect(s.points[0].price).toBe(96.4)
    expect('price' in s).toBe(false)
    expect(s.type).toBe('horizontal')
    // the other drawings are untouched
    expect(last().find((d) => d.id === 'tx')).toEqual(ANNS[3])
    expect(last().find((d) => d.id === 'e')).toEqual(ANNS[0])
  })

  it('ArrowUp and ArrowDown step by one cent and write at once; PageUp steps by ten', async () => {
    const user = userEvent.setup()
    const { last } = renderHost()
    screen.getByRole('spinbutton', { name: 'Price of the Entry line, 101.50' }).focus()
    await user.keyboard('{ArrowUp}')
    expect(last().find((d) => d.id === 'e').points[0].price).toBe(101.51)
    await user.keyboard('{ArrowDown}{ArrowDown}')
    expect(last().find((d) => d.id === 'e').points[0].price).toBe(101.49)
    await user.keyboard('{PageUp}')
    expect(last().find((d) => d.id === 'e').points[0].price).toBe(101.59)
    expect(last().find((d) => d.id === 'e').role).toBe('entry')
  })

  it('focus stays on the same line while it is stepped, even when the order of the rows changes', async () => {
    const user = userEvent.setup()
    renderHost([line('a', 100), line('b', 100.01)])
    screen.getByRole('spinbutton', { name: 'Price of the line at 100.00' }).focus()
    await user.keyboard('{ArrowUp}{ArrowUp}')   // 100.02: now above b
    const rows = [...screen.getByRole('list', { name: 'Drawn levels' }).querySelectorAll('li')]
    expect(rows.map((r) => r.getAttribute('data-level-id'))).toEqual(['a', 'b'])
    expect(document.activeElement).toBe(rows[0].querySelector('input'))
  })

  it('a price of zero or nothing is refused, said aloud, and writes nothing', async () => {
    const user = userEvent.setup()
    const { spy } = renderHost()
    const field = screen.getByRole('spinbutton', { name: 'Price of the line at 97.25' })
    await user.clear(field)
    await user.type(field, '0{Enter}')
    expect(spy).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent(/price above zero/i)
    expect(field).toHaveValue(97.25)
  })

  it('Escape puts back the price the line is at', async () => {
    const user = userEvent.setup()
    const { spy } = renderHost()
    const field = screen.getByRole('spinbutton', { name: 'Price of the line at 97.25' })
    await user.clear(field)
    await user.type(field, '50{Escape}')
    expect(field).toHaveValue(97.25)
    expect(spy).not.toHaveBeenCalled()
  })
})

describe('I-6 -- a level can be made without a pointer', () => {
  it('with nothing drawn, the panel offers "Add a level at price"', () => {
    renderHost([])
    expect(screen.getByRole('spinbutton', { name: 'Add a level at price' })).toBeInTheDocument()
    expect(choices(NEW_ROLE)).toEqual(['No role yet', 'Entry', 'Stop', 'Target'])
    expect(screen.getByRole('button', { name: 'Add level' })).toBeInTheDocument()
  })

  it('adding 105 as Entry writes a real horizontal line with that role, and says so', async () => {
    const user = userEvent.setup()
    const { last } = renderHost([])
    await user.type(screen.getByRole('spinbutton', { name: 'Add a level at price' }), '105')
    choose(NEW_ROLE, 'Entry')
    await user.click(screen.getByRole('button', { name: 'Add level' }))
    const made = last()
    expect(made).toHaveLength(1)
    expect(made[0].type).toBe('horizontal')
    expect(made[0].role).toBe('entry')
    expect(made[0].id).toBeTruthy()
    expect(drawingLevelPrice(made[0])).toBe(105)
    expect(canCarryPlanRole(made[0])).toBe(true)
    expect('price' in made[0]).toBe(false)
    expect(await screen.findByRole('status')).toHaveTextContent(/Added a level at 105\.00.*Entry/)
  })

  it('focus lands on the new level\'s price field, and the add field is cleared', async () => {
    const user = userEvent.setup()
    renderHost(ANNS)
    const add = screen.getByRole('spinbutton', { name: 'Add a level at price' })
    await user.type(add, '108.5{Enter}')
    await waitFor(() => expect(document.activeElement).toBe(
      screen.getByRole('spinbutton', { name: 'Price of the line at 108.50' }),
    ))
    expect(screen.getByRole('spinbutton', { name: 'Add a level at price' })).toHaveValue(null)
  })

  it('adding a second Entry moves the role off the first (a plan has one entry)', async () => {
    const user = userEvent.setup()
    const { last } = renderHost(ANNS)
    await user.type(screen.getByRole('spinbutton', { name: 'Add a level at price' }), '103')
    choose(NEW_ROLE, 'Entry')
    await user.click(screen.getByRole('button', { name: 'Add level' }))
    const entries = last().filter((d) => d.role === 'entry')
    expect(entries).toHaveLength(1)
    expect(drawingLevelPrice(entries[0])).toBe(103)
    expect(last().map((d) => d.id).slice(0, 4)).toEqual(['e', 's', 't', 'tx'])
  })

  it('two levels added one after the other get different ids', async () => {
    const user = userEvent.setup()
    const { last } = renderHost([])
    const add = () => screen.getByRole('spinbutton', { name: 'Add a level at price' })
    await user.type(add(), '10{Enter}')
    await user.type(add(), '11{Enter}')
    const ids = last().map((d) => d.id)
    expect(new Set(ids).size).toBe(2)
  })

  it('an empty or zero price is refused, said aloud, and writes nothing', async () => {
    const user = userEvent.setup()
    const { spy } = renderHost([])
    await user.click(screen.getByRole('button', { name: 'Add level' }))
    expect(spy).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent(/price above zero/i)
    expect(screen.getByRole('spinbutton', { name: 'Add a level at price' })).toHaveFocus()
  })
})

describe('I-6 -- the door lives in the panel', () => {
  it('ChartPlanPanel and its controls import nothing from StockChart or the drawing overlay', async () => {
    const { readFileSync } = await import('node:fs')
    const { join } = await import('node:path')
    const dir = join(process.cwd(), 'src/pages/journal-2-0/components/notebook')
    for (const f of ['ChartPlanPanel.jsx', 'ChartPlanLevelControls.jsx']) {
      const src = readFileSync(join(dir, f), 'utf8')
      expect(src, f).not.toMatch(/from\s+['"][^'"]*(StockChart|ChartDrawingOverlay)['"]/)
    }
  })
})

// Finish program, lane KEYS3 (Q20): typing a plan's three levels was 25 keys against a budget
// of 22. Focus follows a new level's row (lane FIN-A11Y's rule, pinned above and kept), so the
// way back to the add form is through that row. Two things in the way are removed:
//   - the role stands before the price, so Enter in the price adds the level with the role
//     chosen (no Tab on to the Add level button);
//   - a row's alert is ONE Tab stop: which side to watch is asked in its own menu, and only
//     where the plan cannot say.
describe('lane KEYS3 (Q20): the role stands before the price, and Enter adds; the alert is one stop', () => {
  it('Enter in the price adds the level, with the role chosen before it', async () => {
    const user = userEvent.setup()
    const { last } = renderHost([])
    const price = screen.getByRole('spinbutton', { name: 'Add a level at price' })
    expect(choiceButton(NEW_ROLE).compareDocumentPosition(price) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    choiceButton(NEW_ROLE).focus()
    await user.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}{Enter}')
    await user.tab()
    expect(price).toHaveFocus()
    await user.keyboard('105{Enter}')
    const made = last()
    expect(made).toHaveLength(1)
    expect(made[0].role).toBe('stop')
    expect(drawingLevelPrice(made[0])).toBe(105)
    expect(chosen(NEW_ROLE)).toBe('No role yet')
  })

  it('CONTROL: choosing a role adds nothing, and Enter with no price says so', async () => {
    const user = userEvent.setup()
    const { spy } = renderHost([])
    choose(NEW_ROLE, 'Stop')
    expect(spy).not.toHaveBeenCalled()
    screen.getByRole('spinbutton', { name: 'Add a level at price' }).focus()
    await user.keyboard('{Enter}')
    expect(spy).not.toHaveBeenCalled()
    expect(await screen.findByRole('alert')).toHaveTextContent('Enter a price above zero.')
  })

  it('the button says that Enter adds the level', () => {
    renderHost([])
    expect(screen.getByRole('button', { name: 'Add level' }).title).toBe('Enter adds it')
  })

  it('a row whose side is not known asks for it in the alert\'s own menu, and closes it with the focus back', async () => {
    const user = userEvent.setup()
    renderHost()      // no side yet
    const alert = { name: 'Set an alert at 97.25' }
    expect(rowNames(alert)).toEqual(['When it crosses above 97.25', 'When it crosses below 97.25'])
    menuButton(alert).focus()
    fireEvent.click(menuButton(alert))
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('menu')).toBeNull()
    expect(menuButton(alert)).toHaveFocus()
  })

  it('a level row is three Tab stops (price, role, alert), not four', () => {
    renderHost()
    const row = document.querySelector('[data-level-id="s"]')
    const stops = [...row.querySelectorAll('input, select, button')].filter((el) => el.tabIndex === 0)
    expect(stops).toHaveLength(3)
  })
})
