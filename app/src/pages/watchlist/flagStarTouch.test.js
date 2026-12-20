// QA pass 1 (2026-12-20): the watchlist row star was a 30x13 finger target with no name of its own (only a title that
// tells a phone user to press Shift+F). It is named for its symbol and, on touch, its hit area is the 44 px row.
// ⛔ Structural: jsdom applies no stylesheet; the rendered box is measured by the lane V sweep.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const read = (f) => readFileSync(join(process.cwd(), 'src', 'pages', f), 'utf8').replace(/\r\n/g, '\n')

describe('the watchlist row star', () => {
  it('carries its own name and pressed state', () => {
    const src = read('Watchlists.jsx')
    const i = src.indexOf('className={`${styles.flagStar}')
    expect(i).toBeGreaterThan(0)
    const btn = src.slice(i, src.indexOf('</button>', i))
    expect(btn).toContain('aria-label={flagged ? `Remove ${sym} from Flagged` : `Flag ${sym}`}')
    expect(btn).toContain('aria-pressed={!!flagged}')
  })

  it('reaches the 44 px floor on touch without moving the drawn star', () => {
    const css = read('Watchlists.module.css').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ')
    expect(css).toMatch(/@media \(max-width: 1024px\) \{ \.flagStar \{ position: relative; \} \.flagStar::after \{ content: ''; position: absolute; left: 0; right: 0; top: 50%; height: var\(--tap-min\);/)
  })
})
