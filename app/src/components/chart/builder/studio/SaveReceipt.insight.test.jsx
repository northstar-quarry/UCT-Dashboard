// The save receipt's next steps (2026-12-09): "How has it done?" (the retro study for THAT saved definition) and
// "Use as a screener column" (a link to the Screener with its column added).
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, act } from '@testing-library/react'
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom'
import SaveReceipt, { EVIDENCE_LABEL, SCREENER_COLUMN_LABEL, RECEIPT_COMPLETE_MS } from './SaveReceipt'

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
