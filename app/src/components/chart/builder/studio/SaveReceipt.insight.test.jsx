// The save receipt's next steps (2026-12-09): "How has it done?" (the retro study for THAT saved definition) and
// "Use as a screener column" (a link to the Screener with its column added).
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, act } from '@testing-library/react'
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom'
import SaveReceipt, { EVIDENCE_LABEL, SCREENER_COLUMN_LABEL, RECEIPT_COMPLETE_MS, BOARD_LABEL } from './SaveReceipt'
import { pinSentence, PIN_ADDED, PIN_REFUSED, PIN_BAD } from '../../../../pages/charts/widgets/indicatorsWidgetModel'
// (2026-12-28) the receipt's table door has its own file (`SaveReceipt.table.test.jsx`): no table-drawing indicator here
vi.mock('../../../../hooks/useIndicatorTables', () => ({ useIndicatorTableCatalog: () => [] }))

vi.mock('../EvidenceTab', () => ({
  default: ({ defId, defHash, tf }) => <div data-testid="evidence-stub" data-def={defId} data-hash={defHash} data-tf={tf} />,
}))

const ID = 'u_0123456789ab'
const base = { status: 'complete', title: 'Indicator saved and added', items: [{ kind: 'definition', ok: true, text: 'Saved.' }] }
const withInsight = (insight) => ({ ...base, insight })

afterEach(() => { vi.useRealTimers() })

function Where() {
  const loc = useLocation()
  return <div data-testid="where">{`${loc.pathname}${loc.search}`}</div>
}

describe('SaveReceipt — what to do next with the saved indicator', () => {
  it('⭐ "How has it done?" loads the evidence for the saved definition, only when pressed', async () => {
    render(<SaveReceipt receipt={withInsight({ defId: ID, defHash: 'h1', column: null })} onDismiss={() => {}} />)
    const btn = screen.getByRole('button', { name: EVIDENCE_LABEL })
    expect(btn.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByTestId('evidence-stub')).toBeNull()
    fireEvent.click(btn)
    const stub = await screen.findByTestId('evidence-stub')
    expect(stub.getAttribute('data-def')).toBe(ID)
    expect(stub.getAttribute('data-hash')).toBe('h1')
    expect(btn.getAttribute('aria-expanded')).toBe('true')
  })

  it('⭐ a receipt in use does not fade; CONTROL: an untouched complete one does', () => {
    vi.useFakeTimers()
    const kept = vi.fn()
    const { unmount } = render(<SaveReceipt receipt={withInsight({ defId: ID, defHash: 'h1', column: null })} onDismiss={kept} />)
    fireEvent.click(screen.getByRole('button', { name: EVIDENCE_LABEL }))
    act(() => { vi.advanceTimersByTime(RECEIPT_COMPLETE_MS + 100) })
    expect(kept).not.toHaveBeenCalled()
    unmount()

    const faded = vi.fn()
    render(<SaveReceipt receipt={withInsight({ defId: ID, defHash: 'h1', column: null })} onDismiss={faded} />)
    act(() => { vi.advanceTimersByTime(RECEIPT_COMPLETE_MS + 100) })
    expect(faded).toHaveBeenCalledTimes(1)
  })

  it('⭐ "Use as a screener column" goes to the Screener with the column asked for', () => {
    const onDismiss = vi.fn()
    const key = `ind:${ID}.sig`
    render(
      <MemoryRouter initialEntries={['/charts']}>
        <Routes><Route path="*" element={<Where />} /></Routes>
        <SaveReceipt receipt={withInsight({ defId: ID, defHash: null, column: key })} onDismiss={onDismiss} />
      </MemoryRouter>,
    )
    // a script: no evidence to offer
    expect(screen.queryByRole('button', { name: EVIDENCE_LABEL })).toBeNull()
    const link = screen.getByRole('link', { name: SCREENER_COLUMN_LABEL })
    expect(link.getAttribute('href')).toBe(`/screener?indicatorColumn=${encodeURIComponent(key)}`)
    fireEvent.click(link)
    expect(screen.getByTestId('where').textContent).toBe(`/screener?indicatorColumn=${encodeURIComponent(key)}`)
    expect(onDismiss).toHaveBeenCalled()
  })

  it('CONTROL: a receipt without an insight (or with a malformed column) offers neither', () => {
    const { unmount } = render(<SaveReceipt receipt={base} onDismiss={() => {}} />)
    expect(screen.queryByTestId('save-receipt-next')).toBeNull()
    unmount()
    render(<SaveReceipt receipt={withInsight({ defId: ID, defHash: null, column: 'ind:nope' })} onDismiss={() => {}} />)
    // (2026-12-21) a stored indicator can always be shared, so the row is there; the two steps this test is about are not
    expect(screen.queryByTestId('save-receipt-evidence')).toBeNull()
    expect(screen.queryByTestId('save-receipt-column')).toBeNull()
  })
})

