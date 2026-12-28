import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import PaperLine from './PaperLine'

const line = (...values) => values.map((value, i) => ({ day: `2026-08-0${i + 1}`, value }))
const marks = () => [...document.querySelectorAll('[data-private]')].map((el) => el.textContent)
const tops = () => [...document.querySelectorAll('[style*="top"]')].map((el) => parseFloat(el.style.top))

describe('PaperLine', () => {
  it('writes round values up its side, from under the lowest to over the highest, sign first, masked in privacy mode', () => {
    render(<PaperLine label="Balance" points={line(-1200, 400, 3100)} />)
    expect(marks()).toEqual(['-$2,000', '$0', '$2,000', '$4,000'])
    expect(tops()[0]).toBe(100)
    expect(tops().at(-1)).toBe(0)
  })

  it.each([[10000, 10040], [0, 7], [-9, -1], [24800, 25100], [5, 5], [0, 0], [10000, 10000], [99999, 312345]])('%i to %i: two to six marks that hold the line', (low, high) => {
    const { container } = render(<PaperLine label="Balance" points={line(low, high)} />)
    const n = container.querySelectorAll('[style*="top"]').length
    expect(n).toBeGreaterThanOrEqual(2)
    expect(n).toBeLessThanOrEqual(6)
    const ys = [...container.querySelector('path').getAttribute('d').matchAll(/[\d.]+ (-?[\d.]+)/g)].map((m) => Number(m[1]))
    expect(ys).toHaveLength(2)
    for (const y of ys) { expect(y).toBeGreaterThanOrEqual(0); expect(y).toBeLessThanOrEqual(100) }
  })

  it('names its first and its last day, each with its year, for the eye and for a screen reader', () => {
    render(<PaperLine label="Balance" points={line(1, 2, 3)} />)
    expect(screen.getByRole('img', { name: 'Balance, Aug 1, 2026 to Aug 3, 2026' })).toBeInTheDocument()
    expect(document.querySelector('figcaption').textContent).toBe('Aug 1, 2026Aug 3, 2026')
  })

  it('one day is no line', () => {
    const { container } = render(<PaperLine label="Balance" points={line(5)} />)
    expect(container.textContent).toBe('')
  })
})
