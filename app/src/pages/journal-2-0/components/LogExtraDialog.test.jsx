// The two less common ways to log (LogExtraDialog.jsx): each saves, tells every open Journal page, says so, and closes.
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ sent: [], fail: false, told: 0 }))
vi.mock('../lib/sendJson', () => ({ sendJson: async (...a) => { h.sent.push(a); if (h.fail) throw new Error('no') } }))
vi.mock('../lib/invalidateJournal', () => ({ invalidateJournal: async () => { h.told += 1 } }))
vi.mock('./options/AddOptionStrategyModal', () => ({
  default: ({ onSave, setups, defaultFeePerContract }) => (
    <button type="button" onClick={() => onSave({ underlying: 'SPY', legs: [] }).catch(() => {})}>{`save option, ${setups.join('/')}, fee ${defaultFeePerContract}`}</button>
  ),
}))
vi.mock('./ImportCsvModal', () => ({ default: ({ onConfirmed }) => <><button type="button" onClick={() => onConfirmed(1, 0)}>one</button><button type="button" onClick={() => onConfirmed(12, 3)}>many</button></> }))
import LogExtraDialog from './LogExtraDialog'

const show = (props) => {
  const say = vi.fn(), onClose = vi.fn()
  render(<LogExtraDialog settings={{ setups: ['VCP'], defaultFeePerContract: 0.65 }} accountId="a1" accountName="Default" say={say} onClose={onClose} {...props} />)
  return { say, onClose }
}
beforeEach(() => { h.sent = []; h.fail = false; h.told = 0 })

describe('an option strategy', () => {
  it('goes to the chosen account with the member\'s setups and fee, then every page is told', async () => {
    const { say, onClose } = show({ kind: 'option' })
    fireEvent.click(screen.getByRole('button', { name: 'save option, VCP, fee 0.65' }))
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(h.sent).toEqual([['/api/j2/options', 'POST', { underlying: 'SPY', legs: [], accountId: 'a1' }]])
    expect(h.told).toBe(1)
    expect(say).toHaveBeenCalledWith('Logged SPY strategy')
  })
  it('a save that failed keeps the form open and claims nothing', async () => {
    h.fail = true
    const { say, onClose } = show({ kind: 'option' })
    fireEvent.click(screen.getByRole('button', { name: /save option/ }))
    await waitFor(() => expect(h.sent).toHaveLength(1))
    expect(onClose).not.toHaveBeenCalled()
    expect(say).not.toHaveBeenCalled()
    expect(h.told).toBe(0)
  })
})
describe('a broker\'s file', () => {
  it('says how many came in, and how many were left out only when some were', () => {
    const { say } = show({ kind: 'import' })
    fireEvent.click(screen.getByRole('button', { name: 'one' }))
    expect(say).toHaveBeenLastCalledWith('Imported 1 trade')
    fireEvent.click(screen.getByRole('button', { name: 'many' }))
    expect(say).toHaveBeenLastCalledWith('Imported 12 trades (3 skipped)')
    expect(h.told).toBe(2)
  })
})