describe('SaveReceipt — "Show on my board" (2026-12-28)', () => {
  const key = `ind:${ID}.sig`
  const onBoard = (door, onDismiss = () => {}) => render(
    <MemoryRouter><SaveReceipt receipt={withInsight({ defId: ID, defHash: null, column: key })} onDismiss={onDismiss} onShowOnBoard={door} /></MemoryRouter>,
  )

  it('⭐ hands the board the saved output, says what the board answered, and stays', () => {
    vi.useFakeTimers()
    const door = vi.fn(() => PIN_ADDED)
    const onDismiss = vi.fn()
    onBoard(door, onDismiss)
    expect(screen.queryByTestId('save-receipt-board-said')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: BOARD_LABEL }))
    expect(door.mock.calls).toEqual([[key]])
    const said = screen.getByTestId('save-receipt-board-said')
    expect(said.textContent).toBe(pinSentence(PIN_ADDED))
    expect(said.getAttribute('role')).toBe('status')
    // the member is reading the answer: the receipt does not fade under it, and the press did not close it
    act(() => { vi.advanceTimersByTime(RECEIPT_COMPLETE_MS + 100) })
    expect(onDismiss).not.toHaveBeenCalled()
  })

  it('a refusal is said in the receipt too; an outcome with nothing to say shows no empty line', () => {
    const { unmount } = onBoard(() => PIN_REFUSED)
    fireEvent.click(screen.getByRole('button', { name: BOARD_LABEL }))
    expect(screen.getByTestId('save-receipt-board-said').textContent).toBe(pinSentence(PIN_REFUSED))
    unmount()
    onBoard(() => PIN_BAD)
    fireEvent.click(screen.getByRole('button', { name: BOARD_LABEL }))
    expect(screen.queryByTestId('save-receipt-board-said')).toBeNull()
  })

  it('CONTROL: off a board (no door), or with no output a column can show, the step is not offered', () => {
    const { unmount } = onBoard(null)
    expect(screen.queryByRole('button', { name: BOARD_LABEL })).toBeNull()
    expect(screen.getByRole('link', { name: SCREENER_COLUMN_LABEL })).toBeTruthy()      // the receipt itself is there
    unmount()
    render(<SaveReceipt receipt={withInsight({ defId: ID, defHash: 'h1', column: null })} onDismiss={() => {}} onShowOnBoard={() => PIN_ADDED} />)
    expect(screen.queryByRole('button', { name: BOARD_LABEL })).toBeNull()
    expect(screen.getByRole('button', { name: EVIDENCE_LABEL })).toBeTruthy()
  })

  it('a new receipt starts clean: the last one’s answer is not shown under it', () => {
    const { rerender } = onBoard(() => PIN_ADDED)
    fireEvent.click(screen.getByRole('button', { name: BOARD_LABEL }))
    expect(screen.getByTestId('save-receipt-board-said')).toBeTruthy()
    rerender(<MemoryRouter><SaveReceipt receipt={withInsight({ defId: ID, defHash: null, column: `ind:${ID}.other` })} onDismiss={() => {}} onShowOnBoard={() => PIN_ADDED} /></MemoryRouter>)
    expect(screen.queryByTestId('save-receipt-board-said')).toBeNull()
  })
})
