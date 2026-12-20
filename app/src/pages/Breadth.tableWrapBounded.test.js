import { readFileSync } from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { describe, it, expect } from 'vitest'

/**
 * The Monitor sheet is virtualized against `.tableWrap` (Breadth.jsx `useVirtualizer`, getScrollElement =
 * the card). That only works while the card is a BOUNDED scroll box. Where `.page` is `height: auto` (the
 * touch tier, so the page scrolls), nothing bounded the card: it grew to every row, the virtualizer saw the
 * whole history as "visible", rendered all of it and asked for every history block at once.
 *
 * 🔴 MEASURED on production, 13" iPad app emulation (Playwright WebKit, 2026-12-20): the card was 210,013 px
 * tall with 4,775 rows rendered, 32 history reads in flight, and the page stayed unresponsive until 5.7-8.8 s.
 * With the cap: 1,218 px, 45 rows, 2 reads, responsive at 1.2-1.5 s.
 *
 * ⛔ THE RAIL IS THE PAIRING: any `@media` block that lets `.page` grow (`height: auto`) must also bound
 * `.tableWrap` with a `max-height` in that block.
 */
function mediaBlocks(css) {
  const out = []
  const re = /@media[^{]*\{/g
  let m
  while ((m = re.exec(css))) {
    let depth = 1
    let i = re.lastIndex
    while (i < css.length && depth) {
      if (css[i] === '{') depth += 1
      else if (css[i] === '}') depth -= 1
      i += 1
    }
    out.push({ query: m[0], body: css.slice(re.lastIndex, i - 1) })
  }
  return out
}

describe('the Monitor card stays a bounded scroll box wherever the page is allowed to grow', () => {
  const cssPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'Breadth.module.css')
  const css = readFileSync(cssPath, 'utf8')
  const rule = (body, sel) => [...body.matchAll(new RegExp(`(?<![\\w-])\\.${sel}\\s*\\{([^}]*)\\}`, 'g'))].map((x) => x[1])
  const growing = mediaBlocks(css).filter(({ body }) => rule(body, 'page').some((b) => /height\s*:\s*auto/.test(b)))

  it('at least one @media block lets .page grow, so the check below checks something', () => {
    expect(growing.length).toBeGreaterThan(0)
  })

  it.each(growing.map((b) => [b.query.trim(), b.body]))('%s bounds .tableWrap', (_, body) => {
    expect(
      rule(body, 'tableWrap').some((b) => /max-height\s*:/.test(b)),
      '.page is height:auto here but .tableWrap has no max-height: the virtualizer will render every row',
    ).toBe(true)
  })
})
