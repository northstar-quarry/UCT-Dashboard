/* RowSpark — the herd-guard rail.
 *
 * The component's whole contract is "touch-surface-only, LOCAL-only": hundreds of
 * watchlist rows (thousands in scan mode) may mount one of these, so it must
 * never open a network request and must read nothing at all off-phone. The
 * tests pin both directions plus the pure geometry.
 */
import { act, render, screen, waitFor, cleanup } from '@testing-library/react'
import { vi } from 'vitest'

let sparkSurface = true
vi.mock('../../hooks/useMediaQuery', () => ({
  default: () => sparkSurface,
}))

const idbGet = vi.fn()
vi.mock('../../utils/barsIDB', () => ({
  idbGet: (...a) => idbGet(...a),
}))

let light = false
vi.mock('../../lib/lightPacks', () => ({ packsSkipped: () => light }))
const sparkPack = vi.fn()
vi.mock('../../lib/sparkPack', async (real) => ({ ...(await real()), sparkPack: () => sparkPack() }))

const { default: RowSpark, sparkPath } = await import('./RowSpark')

const bars = (closes) => closes.map((c, i) => ({ t: i, c }))

beforeEach(() => {
  sparkSurface = true
  idbGet.mockReset()
  light = false
  sparkPack.mockReset()
})
afterEach(cleanup)

describe('sparkPath — the pure geometry', () => {
  test('needs at least 5 closes to draw honestly', () => {
    expect(sparkPath(bars([1, 2, 3, 4]))).toBeNull()
    expect(sparkPath([])).toBeNull()
    expect(sparkPath(undefined)).toBeNull()
  })

  test('direction comes from last close vs first', () => {
    expect(sparkPath(bars([10, 11, 12, 13, 14])).up).toBe(true)
    expect(sparkPath(bars([14, 13, 12, 11, 10])).up).toBe(false)
  })

  test('accepts both bar close keys and skips junk rows', () => {
    const mixed = [{ c: 10 }, { close: 11 }, { c: 12 }, { close: 13 }, { c: 14 }, { c: NaN }, null]
    const d = sparkPath(mixed)
    expect(d).not.toBeNull()
    expect(d.points.split(' ')).toHaveLength(5)
  })

  test('a flat series does not divide by zero', () => {
    const d = sparkPath(bars([5, 5, 5, 5, 5]))
    expect(d).not.toBeNull()
    expect(d.points).not.toMatch(/NaN|Infinity/)
  })
})

describe('the component — phone-only, local-only', () => {
  test('phone + local bars → a polyline, colored by direction', async () => {
    idbGet.mockResolvedValue({ bars: bars([10, 11, 12, 13, 15]) })
    render(<RowSpark sym="UPPP" />)
    const svg = await screen.findByTestId('row-spark')
    expect(svg.querySelector('polyline')).not.toBeNull()
    expect(idbGet).toHaveBeenCalledWith('UPPP', 'D')
  })

  test('a symbol the local store does not hold renders NOTHING — never a fetch fallback', async () => {
    idbGet.mockResolvedValue(null)
    render(<RowSpark sym="MISS" />)
    await waitFor(() => expect(idbGet).toHaveBeenCalled())
    expect(screen.queryByTestId('row-spark')).toBeNull()
  })

  test('desktop (fine-pointer) mounts read NOTHING at all', () => {
    sparkSurface = false
    render(<RowSpark sym="DESK" />)
    expect(idbGet).not.toHaveBeenCalled()
    expect(screen.queryByTestId('row-spark')).toBeNull()
  })

  test('a re-mount of the same symbol serves from the memo — one IDB read total', async () => {
    idbGet.mockResolvedValue({ bars: bars([1, 2, 3, 4, 5, 6]) })
    const { unmount } = render(<RowSpark sym="MEMO" />)
    await screen.findByTestId('row-spark')
    unmount()
    render(<RowSpark sym="MEMO" />)
    expect(screen.getByTestId('row-spark')).toBeInTheDocument()
    expect(idbGet).toHaveBeenCalledTimes(1)
  })
})

