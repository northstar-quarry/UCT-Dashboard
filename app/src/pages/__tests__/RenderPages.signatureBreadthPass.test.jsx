// UCT Signature pass on the newsletter breadth tables (2026-12-05, owner: "adopt the
// uct signature style for the font and text and everything"):
//   - one face, no monospace anywhere in the signature skin (numbers and dates too);
//   - one number style per kind (index prices always 2 decimals, grouped);
//   - each value on a soft inset tint chosen by the SAME tiers as before;
//   - CONTROL: the default skin renders exactly as before.
import { render, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import BreadthRender, { formatSignatureValue } from '../BreadthRender'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// The sheet's RULES (comments stripped: a comment may say "monospace" in prose).
const signatureCss = readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'RenderSignature.css'), 'utf8',
).replace(/\r\n/g, '\n').replace(/\/\*[\s\S]*?\*\//g, '')

const ROWS = [
  { date: '2026-12-04', up_4pct_today: 90, down_4pct_today: 306, ratio_5day: 1.35, sp500_close: 7404.2, qqq_close: 638.1,
    spy_day_pct: 0.2, qqq_day_pct: -2.1, pct_above_5sma: 50, vix: 17, hvc_52w: 1234 },
  { date: '2026-12-03', up_4pct_today: 189, down_4pct_today: 163, ratio_5day: 3.01, sp500_close: 7405.98, qqq_close: 672.16,
    spy_day_pct: 0.6, qqq_day_pct: 1.8, pct_above_5sma: 56.1, vix: 18.35, hvc_52w: 5 },
]
beforeEach(() => {
  window.__panelReady = undefined
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({ rows: ROWS }) })))
})
afterEach(() => vi.unstubAllGlobals())

const at = (qs) => render(
  <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
    <MemoryRouter initialEntries={[`/x?${qs}`]}><BreadthRender /></MemoryRouter>
  </SWRConfig>)
const ready = async (c) => waitFor(() => expect(c.querySelector('#panel-export tbody tr')).toBeTruthy())
// The cell of column `n` (0 = date) in body row `r`.
const cell = (c, r, n) => c.querySelectorAll('tbody tr')[r].querySelectorAll('td')[n]

describe('formatSignatureValue: one number style per kind', () => {
  it('index prices: always 2 decimals with thousands separators', () => {
    expect(formatSignatureValue('sp500_close', 7404.2)).toBe('7,404.20')
    expect(formatSignatureValue('qqq_close', 638.1)).toBe('638.10')
    expect(formatSignatureValue('sp500_close', 7297.07)).toBe('7,297.07')
  })
  it('percentages 1 decimal, ratios 2 decimals, counts whole and grouped', () => {
    expect(formatSignatureValue('pct_above_200sma', 50)).toBe('50.0')
    expect(formatSignatureValue('ratio_5day', 1.2)).toBe('1.20')
    expect(formatSignatureValue('vix', 17)).toBe('17.00')
    expect(formatSignatureValue('hvc_52w', 1234)).toBe('1,234')
  })
  it('a blank is an en dash, never an invented number', () => {
    expect(formatSignatureValue('sp500_close', null)).toBe('–')
    expect(formatSignatureValue('vix', '')).toBe('–')
    expect(formatSignatureValue('vix', NaN)).toBe('–')
  })
})

describe('signature breadth: one face, no monospace', () => {
  it('the signature stylesheet names no monospace face and sets tabular figures', () => {
    expect(signatureCss).not.toMatch(/mono/i)
    expect(signatureCss).toMatch(/tabular-nums/)
  })
  it.each(['1', '2'])('part=%s signature renders no inline monospace either', async (part) => {
    const { container } = at(`days=10&part=${part}&w=1200&skin=signature`)
    await ready(container)
    const styled = [...container.querySelectorAll('[style]')].map((el) => el.getAttribute('style'))
    expect(styled.join(' ')).not.toMatch(/mono/i)
  })
  it('part=2 prints prices as 7,404.20 / 638.10', async () => {
    const { container } = at('days=10&part=2&skin=signature')
    await ready(container)
    const text = container.querySelector('tbody').textContent
    expect(text).toMatch(/7,404\.20/)
    expect(text).toMatch(/638\.10/)
    expect(text).not.toMatch(/7,404\.2(?!0)/)
  })
})

describe('signature breadth: soft tints chosen by the same tiers', () => {
  it('strong / weak / neutral readings', async () => {
    const { container } = at('days=10&part=1&skin=signature')
    await ready(container)
    // 5-day ratio 3.01 is the strongest bullish tier (>= 2.0 -> g3)
    const strong = cell(container, 1, 3).querySelector('.uts-v')
    expect(strong.className).toMatch(/uts-up/)
    expect(strong.className).toMatch(/uts-s3/)
    expect(strong.textContent).toBe('3.01')
    // 5-day ratio 1.35 is neutral (0.6..1.5 -> '') -> plain text, no tint class
    const plain = cell(container, 0, 3).querySelector('.uts-v')
    expect(plain.className).toBe('uts-v')
    // Down 4%+ 306 vs Up 90 -> the bearish side, with a tint
    expect(cell(container, 0, 2).querySelector('.uts-v').className).toMatch(/uts-dn/)
    // no full-cell heat fill: the td itself carries no tier class or background
    for (const td of container.querySelectorAll('tbody td')) {
      expect(td.getAttribute('style') || '').not.toMatch(/background/)
      expect(td.className).not.toMatch(/uts-t-/)
    }
  })
  it('the CSS steps tint alpha by strength and only the newest date carries gold', () => {
    expect(signatureCss).toMatch(/uts-up\.uts-s1 \{ background: rgba\(var\(--uts-up\), \.07\)/)
    expect(signatureCss).toMatch(/uts-up\.uts-s2 \{ background: rgba\(var\(--uts-up\), \.14\)/)
    expect(signatureCss).toMatch(/uts-up\.uts-s3 \{ background: rgba\(var\(--uts-up\), \.24\)/)
    expect(signatureCss).toMatch(/uts-dn\.uts-s3 \{ background: rgba\(var\(--uts-down\), \.24\)/)
    const gold = signatureCss.split('\n').filter((l) => /ut-gold|dcbb5e/i.test(l))
    expect(gold).toHaveLength(1)
    expect(gold[0]).toMatch(/\.uts-newest td\.uts-date/)
  })
  it('sentence-case column labels', async () => {
    const { container } = at('days=10&part=1&skin=signature')
    await ready(container)
    const heads = [...container.querySelectorAll('tr.uts-cols th')].map((th) => th.textContent)
    expect(heads).toContain('Down 4%+')
    expect(heads).toContain('5-day ratio')
    expect(heads.join(' ')).not.toMatch(/Dn20%|5D Ratio/)
  })
})

describe('CONTROL: the default skin is unchanged', () => {
  it('still monospace numbers, the app formatter and full-cell heat fills', async () => {
    const { container } = at('days=10&part=2')
    await ready(container)
    expect(container.querySelector('.uts-skin, .uts-v')).toBeNull()
    const text = container.querySelector('tbody').textContent
    expect(text).toMatch(/7,404\.2(?!0)/)               // fmtPrice, as before
    expect(text).toMatch(/2026-12-04/)
    const td = cell(container, 0, 1)
    expect(td.getAttribute('style')).toMatch(/IBM Plex Mono/)
    expect(td.getAttribute('style')).toMatch(/background/)
  })
})
