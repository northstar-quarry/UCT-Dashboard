// ⚡ (2026-12-03, the owner's board: slow search keystrokes paid 6.3 ms of `set src` for the rows a keystroke mounted)
// THE RESULT ROWS ASK FOR THEIR LOGOS A FRAME AFTER THEY MOUNT (CompanyLogo deferSrc), out of the keystroke's commit.
//   D1 every stock result row's logo is rendered with deferSrc
// Mutation proof: deferSrc removed from the result row's CompanyLogo -> D1 red.
import { render, screen, fireEvent, within, act } from '@testing-library/react'
import { describe, test, expect, vi } from 'vitest'

const seen = vi.hoisted(() => [])
vi.mock('../CompanyLogo', () => ({ default: (p) => { seen.push(p); return null } }))
const { default: SymbolSearch } = await import('./SymbolSearch')

describe('SymbolSearch result logos', () => {
  test('D1 every stock result row asks for its logo with deferSrc', async () => {
    globalThis.fetch = vi.fn(async (url) => {
      const u = String(url)
      if (u.startsWith('/api/ticker-search')) return { ok: true, status: 200, json: async () => ({ results: [{ ticker: 'NVDA', name: 'NVIDIA', type: 'stock' }, { ticker: 'NVO', name: 'Novo', type: 'stock' }] }) }
      return { ok: true, status: 200, json: async () => ({ symbols: [] }) }
    })
    render(<SymbolSearch sym="AAPL" onSymbolChange={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: /AAPL — click to search/i }))
    const dialog = screen.getByRole('dialog')
    seen.length = 0
    fireEvent.change(within(dialog).getByPlaceholderText(/Search symbol/), { target: { value: 'NV' } })
    await act(async () => { await new Promise((r) => setTimeout(r, 260)) })
    const rows = seen.filter((p) => p.sym === 'NVDA' || p.sym === 'NVO')
    expect(rows.length, 'result rows rendered their logos').toBeGreaterThan(0)
    expect(rows.every((p) => p.deferSrc === true)).toBe(true)
  })
})
