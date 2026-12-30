// The member's own trading lock in the two log forms: known before anything is typed, so it stands at the top of the form, and the save
// waits for the Override (DisciplineLockBanner.jsx, hooks/useEntryGuards.js).
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ state: null }))
vi.mock('../hooks/useJ2DisciplineState', () => ({ default: () => ({ state: h.state }) }))
vi.mock('../hooks/usePreTradeVerdict', () => ({ default: () => ({ run: () => {}, verdict: null, isLoading: false, error: null, reset: () => {} }) }))
vi.mock('./SecuritySymbolInput', () => ({ default: ({ value, onChange, placeholder }) => <input aria-label="Symbol" value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} /> }))
import AddPositionModal from './AddPositionModal'
import AddTradeModal from './AddTradeModal'

const settings = { accountSize: 100_000, defaultStop: { mode: 'custom' }, setups: ['VCP'], breakevenRange: { enabled: false, unit: '$', value: 0 } }
const LOCK = { locked: true, reasons: [{ type: 'daily_loss', message: 'Daily loss cap hit.' }], computedAt: 't' }
const FORMS = [['Log open position', AddPositionModal, 'Save position'], ['Log closed trade', AddTradeModal, 'Save trade']]
beforeEach(() => { h.state = LOCK; globalThis.fetch = vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({}) })) })

describe.each(FORMS)('%s', (title, Form, save) => {
  const show = () => { const onSave = vi.fn().mockResolvedValue({}); render(<Form settings={settings} onSave={onSave} onClose={() => {}} />); return onSave }
  it('names the lock above the first field, with its reason and the way past it', () => {
    show()
    const lock = screen.getByRole('alert')
    expect(lock).toHaveTextContent('Trade entry lockedDaily loss cap hit.')
    expect(lock.compareDocumentPosition(screen.getByLabelText('Symbol')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Override' })).toBeInTheDocument()
  })
  it('does not save until the Override is pressed, and then says that it is on', async () => {
    const onSave = show()
    fireEvent.change(screen.getByLabelText('Symbol'), { target: { value: 'NVDA' } })
    fireEvent.click(screen.getByRole('button', { name: save }))
    await waitFor(() => expect(screen.getAllByRole('alert').length).toBeGreaterThan(0))
    expect(onSave).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Override' }))
    expect(screen.getByText('Override is on. Save will log it anyway.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Override' })).toBeNull()
  })
  it('CONTROL: says nothing when nothing is locked', () => {
    h.state = { locked: false, reasons: [] }
    show()
    expect(screen.queryByText('Trade entry locked')).toBeNull()
  })
})
