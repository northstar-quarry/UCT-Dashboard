// One week of "What's new" (Release 6 spec B6): the group order, the credit tag, and an empty group left out.
import { cleanup, render, screen, within } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import WhatsNewWeek from './WhatsNewWeek'

afterEach(cleanup)

const beside = (name) => fileURLToPath(new URL(name, import.meta.url).href)
const WEEK = {
  label: 'Week of December 21',
  groups: [
    { key: 'fixed', label: 'Fixed', items: [{ line: 'The earnings date no longer shows a day early.', credit: true }] },
    { key: 'new', label: 'New', items: [{ line: 'Send a report from Discord with /report.', credit: false }, { line: 'A weekly list of changes.', credit: false }] },
    { key: 'improved', label: 'Improved', items: [{ line: 'Charts open faster on a phone.', credit: true }] },
  ],
}
const headings = (level) => screen.queryAllByRole('heading', { level }).map((h) => h.textContent)

describe('WhatsNewWeek', () => {
  it('the week\'s heading, then New, Improved, Fixed in that order whatever order they came in', () => {
    render(<WhatsNewWeek {...WEEK} />)
    expect(headings(3)).toEqual(['Week of December 21'])
    expect(headings(4)).toEqual(['New', 'Improved', 'Fixed'])
    const groups = [...document.querySelectorAll('[data-whats-new-group]')]
    expect(groups.map((g) => g.getAttribute('data-whats-new-group'))).toEqual(['new', 'improved', 'fixed'])
    // each group's lines are a list under its own heading, in the order given
    expect(within(groups[0]).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'Send a report from Discord with /report.', 'A weekly list of changes.',
    ])
  })

  it('a credited line ends with the tag "from a member\'s report"; a line that is not credited has none', () => {
    render(<WhatsNewWeek {...WEEK} />)
    const improved = document.querySelector('[data-whats-new-group="improved"]')
    const line = within(improved).getByRole('listitem')
    expect(line.textContent).toBe('Charts open faster on a phone. from a member’s report')
    const tag = line.querySelector('[data-whats-new-credit]')
    expect(tag.textContent).toBe('from a member’s report')
    expect(line.lastElementChild).toBe(tag)                 // it ENDS the line
    const plain = within(document.querySelector('[data-whats-new-group="new"]')).getAllByRole('listitem')
    for (const li of plain) expect(li.querySelector('[data-whats-new-credit]')).toBeNull()
    expect(document.querySelectorAll('[data-whats-new-credit]')).toHaveLength(2)
  })

  it('a group with no lines is left out: no heading, no empty list', () => {
    render(<WhatsNewWeek label="Week of December 14" groups={[
      { key: 'new', items: [{ line: 'Only this.', credit: false }] },
      { key: 'improved', items: [] },
      { key: 'fixed', items: [{ line: '   ', credit: false }] },
    ]} />)
    expect(headings(4)).toEqual(['New'])
    expect(screen.queryByText('Improved')).toBeNull()
    expect(screen.queryByText('Fixed')).toBeNull()
    expect(document.querySelectorAll('ul')).toHaveLength(1)
  })

  it('a week with no lines at all draws nothing', () => {
    const { container } = render(<WhatsNewWeek label="Week of December 7" groups={[{ key: 'new', items: [] }]} />)
    expect(container.innerHTML).toBe('')
    cleanup()
    const none = render(<WhatsNewWeek label="Week of December 7" />)
    expect(none.container.innerHTML).toBe('')
  })

  it('the heading level is the caller\'s (the owner\'s preview sits one level down), a group\'s is one below', () => {
    render(<WhatsNewWeek {...WEEK} level={4} />)
    expect(headings(4)).toEqual(['Week of December 21'])
    expect(headings(5)).toEqual(['New', 'Improved', 'Fixed'])
    expect(headings(3)).toEqual([])
  })

  it('is pure: it reads nothing and holds no state (no request, nothing stored)', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => { throw new Error('WhatsNewWeek fetched') })
    try {
      render(<WhatsNewWeek {...WEEK} />)
      expect(fetchSpy).not.toHaveBeenCalled()
    } finally { fetchSpy.mockRestore() }
    const src = readFileSync(beside('./WhatsNewWeek.jsx'), 'utf8')
    expect(src).not.toMatch(/useState|useEffect|useSWR|fetch\(|localStorage/)
  })

  it('a member\'s words are text, never markup', () => {
    render(<WhatsNewWeek label="Week" groups={[{ key: 'new', items: [{ line: '<img src=x onerror=alert(1)> is shown as typed', credit: false }] }]} />)
    expect(document.querySelector('img')).toBeNull()
    expect(screen.getByRole('listitem').textContent).toBe('<img src=x onerror=alert(1)> is shown as typed')
  })
})

describe('the stylesheet', () => {
  const css = readFileSync(beside('./WhatsNewWeek.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

  it('the menu\'s graphite, no gold, no green, and only the canonical breakpoints', () => {
    expect(css).toMatch(/var\(--signature-text\)/)
    expect(css).not.toMatch(/--ut-gold|--set-good|--gain|green|gold/)
    const widths = [...css.matchAll(/@media[^{]*?(?:max|min)-width:\s*(\d+)px/g)].map((m) => Number(m[1]))
    expect(widths.length).toBeGreaterThan(0)
    expect(widths.filter((w) => w !== 640 && w !== 1024)).toEqual([])
    expect(css).not.toMatch(/infinite|@keyframes|animation/)
  })

  it('a long line wraps inside the list instead of widening it', () => {
    expect(/\.line \{([^}]*)\}/.exec(css)?.[1]).toMatch(/overflow-wrap: anywhere/)
  })
})
