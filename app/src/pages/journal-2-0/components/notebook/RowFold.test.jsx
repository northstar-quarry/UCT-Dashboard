import { fireEvent, render, screen } from '@testing-library/react'
import { describe, it, expect } from 'vitest'
import RowFold from './RowFold'

const fold = () => screen.getByRole('button', { name: 'Review history' })
const show = (props) => <RowFold label="Review history" {...props}><p>Thesis still holds</p></RowFold>

describe('RowFold: a list among a note\'s details', () => {
  it('is closed at first and holds nothing while it is', () => {
    render(show())
    expect(fold()).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByText('Thesis still holds')).not.toBeInTheDocument()
    fireEvent.click(fold())
    expect(fold()).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByText('Thesis still holds')).toBeInTheDocument()
    fireEvent.click(fold())
    expect(screen.queryByText('Thesis still holds')).not.toBeInTheDocument()
  })

  it('a link that lands on something inside opens it, also later, and the member can close it again', () => {
    const { rerender } = render(show({ openSignal: 'r1' }))
    expect(fold()).toHaveAttribute('aria-expanded', 'true')
    fireEvent.click(fold())
    rerender(show({ openSignal: 'r1' }))
    expect(fold()).toHaveAttribute('aria-expanded', 'false')
    rerender(show({ openSignal: 'r2' }))
    expect(fold()).toHaveAttribute('aria-expanded', 'true')
  })
})
