// VIS-6 (live finding, production 390x844): the list's sort drew "Updated" far larger than the "All notes" and "View:
// List" dropdowns beside it. Cause: it was a native select, and tokens.css's touch-tier
// `input, select, textarea { font-size: 16px !important }` (which stops iOS zooming on a field's focus) sized its words.
//
// The sort is the site's own choice now (components/chart/ChoiceMenu.jsx): a button, so there is nothing to zoom and no
// transparent field to lay over a drawn face. Railed on the RENDERED tab: no field in the bar, the button says what is
// chosen, and follows a pick. jsdom lays nothing out, so the size of its words is read from the stylesheet.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AUTH, installFetch, Providers } from '../a11y/fixtures'
import { declarations, parseRules } from '../a11y/cssAudit'
import { __resetNotebookFlags } from '../lib/offline/notebookFlags'
import NotebookTab from './NotebookTab'
import styles from './NotebookTab.module.css'
import { choiceBtn, choicesOf, choose, chosen } from './__tests__/menuDoors'

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 30)) })
afterEach(() => { cleanup(); __resetNotebookFlags() })

async function renderTab(route = '/journal/notebook?view=all') {
  installFetch([[/mapping-offer$/, { offer: null }]])
  render(<Providers auth={AUTH} route={route}><NotebookTab /></Providers>)
  await settle()
  return screen.getByRole('toolbar', { name: 'Notes list tools' })
}

describe('the sort of the notes list', () => {
  it('is a button beside View that says what is chosen; the bar holds no field at all', async () => {
    const bar = await renderTab()
    const sort = choiceBtn('Sort notes', within(bar))
    expect(sort).toHaveAttribute('aria-haspopup', 'listbox')
    expect(sort.classList.contains(styles.sortBtn)).toBe(true)
    expect(sort).toHaveTextContent('Recently updated')
    expect(bar.querySelectorAll('select, input')).toHaveLength(0)
    expect(within(bar).getByRole('button', { name: /^View:/ }).compareDocumentPosition(sort) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('a pick changes its words, and the list keeps the order it names', async () => {
    const bar = await renderTab()
    expect(choicesOf('Sort notes', within(bar))).toEqual(['Recently updated', 'Recently created', 'Title'])
    choose('Sort notes', 'Title', within(bar))
    await settle()
    expect(chosen('Sort notes', within(bar))).toBe('Title')
    expect(choiceBtn('Sort notes', within(bar))).toHaveTextContent('Title')
  })

  it('its words are the size, weight and colour of the words beside it, on every width', () => {
    const rules = parseRules(readFileSync(join(process.cwd(), 'src/pages/journal-2-0/tabs/NotebookTab.module.css'), 'utf8'))
    const of = (sel) => Object.assign({}, ...rules.filter((r) => r.selector.split(',').map((s) => s.trim()).includes(sel))
      .map((r) => Object.fromEntries(declarations(r).map((d) => [d.prop, d.value]))))
    const sort = of('.toolbar .sortBtn')
    const tool = of('.toolbar .toolBtn')
    for (const prop of ['font-size', 'font-weight', 'height']) {
      expect(sort[prop], prop).toBeTruthy()
      expect(sort[prop], prop).toBe(tool[prop])
    }
    expect(sort['font-size']).toMatch(/^var\(--text-/)   // the token follows the touch tier; a bare size would stay behind
    const quiet = rules.find((r) => r.selector === '.toolbar .toolBtn:not(.newMain, .newCaret)')
    expect(sort.color).toBe(Object.fromEntries(declarations(quiet).map((d) => [d.prop, d.value])).color)
  })
})

// The server lets a property's order win over the plain one, so only one of the two may be on: the menu names it, and
// picking or pressing anything else turns it off. A phone has no headings to press, so the menu offers the table's own
// columns and can turn the order around.
describe('the sort of the table', () => {
  const BY_PROPERTY = ['Thesis status', 'Review date']
  const asked = () => {
    const url = global.fetch.mock.calls.map(([u]) => String(u)).filter((u) => u.startsWith('/api/j2/notes?')).at(-1)
    const q = new URLSearchParams(url.split('?')[1])
    return [q.get('sort'), JSON.parse(q.get('propertySort'))]
  }
  // The table is drawn anew for each answer, so it is looked up again each time.
  const ordered = async () => within(await screen.findByRole('table')).getAllByRole('columnheader')
    .filter((th) => ['ascending', 'descending'].includes(th.getAttribute('aria-sort')))
    .map((th) => `${th.textContent.trim()} ${th.getAttribute('aria-sort')}`)
  const pick = async (bar, name) => { choose('Sort notes', name, within(bar)); await settle() }

  it('offers the columns in use and a turn-around; the list offers neither', async () => {
    const bar = await renderTab('/journal/notebook?view=table')
    await screen.findByRole('table')
    expect(choicesOf('Sort notes', within(bar)))
      .toEqual(['Recently updated', 'Recently created', 'Title', ...BY_PROPERTY, 'Reverse the order'])
    cleanup()
    expect(choicesOf('Sort notes', within(await renderTab()))).toEqual(['Recently updated', 'Recently created', 'Title'])
  })

  it('"Reverse the order" turns the order it names around, and is not offered where there is one way only', async () => {
    const bar = await renderTab('/journal/notebook?view=table')
    await screen.findByRole('table')
    await pick(bar, 'Reverse the order')
    expect(asked()).toEqual(['updated_asc', null])
    expect(chosen('Sort notes', within(bar))).toBe('Recently updated')
    await pick(bar, 'Title')
    await pick(bar, 'Reverse the order')
    expect(asked()).toEqual(['title_desc', null])
    await pick(bar, 'Recently created')
    expect(choicesOf('Sort notes', within(bar))).not.toContain('Reverse the order')
  })

  it('a property\'s order is named by the menu and marked on its heading alone, and a heading or a pick ends it', async () => {
    const bar = await renderTab('/journal/notebook?view=table')
    await screen.findByRole('table')
    await pick(bar, 'Review date')
    expect(asked()[1]).toEqual({ propertyId: 'builtin:review_date', direction: 'asc' })
    expect(chosen('Sort notes', within(bar))).toBe('Review date')
    expect(await ordered()).toEqual([expect.stringMatching(/^Review date.* ascending$/)])
    await pick(bar, 'Reverse the order')
    expect(asked()[1]).toEqual({ propertyId: 'builtin:review_date', direction: 'desc' })
    fireEvent.click(within(within(await screen.findByRole('table')).getByRole('columnheader', { name: /^Title/ })).getAllByRole('button')[0])
    await settle()
    await waitFor(() => expect(asked()).toEqual(['title', null]))
    expect(chosen('Sort notes', within(bar))).toBe('Title')
    expect(await ordered()).toEqual([expect.stringMatching(/^Title.* ascending$/)])
  })
})
