// (2026-12-28) The save receipt's "Show its table on my board": a saved JavaScript indicator whose program can draw a
// table goes to the board from the receipt, through the board's one door, under the table's own key.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import SaveReceipt, { BOARD_LABEL } from './SaveReceipt'
import { pinSentence, tableKeyOf, PIN_ADDED, PIN_NEW, PIN_TABLE_LABEL } from '../../../../pages/charts/widgets/indicatorsWidgetModel'

const io = vi.hoisted(() => ({ list: [], asked: [] }))
vi.mock('../../../../hooks/useIndicatorTables', () => ({
  useIndicatorTableCatalog: (enabled, how) => { io.asked.push([enabled, how]); return enabled ? io.list : [] },
}))
vi.mock('../EvidenceTab', () => ({ default: () => null }))
vi.mock('../SharePanel', () => ({ default: () => null }))

const ID = 'u_0123456789ab'
const receipt = (insight) => ({ status: 'complete', title: 'Saved', items: [{ ok: true, kind: 'saved', text: 'Saved "Stats"' }], insight })
const WITH_VALUE = { defId: ID, defHash: null, column: `ind:${ID}.avg` }
const TABLE_ONLY = { defId: ID, defHash: null, column: null }
const show = (r, door) => render(<MemoryRouter><SaveReceipt receipt={r} onDismiss={() => {}} onShowOnBoard={door} /></MemoryRouter>)

afterEach(() => { cleanup(); io.list = []; io.asked.length = 0 })

describe('the receipt’s table door', () => {
  it('a saved indicator the server lists as table-drawing offers it, sends the table’s own key and says the board’s sentence', () => {
    io.list = [{ def_id: ID, name: 'Stats' }]
    const door = vi.fn(() => PIN_NEW)
    show(receipt(WITH_VALUE), door)
    const press = screen.getByTestId('save-receipt-board-table')
    expect(press.textContent).toBe(PIN_TABLE_LABEL)
    fireEvent.click(press)
    expect(door).toHaveBeenCalledTimes(1)
    expect(door).toHaveBeenCalledWith(tableKeyOf(ID))
    expect(screen.getByTestId('save-receipt-board-said').textContent).toBe(pinSentence(PIN_NEW))
    expect(screen.getByTestId('save-receipt').getAttribute('data-held')).toBe('true')
    // the value's own door is still beside it
    expect(screen.getByTestId('save-receipt-board').textContent).toBe(BOARD_LABEL)
  })

  it('an indicator that plots nothing and only draws a table has the table door, and its sentence is still said', () => {
    io.list = [{ def_id: ID, name: 'Dashboard' }]
    show(receipt(TABLE_ONLY), () => PIN_ADDED)
    expect(screen.queryByTestId('save-receipt-board')).toBeNull()
    fireEvent.click(screen.getByTestId('save-receipt-board-table'))
    expect(screen.getByTestId('save-receipt-board-said').textContent).toBe(pinSentence(PIN_ADDED))
  })

  it('⛔ a saved indicator the server does not list has no table door', () => {
    io.list = [{ def_id: 'u_ba9876543210', name: 'Another' }]
    show(receipt(WITH_VALUE), () => PIN_ADDED)
    expect(screen.queryByTestId('save-receipt-board-table')).toBeNull()
    expect(screen.getByTestId('save-receipt-board')).toBeTruthy()
  })

  it('⛔ CONTROL: with no board door the list is not asked for and there is no table door', () => {
    io.list = [{ def_id: ID, name: 'Stats' }]
    show(receipt(WITH_VALUE), undefined)
    expect(screen.queryByTestId('save-receipt-board-table')).toBeNull()
    expect(io.asked.at(-1)[0]).toBe(false)
    cleanup()
    show(receipt(WITH_VALUE), () => PIN_ADDED)
    // on a board it is asked for, fresh: the receipt shows right after the save
    expect(io.asked.at(-1)).toEqual([true, { fresh: true }])
  })

  it('⛔ with no receipt nothing is asked', () => {
    show(null, () => PIN_ADDED)
    expect(io.asked.at(-1)[0]).toBe(false)
  })
})
