import { render, screen } from '@testing-library/react'
import { describe, it, expect } from 'vitest'
import FrozenList from './FrozenList'

const cells = (sym) => screen.getAllByRole('listitem').find((li) => li.firstElementChild.textContent === sym).textContent

describe('FrozenList: a saved list keeps its figures as they stood', () => {
  it('a price has its cents and its commas, a change its sign', () => {
    render(<FrozenList title="Leaders" rows={[{ sym: 'NVDA', price: 137.4, chgPct: 1.2 }, { sym: 'NVR', price: 8123.5, chgPct: -12.34 }]} />)
    expect(cells('NVDA')).toBe('NVDA$137.40+1.20%')
    expect(cells('NVR')).toBe('NVR$8,123.50-12.3%')
  })

  it('a figure the source did not have is left out: an unknown price is not $0.00', () => {
    render(<FrozenList title="Leaders" rows={[{ sym: 'NEWC', price: null, chgPct: null }, { sym: 'ZERO', price: 0, chgPct: 0 }]} />)
    expect(cells('NEWC')).toBe('NEWC')
    expect(cells('ZERO')).toBe('ZERO$0.000.00%')
  })

  it('a list that was empty says so', () => {
    render(<FrozenList title="Leaders" rows={[]} />)
    expect(screen.getByText('Nothing was on this list when it was saved.')).toBeInTheDocument()
  })
})
