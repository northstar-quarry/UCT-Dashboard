// ⭐⭐ (2026-12-17, dev asks L007 and L027) the Style box names what is drawn: a triangle output never reads "Dots".
import { describe, it, expect } from 'vitest'
import { plotStyleChoiceLabel, PLOT_STYLE_CHOICES } from './presentation'

const dots = PLOT_STYLE_CHOICES.find((c) => c.value === 'dots')
const line = PLOT_STYLE_CHOICES.find((c) => c.value === 'line')

describe('the words of a style choice on one plot', () => {
  it('⭐⭐ THE CASE: a triangle or arrow output keeps its own name', () => {
    expect(plotStyleChoiceLabel(dots, { style: 'markers', marker: { shape: 'triangleUp' } })).toBe('Triangles')
    expect(plotStyleChoiceLabel(dots, { style: 'markers', marker: { shape: 'arrowDown' } })).toBe('Arrows')
    expect(plotStyleChoiceLabel(dots, { style: 'markers', marker: { shape: 'diamond' } })).toBe('Diamonds')
  })
  it('a circle output, and a line the member may turn into dots, still read Dots', () => {
    expect(plotStyleChoiceLabel(dots, { style: 'markers', marker: { shape: 'circle' } })).toBe('Dots')
    expect(plotStyleChoiceLabel(dots, { style: 'markers' })).toBe('Dots')
    expect(plotStyleChoiceLabel(dots, { style: 'line' })).toBe('Dots')
  })
  it('every other choice keeps its label', () => {
    expect(plotStyleChoiceLabel(line, { style: 'markers', marker: { shape: 'triangleUp' } })).toBe('Line')
  })
})
