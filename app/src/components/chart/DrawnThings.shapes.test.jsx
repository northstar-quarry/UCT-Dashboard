// (2026-12-20, set n capability-N118, P5598/P5607 graders x3: "the 'flag' marker shape shows as a square in the settings
// preview, so the asked-for yellow flags may not draw as flags") the settings preview draws each marker in its own shape
import { describe, it, expect } from 'vitest'
import { render } from '@testing-library/react'
import { Sample } from './DrawnThings'

const svg = (shape) => render(<Sample kind="marker" color="#ffeb3b" shape={shape} />).container.querySelector('svg')

describe('the settings preview draws a marker in its own shape', () => {
  it('a flag is a pole and a pennant, never the square', () => {
    const s = svg('flag')
    expect(s.querySelector('[data-shape="flag"]')).not.toBeNull()
    expect(s.querySelector('rect')).toBeNull()
  })
  it('a cross is upright and an x-cross is diagonal', () => {
    expect(svg('cross').querySelector('[data-shape="cross"]')).not.toBeNull()
    expect(svg('xcross').querySelector('[data-shape="cross"]')).toBeNull()
  })
  it('CONTROL: a square is still a square', () => {
    expect(svg('square').querySelector('rect')).not.toBeNull()
  })
})
