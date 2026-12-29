import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import DeleteAllModal from './DeleteAllModal'

describe('DeleteAllModal', () => {
  it('mounts with trade count in warning', () => {
    render(<DeleteAllModal tradeCount={42} onConfirm={vi.fn()} onClose={vi.fn()} />)
    expect(screen.getByText(/Delete all trades\?/)).toBeInTheDocument()
    expect(screen.getByText(/42/)).toBeInTheDocument()
  })

  it('primary button is disabled initially', () => {
    render(<DeleteAllModal tradeCount={5} onConfirm={vi.fn()} onClose={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'Delete all trades' })).toBeDisabled()
  })

  it('primary button stays disabled for partial match', async () => {
    const user = userEvent.setup()
    render(<DeleteAllModal tradeCount={5} onConfirm={vi.fn()} onClose={vi.fn()} />)
    await user.type(screen.getByRole('textbox'), 'DELET')
    expect(screen.getByRole('button', { name: 'Delete all trades' })).toBeDisabled()
  })

  it('primary button stays disabled for lowercase', async () => {
    const user = userEvent.setup()
    render(<DeleteAllModal tradeCount={5} onConfirm={vi.fn()} onClose={vi.fn()} />)
    await user.type(screen.getByRole('textbox'), 'delete')
    expect(screen.getByRole('button', { name: 'Delete all trades' })).toBeDisabled()
  })

  it('primary button enables when user types DELETE exactly', async () => {
    const user = userEvent.setup()
    render(<DeleteAllModal tradeCount={5} onConfirm={vi.fn()} onClose={vi.fn()} />)
    await user.type(screen.getByRole('textbox'), 'DELETE')
    expect(screen.getByRole('button', { name: 'Delete all trades' })).not.toBeDisabled()
  })

  it('clicking Delete fires onConfirm', async () => {
    const user = userEvent.setup()
    const onConfirm = vi.fn().mockResolvedValue()
    render(<DeleteAllModal tradeCount={5} onConfirm={onConfirm} onClose={vi.fn()} />)

    await user.type(screen.getByRole('textbox'), 'DELETE')
    await user.click(screen.getByRole('button', { name: 'Delete all trades' }))
    expect(onConfirm).toHaveBeenCalledTimes(1)
  })

  it('Cancel does NOT confirm', async () => {
    const user = userEvent.setup()
    const onConfirm = vi.fn()
    const onClose = vi.fn()
    render(<DeleteAllModal tradeCount={5} onConfirm={onConfirm} onClose={onClose} />)
    await user.click(screen.getByRole('button', { name: /Cancel/ }))
    expect(onConfirm).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalled()
  })

  it('says how many trades, in every account, and never a number it does not know', () => {
    const { rerender } = render(<DeleteAllModal tradeCount={1236} onConfirm={vi.fn()} onClose={vi.fn()} />)
    expect(screen.getByText(/all 1,236 closed trades in your Journal, in every account/)).toBeInTheDocument()
    rerender(<DeleteAllModal tradeCount={null} onConfirm={vi.fn()} onClose={vi.fn()} />)
    expect(screen.getByText(/deletes every closed trade in your Journal/)).toBeInTheDocument()
    expect(screen.getByText(/undone\. Open positions stay\.$/)).toBeInTheDocument()
    rerender(<DeleteAllModal tradeCount={5} optionsStay onConfirm={vi.fn()} onClose={vi.fn()} />)      // the log lists them too, and they are not deleted
    expect(screen.getByText(/Option trades and open positions stay\.$/)).toBeInTheDocument()
  })

  it('Esc closes the modal', () => {
    const onClose = vi.fn()
    render(<DeleteAllModal tradeCount={5} onConfirm={vi.fn()} onClose={onClose} />)
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(onClose).toHaveBeenCalled()
  })
})
