// S7 fix round 2 (audit 2026-11-05, re-review R1-1): the copy these rails pin was renamed (style -> template).
import { describe, it, expect } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import fs from 'node:fs'
import path from 'node:path'
import TemplatePreview, { DocBody } from './TemplatePreview'
import { callout, table, toggle } from '../../lib/templateBlocks'

// Notebook P1 round 2 (review I1 + I2): TemplatePreview is shared by "Your templates" and the Template library. A
// widgetEmbed in a template's body draws nothing, and never a "block from a newer version" line. The note types' own
// preview names its blocks (it swaps them for a line of text before handing the body over: styles/StylePreview.jsx).
const BODY = { type: 'doc', content: [
  { type: 'paragraph', content: [{ type: 'text', text: 'Before.' }] },
  { type: 'widgetEmbed', attrs: { widgetId: 'news', params: { symbol: 'NVDA' } } },
  { type: 'widgetEmbed', attrs: { widgetId: 'chart', params: { symbol: 'NVDA', tf: 'D' } } },
  { type: 'paragraph', content: [{ type: 'text', text: 'After.' }] },
] }

describe('TemplatePreview widgetEmbed (switch off, member templates, the gallery)', () => {
  it('draws nothing for a widget, and says nothing about versions', () => {
    render(<TemplatePreview open onClose={() => {}} title="T" body={BODY} onUse={() => {}} />)
    expect(screen.getByText('Before.')).toBeTruthy()
    expect(screen.getByText('After.')).toBeTruthy()
    const body = document.querySelector('[data-template-preview-body]')
    expect([...body.children].length).toBe(2)            // the two paragraphs, nothing for the two widgets
    expect(document.body.textContent).not.toMatch(/newer version|Chart|News/)
  })

  it('a template preview says "Use" (S7: it said "Use this template"); a caller may name its own action', () => {
    const { unmount } = render(<TemplatePreview open onClose={() => {}} title="T" body={BODY} onUse={() => {}} />)
    expect(screen.getByRole('button', { name: 'Use' })).toBeTruthy()
    unmount()
    render(<TemplatePreview open onClose={() => {}} title="T" body={BODY} onUse={() => {}} useLabel="Use this style" />)
    expect(screen.getByRole('button', { name: 'Use this style' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Use this template' })).toBeNull()
  })

  it('the block catalog and any widget handling stay out of this file (it rides the first open)', () => {
    const src = fs.readFileSync(path.join(__dirname, 'TemplatePreview.jsx'), 'utf8')
    expect(src).not.toMatch(/journalBlocks|blockLabel|widgetEmbed|previewLine/)
  })
})

describe('what a template is made of is drawn as it will read', () => {
  const draw = (...content) => render(<DocBody body={{ type: 'doc', content }} />).container
  const cells = (row) => [...row.children].map((c) => `${c.tagName.toLowerCase()}:${c.textContent}`)

  it('a table is a table: its head row, the names at its left and the empty cells to fill in', () => {
    draw(table(['', 'Value', 'Why there'], [['Stop', '', ''], ['Shares', '100', '']]))
    const rows = within(screen.getByRole('table')).getAllByRole('row')
    expect(rows.map(cells)).toEqual([
      ['td:', 'th:Value', 'th:Why there'],                 // an empty corner is no heading
      ['td:Stop', 'td:', 'td:'],
      ['td:Shares', 'td:100', 'td:'],
    ])
    expect(screen.getAllByRole('columnheader').map((el) => el.textContent)).toEqual(['Value', 'Why there'])
  })

  it('a toggle is open, with its own line on top; a callout keeps its words', () => {
    const box = draw(toggle('How to fill in this note', [callout('note', 'Before the open.')]))
    expect(box).toHaveTextContent('How to fill in this noteBefore the open.')
    expect(screen.getByText('Before the open.')).toBeVisible()
    expect(document.querySelector('details, [hidden]')).toBeNull()
  })

  // It had no rule at all and stood there in the browser's own blue (2026-12-28).
  it('a link looks as it does in the note', () => {
    render(<DocBody body={{ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'the plan', marks: [{ type: 'link', attrs: { href: 'https://example.com' } }] }] }] }} />)
    expect(screen.getByRole('link', { name: 'the plan' })).toHaveAttribute('href', 'https://example.com')
    const ink = (file, rule) => new RegExp(`${rule}[^{]*\\{\\s*color: ([^;]+);`).exec(fs.readFileSync(path.resolve(globalThis.process.cwd(), 'src/pages/journal-2-0', file), 'utf8'))?.[1]
    expect(ink('components/notebook/TemplatePreview.module.css', '\\.body a')).toBe(ink('lib/noteContent.css', '\\.uctProse a:not'))
    expect(ink('components/notebook/TemplatePreview.module.css', '\\.body a')).toMatch(/^var\(--set-/)
  })
  it('CONTROL: words straight under a container this file does not know are never dropped', () => {
    expect(draw({ type: 'somethingNew', content: [{ type: 'text', text: 'Still here' }] })).toHaveTextContent('Still here')
  })
})
