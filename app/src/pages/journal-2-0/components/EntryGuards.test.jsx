// A trade that risks more than the member allows themselves (EntryGuards.jsx).
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import EntryGuards from './EntryGuards'

const settings = { accountSize: 100000, accountSizeIsDefault: false }
const over = { over: true, cap: 2, base: 1, times: 2, raised: false }

describe('over the risk limit', () => {
  it('says nothing while the trade is inside it', () => {
    const { container } = render(<EntryGuards settings={settings} limit={{ over: false }} risk={0.5} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('says what the trade risks and what the limit is, and can be passed on purpose', () => {
    const allow = vi.fn()
    const { rerender } = render(<EntryGuards settings={settings} limit={over} risk={2.345} riskAllowed={false} allowRisk={allow} />)
    expect(screen.getByRole('alert')).toHaveTextContent('Over your risk limit')
    expect(screen.getByRole('alert')).toHaveTextContent(/This risks 2\.3[45]% of the account\. Your limit is 2%\./)
    fireEvent.click(screen.getByRole('button', { name: 'Override' }))
    expect(allow).toHaveBeenCalledTimes(1)
    rerender(<EntryGuards settings={settings} limit={over} risk={2.345} riskAllowed allowRisk={allow} />)
    expect(screen.queryByRole('button', { name: 'Override' })).toBeNull()
    expect(screen.getByRole('alert')).toHaveTextContent('Override is on. Save will log it anyway.')
  })

  it('says how an A+ setup raised it', () => {
    render(<EntryGuards settings={settings} limit={{ ...over, raised: true }} risk={3} />)
    expect(screen.getByRole('alert')).toHaveTextContent('Your limit is 2% for an A+ setup (1% times 2).')
  })
})
