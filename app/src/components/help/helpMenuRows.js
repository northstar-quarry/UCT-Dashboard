// The Help menu's rows and where its popover goes (Release 2 spec B6). Pure: no React, no DOM reads, so both can be
// tested as plain values. HelpMenu.jsx draws what these return.
import { HELP_WALKTHROUGHS_HREF } from '../helpAnchors'
import { KIND_COPY, REPORTS_HREF } from './reportCopy'
import { WHATS_NEW_TITLE } from './whatsNewCopy'

/** The popover's width. The sheet (1024 and narrower) is as wide as the screen. */
export const MENU_WIDTH = 248
/** The popover's width while it shows the "What's new" list: lines of prose need more room than row labels. */
export const VIEW_WIDTH = 340
/** The view the "What's new" row opens inside the menu. */
export const WHATS_NEW_VIEW = 'whats-new'
/** The view the "Search help" row opens inside the menu (HelpSearchView.jsx). A view's name is its row's key. */
export const HELP_SEARCH_VIEW = 'search'
/** The page's edge is never closer than this. */
export const MENU_GUTTER = 8
/** Under a page's own "?": this far below it. */
export const UNDER_GAP = 6
/** Beside the rail's Help row: the row's own 8 px inset from the rail's edge, plus 6 px clear of the rail. */
export const BESIDE_GAP = 14
/** A menu never shorter than this, however little room there is: it scrolls inside. */
const MIN_HEIGHT = 120

/**
 * The menu says so when it opens and when it closes: a window CustomEvent, detail { open, returnTo }.
 * The rail's Help row (components/NavBar.jsx) listens, to hold `aria-expanded` and to stay as wide as it was pressed.
 * ⛔ NavBar is in the entry chunk and may not import from components/help (spec E6), so it spells this name out;
 * NavBar.test.jsx fires THIS constant at it, which is what holds the two equal.
 */
export const HELP_MENU_EVENT = 'uct:help-menu'

/**
 * The menu's groups, in order: [{ key, label, rows }]. A row is one of
 *   { key, label, report }      opens the report panel as that kind
 *   { key, label, href }        goes to a place on the Support page
 *   { key, label, href, reports }  opens the member's conversations in the report panel; `href` is where the row goes
 *                               where there is no panel to open them in
 *   { key, label, shortcuts }   opens the page's own keyboard-shortcut sheet
 *   { key, label, view }        swaps the menu's rows for a view of its own (the menu stays open)
 * No row carries an icon (docs/uct-signature-style.md: no icons in action menus). "What's new" is marked by its gold
 * dot alone, while a published week has not been opened.
 * - `paid`: a member without a plan gets "Tell us", "Your reports" and "What's new" only (the Help group describes
 *   paid pages). "What's new" (Release 6 spec B6) is for every signed-in member, with a plan or without.
 * - "Keyboard shortcuts" only where the page has a shortcut sheet (`hasShortcuts`) and not on a phone (`phoneTouch`).
 * - "Tours" only where Help > Walkthroughs is on (`toursOn`: the same switch the Support page's section reads).
 */
export function helpMenuRows({ paid = true, hasShortcuts = false, toursOn = false, phoneTouch = false } = {}) {
  const groups = [{
    key: 'tell',
    label: 'Tell us',
    rows: [
      { key: 'problem', label: KIND_COPY.problem.title, report: 'problem' },
      { key: 'idea', label: KIND_COPY.idea.title, report: 'idea' },
      { key: 'question', label: KIND_COPY.question.title, report: 'question' },
    ],
  }]
  if (paid) {
    const rows = [{ key: HELP_SEARCH_VIEW, label: 'Search help', view: HELP_SEARCH_VIEW }]
    if (hasShortcuts && !phoneTouch) rows.push({ key: 'shortcuts', label: 'Keyboard shortcuts', shortcuts: true })
    if (toursOn) rows.push({ key: 'tours', label: 'Tours', href: HELP_WALKTHROUGHS_HREF })
    groups.push({ key: 'help', label: 'Help', rows })
  }
  groups.push({
    key: 'reports',
    label: 'Your reports',
    rows: [
      { key: 'reports', label: 'Your reports', href: REPORTS_HREF, reports: true },
      { key: WHATS_NEW_VIEW, label: WHATS_NEW_TITLE, view: WHATS_NEW_VIEW },
    ],
  })
  return groups
}

/** "1 new reply", "2 new replies"; '' for none. */
export function unreadWords(unread) {
  const n = Math.max(0, Math.floor(Number(unread) || 0))
  return n > 0 ? `${n} new ${n === 1 ? 'reply' : 'replies'}` : ''
}

/** The "Your reports" row's name: "Your reports", or "Your reports, 2 new replies". */
export function reportsRowName(unread) {
  const words = unreadWords(unread)
  return words ? `Your reports, ${words}` : 'Your reports'
}

const clamp = (n, lo, hi) => Math.min(Math.max(n, lo), Math.max(lo, hi))

/**
 * Where the popover goes, as a style for a fixed box. `rect` is the opener's box ({ top, right, bottom, left }),
 * `viewport` is { w, h }.
 *   beside (the rail's Help row)   right of the row, bottom edges aligned        -> { left, bottom, maxHeight }
 *   otherwise (a page's own "?")   6 px under it, right edges aligned            -> { top, right, maxHeight }
 *   no opener on screen            the foot of the page's left edge              -> { left, bottom, maxHeight }
 * It never leaves the viewport: 8 px from every edge, and what does not fit scrolls inside `maxHeight`.
 * `width` is how wide the box is drawn (the rows by default; VIEW_WIDTH for the "What's new" list): the same corner
 * stays where it was, so the wider box grows away from its opener.
 */
export function placeMenu(rect, viewport, { beside = false, width = MENU_WIDTH } = {}) {
  const vw = Math.max(0, Math.round(Number(viewport?.w) || 0))
  const vh = Math.max(0, Math.round(Number(viewport?.h) || 0))
  const boxWidth = Number(width) > 0 ? Number(width) : MENU_WIDTH
  const farLeft = vw - boxWidth - MENU_GUTTER        // the furthest right its left edge may go
  const drawn = rect && (Number(rect.width) > 0 || Number(rect.height) > 0 || Number(rect.right) > Number(rect.left))
  if (!drawn) {
    return { left: MENU_GUTTER, bottom: MENU_GUTTER, maxHeight: Math.max(MIN_HEIGHT, vh - 2 * MENU_GUTTER) }
  }
  if (beside) {
    const bottom = clamp(Math.round(vh - rect.bottom), MENU_GUTTER, vh - MIN_HEIGHT - MENU_GUTTER)
    return {
      left: clamp(Math.round(rect.right + BESIDE_GAP), MENU_GUTTER, farLeft),
      bottom,
      maxHeight: Math.max(MIN_HEIGHT, vh - bottom - MENU_GUTTER),
    }
  }
  const top = clamp(Math.round(rect.bottom + UNDER_GAP), MENU_GUTTER, vh - MIN_HEIGHT - MENU_GUTTER)
  return {
    top,
    right: clamp(Math.round(vw - rect.right), MENU_GUTTER, farLeft),
    maxHeight: Math.max(MIN_HEIGHT, vh - top - MENU_GUTTER),
  }
}
