// (2026-11-29, zero shifts: rig 46316744763, the legend's values changed width at the ~30 s closed-market quote poll and
// the legend moved -16 px) a legend value cell reserves the widest shape it has shown, drawn by a hidden ::after from an
// attribute, so a value of a shape it has had never changes the layout, and the cell's own text is only the value.
import { describe, it, expect, beforeEach } from 'vitest'
import { render } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import StickyText from './StickyText'
import { __resetStickyTextForTests, shapeOfText, stickyShape } from './stickyTextShape'

beforeEach(() => __resetStickyTextForTests())

describe('the shape', () => {
  it('digits 0, a leading minus as +', () => {
    expect(shapeOfText('711.65')).toBe('000.00')
    expect(shapeOfText('-1.2K')).toBe('+0.0K')
    expect(shapeOfText('−12')).toBe('+00')
  })
  it('sticky: the widest shape per key, never narrowing', () => {
    expect(stickyShape('r|v', '9.5')).toBe('0.0')
    expect(stickyShape('r|v', '12.5')).toBe('00.0')
    expect(stickyShape('r|v', '9.5')).toBe('00.0')
    expect(stickyShape('s|v', '9.5')).toBe('0.0')
  })
})

describe('StickyText', () => {
  it('reserves the widest shape seen, and its own text is only the value', () => {
    const a = render(<StickyText k="r1|v">{'12.50'}</StickyText>)
    a.unmount()
    const { container } = render(<StickyText k="r1|v">{'9.75'}</StickyText>)
    const box = container.firstChild
    expect(box.getAttribute('data-sticky-shape')).toBe('00.00')
    expect(box.textContent).toBe('9.75')
  })
  it('no key, or not plain text: rendered as given', () => {
    const { container } = render(<StickyText k={null}>{'1.00'}</StickyText>)
    expect(container.innerHTML).toBe('1.00')
  })
  it('the stylesheet draws the shape hidden in the same cell, in tabular figures', () => {
    const css = readFileSync(join(process.cwd(), 'src/components/chart/legend/StickyText.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    expect(css).toMatch(/\.box\s*\{[^}]*display:\s*inline-grid;[^}]*font-variant-numeric:\s*tabular-nums;/)
    expect(css).toMatch(/\.box\s*\{[^}]*text-decoration:\s*inherit;[^}]*text-decoration-color:\s*inherit;/)   // a hidden row's strike-through
    expect(css).toMatch(/\.box::after\s*\{[^}]*content:\s*attr\(data-sticky-shape\);[^}]*grid-area:\s*1 \/ 1;[^}]*visibility:\s*hidden;/)
  })
  // (2026-12-01, owner: the MA legend's values sat a line below their labels) a bare text node is an AUTO-placed grid
  // item, and auto-placement skips the cell the ::after holds: the value went to a second row. It must be an element
  // placed in the SAME cell, carrying the strike-through.
  it('the value is its own element in cell 1/1, never an auto-placed text node', () => {
    const { container } = render(<StickyText k="r2|v">{'122.41'}</StickyText>)
    const box = container.firstChild
    expect([...box.childNodes].every(n => n.nodeType === 1)).toBe(true)
    expect(box.firstChild.textContent).toBe('122.41')
    const css = readFileSync(join(process.cwd(), 'src/components/chart/legend/StickyText.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    expect(css).toMatch(/\.val\s*\{[^}]*grid-area:\s*1 \/ 1;[^}]*text-decoration:\s*inherit;/)
  })
})