describe('on a browser the bar packs do not reach (lib/lightPacks.js)', () => {
  const FILE = { asof: '2026-12-09', tickers: { FILED: '+AQgv_', OLDER: '-_vgQA', NEWER: '-_vgQA' } }
  // the y of each point, top of the box first
  const ys = (svg) => svg.querySelector('polyline').getAttribute('points').split(' ').map((p) => Number(p.split(',')[1]))
  const rising = (svg) => { const y = ys(svg); return y[0] > y[y.length - 1] }
  beforeEach(() => { light = true })

  test('a ticker the store does not hold draws from the one file', async () => {
    idbGet.mockResolvedValue(null)
    sparkPack.mockResolvedValue(FILE)
    render(<RowSpark sym="FILED" />)
    const svg = await screen.findByTestId('row-spark')
    expect(ys(svg)).toHaveLength(5)
    expect(rising(svg)).toBe(true)
  })

  test('a store copy older than the file is replaced by it; a copy as new as the file stays', async () => {
    const up = bars([10, 11, 12, 13, 14, 15])
    idbGet.mockImplementation(async (sym) => ({ bars: up, lastT: sym === 'OLDER' ? '2026-12-04' : '2026-12-09' }))
    sparkPack.mockResolvedValue(FILE)
    render(<RowSpark sym="OLDER" />)
    await waitFor(() => expect(rising(screen.getByTestId('row-spark'))).toBe(false))
    cleanup()
    render(<RowSpark sym="NEWER" />)
    await screen.findByTestId('row-spark')
    await act(async () => {})
    expect(rising(screen.getByTestId('row-spark'))).toBe(true)
  })

  test('drawn ONCE: the store copy is not drawn ahead of a file on its way', async () => {
    let answer
    idbGet.mockResolvedValue({ bars: bars([10, 11, 12, 13, 14]), lastT: '2026-12-04' })
    sparkPack.mockReturnValue(new Promise((r) => { answer = r }))
    render(<RowSpark sym="ONCE" />)
    await act(async () => { await new Promise((r) => setTimeout(r, 200)) })
    expect(screen.queryByTestId('row-spark')).toBeNull()
    await act(async () => { answer({ asof: '2026-12-09', tickers: { ONCE: '-_vgQA' } }) })
  })

  test('a file that is slow: the store copy is drawn after the wait, and kept when the file does come', async () => {
    let answer
    idbGet.mockResolvedValue({ bars: bars([10, 11, 12, 13, 14]), lastT: '2026-12-04' })
    sparkPack.mockReturnValue(new Promise((r) => { answer = r }))
    render(<RowSpark sym="SLOWFILE" />)
    const svg = await screen.findByTestId('row-spark', {}, { timeout: 3000 })
    expect(rising(svg)).toBe(true)
    await act(async () => { answer({ asof: '2026-12-09', tickers: { SLOWFILE: '-_vgQA' } }) })
    expect(rising(screen.getByTestId('row-spark'))).toBe(true)
  })

  test('a file that did not come is not remembered as "no sparkline": a later row asks again', async () => {
    idbGet.mockResolvedValue(null)
    sparkPack.mockResolvedValueOnce(null).mockResolvedValue({ asof: '2026-12-09', tickers: { AGAIN: '+AQgv_' } })
    const { unmount } = render(<RowSpark sym="AGAIN" />)
    await waitFor(() => expect(sparkPack).toHaveBeenCalledTimes(1))
    await act(async () => {})
    expect(screen.queryByTestId('row-spark')).toBeNull()
    unmount()
    render(<RowSpark sym="AGAIN" />)
    await screen.findByTestId('row-spark')
  })

  test('TERM-033: a file read that THREW is logged once, and is still not "no sparkline": a later row asks again', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      idbGet.mockResolvedValue(null)
      sparkPack.mockRejectedValueOnce(new Error('chunk did not load')).mockRejectedValueOnce(new Error('again'))
        .mockResolvedValue({ asof: '2026-12-09', tickers: { THREW: '+AQgv_' } })
      for (let i = 0; i < 2; i++) {
        const { unmount } = render(<RowSpark sym="THREW" />)
        await waitFor(() => expect(sparkPack).toHaveBeenCalledTimes(i + 1))
        await act(async () => {})
        expect(screen.queryByTestId('row-spark')).toBeNull()
        unmount()
      }
      const logged = warn.mock.calls.filter((c) => String(c[0]).includes('[RowSpark]'))
      expect(logged, 'logged once a page, not once a row').toHaveLength(1)
      expect(String(logged[0][0])).toContain('chunk did not load')
      render(<RowSpark sym="THREW" />)
      await screen.findByTestId('row-spark')
    } finally {
      warn.mockRestore()
    }
  })

  test('CONTROL: where the packs are, the file is never asked for', async () => {
    light = false
    idbGet.mockResolvedValue(null)
    render(<RowSpark sym="PACKED" />)
    await waitFor(() => expect(idbGet).toHaveBeenCalled())
    await act(async () => {})
    expect(sparkPack).not.toHaveBeenCalled()
  })
})
