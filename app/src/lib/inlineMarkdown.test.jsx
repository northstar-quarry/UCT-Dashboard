import { render } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { renderInlineMarkdown, stripMarkdown } from './inlineMarkdown'

const html = (node) => render(<div>{node}</div>).container.firstChild.innerHTML

describe('inlineMarkdown — the bell and the Compass overview never show raw markdown', () => {
  test('the alert the audit photographed renders bold, with no `**` left', () => {
    const out = html(renderInlineMarkdown('**Anthropic ($ANT)** is gapping **+11.89%**'))
    expect(out).toBe('<strong>Anthropic ($ANT)</strong> is gapping <strong>+11.89%</strong>')
  })

  test('a heading marker and a bold fragment in an excerpt', () => {
    const out = html(renderInlineMarkdown('# Trader Profile\n**Log one setup** a day'))
    expect(out).toBe('Trader Profile <strong>Log one setup</strong> a day')
    expect(out).not.toMatch(/[#*]/)
  })

  test('plain text passes through untouched (no wrapper elements)', () => {
    expect(renderInlineMarkdown('NVDA crossed $120.50')).toBe('NVDA crossed $120.50')
    expect(renderInlineMarkdown(null)).toBe(null)
  })

  test('server text is never parsed as HTML', () => {
    const out = html(renderInlineMarkdown('<img src=x onerror=alert(1)> **x**'))
    expect(out).toContain('&lt;img')
  })

  test('stripMarkdown gives a plain string for notifications and aria-labels', () => {
    expect(stripMarkdown('**Anthropic ($ANT)** is gapping **+11.89%**')).toBe('Anthropic ($ANT) is gapping +11.89%')
    expect(stripMarkdown('## Focus\n- *one* setup `A+`')).toBe('Focus one setup A+')
    expect(stripMarkdown(undefined)).toBe('')
  })

  test('the module has no regex lookbehind (a SyntaxError before Safari 16.4; the declared floor is iOS 16)', () => {
    const src = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), 'inlineMarkdown.jsx'), 'utf8')
    const code = src.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n')
    expect(code).not.toMatch(/\(\?<[!=]/)
  })
})
