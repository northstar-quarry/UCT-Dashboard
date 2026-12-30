import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it, expect } from 'vitest'

// The format bar's layout on a phone, which jsdom cannot measure, railed on the stylesheet itself. The bar is one line that
// slides sideways: Undo, Redo, Bold, Italic and the headings are in reach at once, Insert stands at its end.
const HERE = path.dirname(fileURLToPath(import.meta.url))
const css = fs.readFileSync(path.join(HERE, 'NoteEditorPage.module.css'), 'utf8').replace(/\r\n/g, '\n').replace(/\/\*[\s\S]*?\*\//g, '')

/** The declarations that apply to exactly `selector` at `width` px, the last one winning. */
function at(width, selector, text = css) {
  const out = {}
  const walk = (part, applies) => {
    let i = 0
    while (i < part.length) {
      const open = part.indexOf('{', i)
      if (open < 0) return
      const head = part.slice(i, open).trim()
      let depth = 1
      let j = open + 1
      for (; j < part.length && depth > 0; j += 1) depth += part[j] === '{' ? 1 : part[j] === '}' ? -1 : 0
      const inner = part.slice(open + 1, j - 1)
      if (head.startsWith('@media')) {
        const clauses = [...head.matchAll(/\((max|min)-width:\s*(\d+)px\)/g)]
        walk(inner, applies && clauses.length > 0 && clauses.every(([, k, n]) => (k === 'max' ? width <= +n : width >= +n)))
      } else if (applies && head.split(',').map((s) => s.trim()).includes(selector)) {
        for (const d of inner.split(';')) if (d.includes(':')) out[d.slice(0, d.indexOf(':')).trim()] = d.slice(d.indexOf(':') + 1).trim()
      }
      i = j
    }
  }
  walk(text, true)
  return out
}

describe('the format bar on a phone', () => {
  it('is one line that slides sideways, its scroll bar not drawn, at the top of the window while the note scrolls', () => {
    const bar = at(390, '.toolbarRow')
    expect(bar).toMatchObject({ display: 'flex', 'overflow-x': 'auto', 'scrollbar-width': 'none', position: 'sticky', top: '0' })
    expect(bar['flex-wrap']).toBeUndefined()
    expect(at(390, '.toolbarRow > *')['flex-shrink']).toBe('0')
    // it slides under a finger without the page behind it moving on
    expect(bar['overscroll-behavior-x']).toBe('contain')
  })

  it('Insert stands at its end, on a ground of its own, so the tools pass behind it', () => {
    const insert = at(390, '.insertBtn')
    const ground = 'var(--nb-ground, var(--bg))'     // the page's, or its card's
    expect(insert).toMatchObject({ position: 'sticky', right: '0', background: ground })
    expect(at(390, '.insertBtn:hover:not(:disabled)').background, 'pressed, it is still opaque').toBe(ground)
  })

  it('every tool keeps the finger floor on both axes', () => {
    for (const w of [360, 390, 820]) {
      const tool = at(w, '.toolBtn')
      expect(tool['min-height'], `${w}`).toMatch(/^var\(--tap-min/)
      expect(tool['min-width'], `${w}`).toMatch(/^var\(--tap-min/)
    }
    expect(at(1440, '.toolBtn')['min-height'], 'CONTROL: a computer has the small ones').toBeUndefined()
  })

  it('what a member reaches for first is in view at 390 px without sliding: Undo, Redo, Bold, Italic, H1', () => {
    // 342 px inner width at 390 (measured); 8 px in front, 2 px between, the hairline between two groups 6 px, Insert
    // (its word, its icon and 14 px each side) 93 px at the end.
    const pad = Number(/ (\d+)px$/.exec(at(390, '.toolbarRow').padding)[1])
    expect(pad).toBe(8)
    expect(pad + 5 * 44 + 4 * 2 + 6 + 93).toBeLessThanOrEqual(342)
  })

  it('the phone rules sit INSIDE the existing phone blocks, not in blocks of their own', () => {
    expect(css.split('@media (max-width: 640px)').length - 1).toBe(2)
  })

  it('CONTROL: the reader tells a width from another, and the last rule wins', () => {
    const text = '.x { gap: 8px; } @media (max-width: 640px) { .x { gap: 2px; } } @media (min-width: 1280px) { .x { gap: 9px; } }'
    expect([at(390, '.x', text).gap, at(820, '.x', text).gap, at(1440, '.x', text).gap]).toEqual(['2px', '8px', '9px'])
  })
})
