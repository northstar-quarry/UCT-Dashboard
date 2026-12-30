// What a test does with a card in a note: hold a block the way its card does, open the one "…" (components/notebook/
// CardMenu.jsx, board/MenuButton.jsx) and press its rows, and choose in a ChoiceMenu (components/chart/ChoiceMenu.jsx).
//
// Lives under lib/testing/ (test infrastructure by its path, components/screener/reachable.test.js TEST_INFRA).
import { useState } from 'react'
import { fireEvent, screen, within } from '@testing-library/react'
import CardMenu, { CARD_MENU } from '../../components/notebook/CardMenu'
import { BlockHeadContext } from '../../components/notebook/blocks/blockHead'
import { CardMenuContext } from '../cardMenu'

/** The card around a block, as WidgetEmbedView and BlockNodeView draw it: its title row and its one menu, both filled by
 *  what stands inside. `render(<TheBlock />, { wrapper: CardHost })`. */
export function CardHost({ children }) {
  const [rows, setRows] = useState(null)
  const [head, setHead] = useState(null)
  return (
    <div data-widget-embed-view="test">
      <div data-testid="card-head">
        <span data-card-title="">{head?.title}</span>
        <span data-testid="card-facts">{head?.aside}</span>
        <CardMenu rows={rows || []} />
      </div>
      <BlockHeadContext.Provider value={setHead}><CardMenuContext.Provider value={setRows}>{children}</CardMenuContext.Provider></BlockHeadContext.Provider>
    </div>
  )
}

const words = (el) => (el.getAttribute('aria-label') || el.textContent || '').replace(/\s+/g, ' ').trim()
const ROW = '[role^="menuitem"]'
const open = (btn) => btn.getAttribute('aria-expanded') === 'true'

/** A menu's button. `at`: which card, when a page holds more than one; `name`: another "…" than a card's. */
export const menuButton = ({ at = 0, name = CARD_MENU, scope = screen } = {}) => scope.getAllByRole('button', { name })[at]
/** Opens the menu (or leaves it open) and returns its rows, in order. */
export function menuRows(opts) {
  const btn = menuButton(opts)
  if (!open(btn)) { fireEvent.pointerDown(btn); fireEvent.focus(btn); fireEvent.click(btn) }
  const menus = [...btn.ownerDocument.querySelectorAll('[role="menu"]')]
  return [...menus[menus.length - 1].querySelectorAll(ROW)]
}
/** The rows' words. The menu stays open. */
export const rowNames = (opts) => menuRows(opts).map(words)
const same = (name) => (el) => (name instanceof RegExp ? name.test(words(el)) : words(el) === name)
/** One row, or undefined when the menu has none of that name. */
export const queryRow = (name, opts) => menuRows(opts).find(same(name))
export function menuRow(name, opts) {
  const row = queryRow(name, opts)
  if (!row) throw new Error(`no row ${name} in the menu: ${menuRows(opts).map(words).join(' | ')}`)
  return row
}
/** Opens the menu and presses a row (which closes it again). */
export const pressRow = (name, opts) => fireEvent.click(menuRow(name, opts))
/** Closes an open menu by its button. */
export function closeMenu(opts) {
  const btn = menuButton(opts)
  if (open(btn)) fireEvent.click(btn)
}

/** A ChoiceMenu's button by the field it is for ("Timeframe" finds "Timeframe: Daily"). */
export const choiceButton = (label, scope = screen) => scope.getByRole('button', { name: (n) => n === label || n.startsWith(`${label}: `) })
/** What a ChoiceMenu shows as chosen. */
export const chosen = (label, scope) => choiceButton(label, scope).getAttribute('aria-label').slice(label.length + 2)
/** A choice's words, without the marks nobody hears (its tick, its picture). */
const spoken = (el) => {
  const copy = el.cloneNode(true)
  for (const mark of copy.querySelectorAll('[aria-hidden="true"]')) mark.remove()
  return copy.textContent
}
/** The choices of a ChoiceMenu, in order. The list is closed again. */
export function choices(label, scope) {
  const btn = choiceButton(label, scope)
  fireEvent.click(btn)
  const names = within(screen.getByRole('listbox', { name: label })).getAllByRole('option').map(spoken)
  fireEvent.click(btn)
  return names
}
/** Opens a ChoiceMenu and takes one of its choices, by its words. */
export function choose(label, option, scope) {
  fireEvent.click(choiceButton(label, scope))
  const all = within(screen.getByRole('listbox', { name: label })).getAllByRole('option')
  const hit = all.find((o) => (option instanceof RegExp ? option.test(spoken(o)) : spoken(o) === option))
  if (!hit) throw new Error(`no choice ${option} in ${label}: ${all.map(spoken).join(' | ')}`)
  fireEvent.click(hit)
}
