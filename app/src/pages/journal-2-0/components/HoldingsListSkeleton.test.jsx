import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import HoldingsListSkeleton from './HoldingsListSkeleton'

const rows = () => screen.getByRole('status').querySelectorAll(':scope > [aria-hidden="true"]')

describe('HoldingsListSkeleton', () => {
  it('says once what is loading, and draws a few rows nobody has to hear about', () => {
    const { container } = render(<HoldingsListSkeleton />)
    expect(screen.getByRole('status')).toHaveAttribute('aria-busy', 'true')
    expect(screen.getByText('Loading positions…')).toHaveClass('sr-only')
    expect(rows()).toHaveLength(3)
    expect(container.querySelectorAll('[aria-busy]')).toHaveLength(1)
  })
  it('has the shape of what is coming: bars across a row of the table, a picture and two lines for the list', () => {
    const shape = (props) => { const { unmount } = render(<HoldingsListSkeleton {...props} />); const n = rows()[0].children.length; unmount(); return n }
    expect([shape({}), shape({ list: true })]).toEqual([8, 3])
  })
  it('as many rows as it is asked for, for the trades too', () => {
    render(<HoldingsListSkeleton rows={6} what="trades" />)
    expect(screen.getByText('Loading trades…')).toBeInTheDocument()
    expect(rows()).toHaveLength(6)
  })
})
