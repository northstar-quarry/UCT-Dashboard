// (2026-11-29, zero shifts item 2) a first-ever symbol's company name lands after the paint: its room is RESERVED in the
// split label (the integrated header) before and after it lands, so the row's width (the ladder's fit) cannot change.
import { render } from '@testing-library/react'
import { describe, test, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
vi.mock('../CompanyLogo', () => ({ default: () => null }))
import SymbolSearch from './SymbolSearch'

const label = (c) => c.querySelector('[data-testid="sym-label"]')

describe('the reserved name room', () => {
  test('before the name: the ticker, and an EMPTY reserved name room (nothing to read)', () => {
    const { container } = render(<SymbolSearch sym="DXC" displayLabel="DXC" fullLabel splitLabel reserveName="both" onSymbolChange={() => {}} />)
    const name = label(container).querySelector('[data-sym-name]')
    expect(name).not.toBeNull()
    expect(name.hasAttribute('data-sym-name-reserve')).toBe(true)
    expect(name.textContent).toBe('')
    expect(name.getAttribute('aria-hidden')).toBe('true')
    expect(label(container).querySelector('[data-sym-ticker]').textContent).toBe('DXC')
  })
  test('after it lands: the same room, holding the name', () => {
    const { container } = render(<SymbolSearch sym="DXC" displayLabel="DXC (DXC Technology Company)" fullLabel splitLabel reserveName="both" onSymbolChange={() => {}} />)
    const name = label(container).querySelector('[data-sym-name]')
    expect(name.hasAttribute('data-sym-name-reserve')).toBe(true)
    expect(name.textContent).toBe('DXC Technology Company')
  })
  test('without a reservation: unchanged (no room for a ticker-only label)', () => {
    const { container } = render(<SymbolSearch sym="DXC" displayLabel="DXC" fullLabel splitLabel onSymbolChange={() => {}} />)
    expect(label(container).querySelector('[data-sym-name]')).toBeNull()
  })
  test('the room is a fixed width that ellipsizes a longer name, and cuts no letter at its top or bottom', () => {
    const css = readFileSync(join(process.cwd(), 'src/pages/charts/ChartsWorkspace.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    expect(css).toMatch(/\[data-sym-name\]\[data-sym-name-reserve\]\s*\{[^}]*width:\s*12em;[^}]*overflow:\s*clip visible;[^}]*text-overflow:\s*ellipsis;/)
  })  // (review of #3350, A2) the default company mode: the label IS the name; one reserved room for all of it
  test('company mode: the symbol, then the name, in the same reserved room', () => {
    const a = render(<SymbolSearch sym="DXC" displayLabel="DXC" fullLabel splitLabel reserveName="whole" onSymbolChange={() => {}} />)
    const n1 = label(a.container).querySelector('[data-sym-name][data-sym-name-reserve]')
    expect(n1.textContent).toBe('DXC')
    a.unmount()
    const b = render(<SymbolSearch sym="DXC" displayLabel="DXC Technology Company" fullLabel splitLabel reserveName="whole" onSymbolChange={() => {}} />)
    expect(label(b.container).querySelector('[data-sym-name][data-sym-name-reserve]').textContent).toBe('DXC Technology Company')
  })
})
