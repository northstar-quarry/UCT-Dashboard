// "Show on my board" reaches the receipt the chart toolbar shows (2026-12-28): `BoardSaveReceipt` reads the board's
// door from the workspace a chart lives in; off a board there is no door and no step. And the toolbar mounts THIS
// receipt (read from its source with comments stripped), so the step is not built and unreachable.
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import BoardSaveReceipt from './BoardSaveReceipt'
import { BOARD_LABEL, SCREENER_COLUMN_LABEL } from './SaveReceipt'
import { WorkspaceContext } from '../../../../pages/charts/WorkspaceContext'
import { pinSentence, PIN_NEW } from '../../../../pages/charts/widgets/indicatorsWidgetModel'
// (2026-12-28) the receipt's table door has its own file (`SaveReceipt.table.test.jsx`): no table-drawing indicator here
vi.mock('../../../../hooks/useIndicatorTables', () => ({ useIndicatorTableCatalog: () => [] }))

const KEY = 'ind:u_0123456789ab.sig'
const receipt = {
  status: 'complete', title: 'Saved', items: [{ kind: 'definition', ok: true, text: 'Saved.' }],
  insight: { defId: 'u_0123456789ab', defHash: null, column: KEY },
}
const show = (board) => render(
  <MemoryRouter>
    {board === undefined
      ? <BoardSaveReceipt receipt={receipt} onDismiss={() => {}} />
      : <WorkspaceContext.Provider value={board}><BoardSaveReceipt receipt={receipt} onDismiss={() => {}} /></WorkspaceContext.Provider>}
  </MemoryRouter>,
)

describe('the save receipt on a board', () => {
  it('⭐ the step is the board’s own door: pressed, the board gets the saved output and its answer is said', () => {
    const door = vi.fn(() => PIN_NEW)
    show({ showIndicatorOnBoard: door })
    fireEvent.click(screen.getByRole('button', { name: BOARD_LABEL }))
    expect(door.mock.calls).toEqual([[KEY]])
    expect(screen.getByTestId('save-receipt-board-said').textContent).toBe(pinSentence(PIN_NEW))
  })

  it('CONTROL: no workspace, or one without the door (the phone shell hands null), offers no such step', () => {
    for (const board of [undefined, {}, { showIndicatorOnBoard: null }]) {
      const { unmount } = show(board)
      expect(screen.getByRole('link', { name: SCREENER_COLUMN_LABEL })).toBeTruthy()        // the receipt is there
      expect(screen.queryByRole('button', { name: BOARD_LABEL })).toBeNull()
      unmount()
    }
  })

  it('the chart toolbar mounts this receipt, and no other', () => {
    const file = path.join(process.cwd(), 'src', 'components', 'chart', 'ChartToolbar.jsx')
    const code = fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    const lazyBoard = 'lazy(() => import(' + "'./builder/studio/BoardSaveReceipt'" + '))'
    expect(code.includes(lazyBoard), 'the toolbar no longer loads BoardSaveReceipt').toBe(true)
    expect(code.includes('<Board' + 'SaveReceipt '), 'the toolbar no longer renders BoardSaveReceipt').toBe(true)
    expect(code.includes('<Save' + 'Receipt '), 'the toolbar renders the bare receipt: no board step').toBe(false)
    // CONTROL: the stripper keeps real code (the toolbar's own name is still found)
    expect(code.includes('ChartToolbar')).toBe(true)
  })
})
