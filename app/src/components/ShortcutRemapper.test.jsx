// The remapper replays a command's default key when the member's custom chord is pressed (owner's pick B, 2026-12-06).
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, cleanup } from '@testing-library/react'
import { ShortcutRemap } from './ShortcutRemapper'

afterEach(cleanup)
const press = (target, init) => target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }))

describe('<ShortcutRemap>', () => {
  it('a custom chord is replayed as the default key on the same element; the custom press itself stops', () => {
    render(<ShortcutRemap overrides={{ 'tool:fib': 'Alt+K' }} />)
    const seen = []
    const onKey = (e) => seen.push([e.key, e.code, e.altKey, e.shiftKey])
    document.addEventListener('keydown', onKey)
    const el = document.createElement('div'); document.body.appendChild(el)
    const notCancelled = press(el, { key: 'k', code: 'KeyK', altKey: true })
    document.removeEventListener('keydown', onKey)
    expect(notCancelled).toBe(false)
    expect(seen).toEqual([['f', 'KeyF', true, false]])
  })
  it('other keys pass through untouched, and typing in a field is never remapped', () => {
    render(<ShortcutRemap overrides={{ 'tool:fib': 'Alt+K' }} />)
    const seen = vi.fn()
    document.addEventListener('keydown', seen)
    const el = document.createElement('div'); document.body.appendChild(el)
    press(el, { key: 'j', code: 'KeyJ', altKey: true })
    const input = document.createElement('input'); document.body.appendChild(input)
    press(input, { key: 'k', code: 'KeyK', altKey: true })
    document.removeEventListener('keydown', seen)
    expect(seen.mock.calls.map(([e]) => e.code)).toEqual(['KeyJ', 'KeyK'])
  })
  it('no overrides: no listener work at all', () => {
    const spy = vi.spyOn(window, 'addEventListener')
    render(<ShortcutRemap overrides={{}} />)
    expect(spy.mock.calls.some(([t]) => t === 'keydown')).toBe(false)
    spy.mockRestore()
  })
})

describe('<ShortcutRemap> while Settings records a key', () => {
  it('steps aside', () => {
    render(<ShortcutRemap overrides={{ 'tool:fib': 'Alt+K' }} />)
    document.body.dataset.uctShortcutCapture = '1'
    const el = document.createElement('div'); document.body.appendChild(el)
    const notCancelled = el.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', code: 'KeyK', altKey: true, bubbles: true, cancelable: true }))
    delete document.body.dataset.uctShortcutCapture
    expect(notCancelled).toBe(true)
  })
})

describe('ShortcutRemapGate', () => {
  it('only a member with saved custom keys loads the remapper', async () => {
    const { hasCustomKeys } = await import('./ShortcutRemapGate')
    expect(hasCustomKeys(undefined)).toBe(false)
    expect(hasCustomKeys('')).toBe(false)
    expect(hasCustomKeys('{}')).toBe(false)
    expect(hasCustomKeys({})).toBe(false)
    expect(hasCustomKeys('{"tool:fib":"Alt+K"}')).toBe(true)
    expect(hasCustomKeys({ 'tool:fib': 'Alt+K' })).toBe(true)
  })
  it('the gate imports nothing from the chart (it sits in the entry bundle)', async () => {
    const fs = await import('node:fs')
    const src = fs.readFileSync(`${process.cwd()}/src/components/ShortcutRemapGate.jsx`, 'utf8')
    const staticImports = [...src.matchAll(/^import .* from '([^']+)'/gm)].map((m) => m[1])
    expect(staticImports.length, 'the gate file was read').toBeGreaterThan(0)
    expect(staticImports.filter((p) => /chart|shortcutOverrides|ShortcutRemapper/.test(p))).toEqual([])
  })
})
