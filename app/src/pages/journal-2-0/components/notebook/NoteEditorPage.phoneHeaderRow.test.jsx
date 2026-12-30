// Finish batch (audit 2026-11-05, iPhone): the phone note header is ONE row at 360 px and up: back and Folders (the tab's
// own round buttons, the row is padded past them), how the note is saved, AI, Share and "…".
//
// Measured on production once (Chromium, 390 x 844 and 360 x 844, bench member): back and Folders on the first row with
// "Saved", whose box was 186 px wide; Favorite, AI and Share on a second row; More alone on a third. The header was 144 px
// tall and the title's top sat at y=336.
//
// ⛔ A STRUCTURAL RAIL, NOT THE VERDICT. jsdom lays nothing out, so this rail does the row's arithmetic from the
// declarations that size it (the cascade's EFFECTIVE value, base and phone rules in source order -- the trap that hid
// the 186 px), and renders the editor to prove the indicator and Share's word are where the arithmetic assumes. The
// verdict is a real browser at 360 and 390 px.
import { render, screen, waitFor, act } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { __resetNotebookFlags, latchNotebookFlags } from '../../lib/offline/notebookFlags'
import editorStyles from './NoteEditorPage.module.css'

const read = (rel) => readFileSync(join(process.cwd(), 'src', rel), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

/** The rules that apply at `width` px, in source order: base rules plus every `max-width` block that matches. */
export function rulesAt(css, width) {
  const out = []
  const walk = (text, applies) => {
    let i = 0
    while (i < text.length) {
      const open = text.indexOf('{', i)
      if (open < 0) break
      const head = text.slice(i, open).trim()
      let depth = 1
      let j = open + 1
      for (; j < text.length && depth > 0; j += 1) {
        if (text[j] === '{') depth += 1
        else if (text[j] === '}') depth -= 1
      }
      const inner = text.slice(open + 1, j - 1)
      if (head.startsWith('@media')) {
        const clauses = [...head.matchAll(/\((max|min)-width:\s*(\d+)px\)/g)]
        const ok = clauses.length > 0 && clauses.every(([, k, n]) => (k === 'max' ? width <= +n : width >= +n))
        walk(inner, applies && ok)
      } else if (applies && !head.startsWith('@')) {
        out.push({ sels: head.split(',').map((s) => s.trim()), decls: inner })
      }
      i = j
    }
  }
  walk(css, true)
  return out
}

/** The effective value of `prop` (or its shorthand's part) for exactly `selector`: the LAST declaration wins. */
export function effective(rules, selector, prop) {
  let val = null
  for (const { sels, decls } of rules) {
    if (!sels.includes(selector)) continue
    for (const part of decls.split(';')) {
      const c = part.indexOf(':')
      if (c < 0) continue
      if (part.slice(0, c).trim() === prop) val = part.slice(c + 1).replace(/!important/, '').trim()
    }
  }
  return val
}

const px = (v, vars) => {
  if (v == null) return NaN
  const s = String(v).trim()
  if (/^0$/.test(s)) return 0
  let m = /^(-?[\d.]+)px$/.exec(s)
  if (m) return +m[1]
  m = /^var\((--[\w-]+)(?:,\s*[^)]+)?\)$/.exec(s)
  if (m) return vars[m[1]]
  m = /^calc\((.+)\)$/.exec(s)
  if (m) {
    const expr = m[1].replace(/var\((--[\w-]+)(?:,\s*[^)]+)?\)/g, (_, n) => String(vars[n])).replace(/px/g, '')
    if (!/^[\d\s.+*()-]+$/.test(expr)) return NaN
    return Function(`return (${expr})`)()
  }
  return NaN
}

/** The phone note header's width budget, from the stylesheets: what its fixed parts take, and what is left for the word
 *  that says how the note is saved (it gives way and wraps, it never pushes a control out). */
export function headerRowBudget({ editorCss, tabCss, layoutCss, tokensCss, width, count = 3 }) {
  const vars = {}
  for (const [, n, v] of tokensCss.matchAll(/(--tap-min|--space-sm):\s*([\d.]+px)/g)) if (!(n in vars)) vars[n] = parseFloat(v)
  const ed = rulesAt(editorCss, width)
  const tab = rulesAt(tabCss, width)
  // Review 4: the gutter through the cascade at this width, so a phone override of `--page-pad-x` is read.
  const gutter = px(effective(rulesAt(layoutCss, width), '.root', '--page-pad-x'), vars)
  const reserve = px(effective(tab, '.wrap[data-note-open] .mainNote [data-note-header]', 'padding-left'), vars)
  const padRight = px((effective(ed, '.header', 'padding') || '').split(/\s+/)[1], vars)
  const gap = px(effective(ed, '.headerControls', 'gap'), vars)
  const rowGap = px(effective(ed, '.header', 'gap'), vars)
  const control = px(effective(ed, '.chromeBtn', 'min-width'), vars)
  // `count` is the controls a phone shows in the row (AI · Share · "…" today). The render half below COUNTS them in a
  // rendered editor and passes the number in, so a fourth control cannot pass by being left out of the sum.
  const controls = count * control + (count - 1) * gap
  // The row's own children on a phone: the title's (empty) place, the save word, the controls.
  const need = reserve + controls + 2 * rowGap + padRight
  const room = width - 2 * gutter
  return { gutter, reserve, padRight, gap, rowGap, control, controls, need, room, forTheWord: room - need }
}
/** "Saved" and "Saving…" at 11.5 px with the word's own 4 px each side: measured 50 px in Chromium. */
const WORD = 50

const SHEETS = () => ({
  editorCss: read('pages/journal-2-0/components/notebook/NoteEditorPage.module.css'),
  tabCss: read('pages/journal-2-0/tabs/NotebookTab.module.css'),
  layoutCss: read('pages/journal-2-0/JournalLayout.module.css'),
  tokensCss: read('styles/tokens.css'),
})

describe('the phone note header row fits ONE line at 360 and 390 px (structural)', () => {
  it.each([360, 390])('at %i px: back + Folders (104), three 44 px controls and the word "Saving…" fit the Journal frame', (width) => {
    const b = headerRowBudget({ ...SHEETS(), width })
    // ⛔ NON-VACUITY: every term was read, none is NaN or a silent 0 where a size belongs.
    expect(b).toMatchObject({ gutter: 24, reserve: 104, control: 44, padRight: 8, gap: 2, rowGap: 2 })
    expect(b.forTheWord, JSON.stringify(b)).toBeGreaterThanOrEqual(WORD)
  })

  it('the save word gives way: a long one ("Offline · saved on this device") wraps in its place, it never pushes a control out', () => {
    const ed = rulesAt(SHEETS().editorCss, 390)
    expect(effective(ed, '.savedIndicator', 'flex')).toBe('0 1 auto')
    expect(effective(ed, '.savedIndicator', 'min-width')).toBe('0')
    expect(effective(ed, '.savedIndicator', 'white-space')).toBeNull()
    expect(effective(ed, '.headerControls', 'flex')).toBe('none')
    // CONTROL: above a phone it keeps its width and the title beside it gives way instead
    expect(effective(rulesAt(SHEETS().editorCss, 1200), '.savedIndicator', 'flex')).toBe('none')
  })

  it('a message is never in the row: it stands on a line of its own under it (review 3)', () => {
    const jsx = readFileSync(join(process.cwd(), 'src/pages/journal-2-0/components/notebook/NoteEditorPage.jsx'), 'utf8')
    const start = jsx.indexOf('data-note-header=""')
    const end = jsx.indexOf('</header>', start)
    expect(start).toBeGreaterThan(0)
    expect(end).toBeGreaterThan(start)
    expect(jsx.slice(start, end)).not.toMatch(/<SaveFailed|data-save-notice/)
    const under = jsx.slice(end, jsx.indexOf('{unsentTrash && (', end))
    expect(under.length, 'non-vacuity: the lines between the header and the first window').toBeLessThan(2000)
    expect(under).toMatch(/data-save-notice=""/)
    const lines = under.match(/<SaveFailed [^\n]*\/>/g)
    expect(lines).toHaveLength(3)
    for (const sf of lines) expect(sf).toContain('className={styles.headerMsg}')
  })

  it('⭐ CONTROL -- the budget can fail: a wider gap, a wider reserve or a fifth control leaves no room for the word', () => {
    const sheets = SHEETS()
    const old = sheets.editorCss.replace(/(\.headerControls\s*\{[^}]*gap:\s*)2px/, '$118px')
    expect(old).not.toBe(sheets.editorCss)   // non-vacuity: the rule was found and changed
    expect(headerRowBudget({ ...sheets, editorCss: old, width: 360 }).forTheWord).toBeLessThan(WORD)
    expect(headerRowBudget({ ...sheets, width: 360, count: 4 }).forTheWord).toBeLessThan(WORD)
    expect(headerRowBudget({ ...sheets, width: 360, count: 5 }).forTheWord).toBeLessThan(0)
    // ...and the effective-value reader sees a later base rule beat an earlier phone rule (the trap).
    const css = '@media (max-width: 640px) { .x { min-width: 5.5em; } } .x { min-width: 15.5em; }'
    expect(effective(rulesAt(css, 390), '.x', 'min-width')).toBe('15.5em')
    expect(effective(rulesAt(css, 1200), '.x', 'min-width')).toBe('15.5em')
    const later = '.x { gap: 8px; } @media (max-width: 640px) { .x { gap: 4px; } }'
    expect(effective(rulesAt(later, 390), '.x', 'gap')).toBe('4px')
    expect(effective(rulesAt(later, 1200), '.x', 'gap')).toBe('8px')
  })
})

// ── The render half: the indicator and Share's word are where the arithmetic assumes ─────────────────────────────

Range.prototype.getClientRects = () => []
Range.prototype.getBoundingClientRect = () => ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 })

const P = (t) => ({ type: 'paragraph', content: [{ type: 'text', text: t }] })
const NOTE = {
  id: 'n1', title: 'Swing plan', subtitle: '', folderId: null, ticker: null, tags: [],
  heroImageUrl: null, updatedAt: '2026-01-01T00:00:00Z', isFavorite: false, locked: false,
  bodyJson: { type: 'doc', content: [P('First body line.')] },
}
// Review 1: the hook's answer is switchable, so a test can open the note from LOADING to loaded.
const { LOAD } = vi.hoisted(() => ({ LOAD: { loading: false } }))
vi.mock('../../hooks/useJ2Notes', () => ({
  useJ2Note: () => ({ note: LOAD.loading ? null : NOTE, isLoading: LOAD.loading, update: vi.fn(async (p) => ({ ...NOTE, ...p })), refresh: vi.fn() }),
  recordNoteOpened: vi.fn(),
  setNoteFavorite: vi.fn(),
}))
vi.mock('../../../../context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1' }, isPaid: true }) }))
vi.mock('../../hooks/useJ2NoteFolders', () => ({ default: () => ({ folders: [] }) }))
vi.mock('../VoiceInputButton', async () => {
  const React = await import('react')
  return { default: React.forwardRef(() => null) }
})

let width = 1200
let originalMatchMedia
beforeEach(() => {
  LOAD.loading = false
  originalMatchMedia = window.matchMedia
  window.matchMedia = vi.fn((query) => {
    const clauses = [...String(query).matchAll(/\((max|min)-width:\s*(\d+)px\)/g)]
    const matches = clauses.length > 0 && clauses.every(([, k, n]) => (k === 'max' ? width <= +n : width >= +n))
    return { matches, media: query, onchange: null, addEventListener: () => {}, removeEventListener: () => {},
      addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false }
  })
  __resetNotebookFlags()
  latchNotebookFlags({ notebook_writing_help_enabled: true, j2_share_links_enabled: true })
  globalThis.fetch = vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({}) }))
})
afterEach(() => {
  window.matchMedia = originalMatchMedia
  __resetNotebookFlags()
  vi.clearAllMocks()
  document.body.innerHTML = ''
})

async function renderAt(w) {
  width = w
  const NoteEditorPage = (await import('./NoteEditorPage')).default
  render(<MemoryRouter><NoteEditorPage noteId="n1" onBack={vi.fn()} /></MemoryRouter>)
  await screen.findByPlaceholderText('Title')
  await waitFor(() => expect(document.querySelector('[data-save-indicator]')?.textContent).toBe('Saved'))
}
const header = () => document.querySelector('[data-note-header]')
const indicators = () => [...document.querySelectorAll('[data-save-indicator]')]

describe('where the indicator and Share\'s word are', () => {
  it('ONE indicator, in the header row, at every width', async () => {
    for (const w of [390, 820, 1440]) {
      await renderAt(w)
      expect(indicators(), `${w}`).toHaveLength(1)
      expect(header().contains(indicators()[0]), `${w}`).toBe(true)
      expect(indicators()[0].closest('[data-tour="ask-row"]'), `${w}: beside the controls, not one of them`).toBeNull()
      expect(indicators()[0].getAttribute('role')).toBe('status')
      document.body.innerHTML = ''
    }
  })

  it('Share is named "Share", and its word is hidden on a phone only (the icon shows there)', async () => {
    await renderAt(390)
    const share = screen.getByRole('button', { name: 'Share' })
    expect(header().contains(share)).toBe(true)
    const word = [...share.querySelectorAll('span')].find((s) => s.textContent === 'Share')
    expect(word.className).toBe(editorStyles.phoneIconLabel)
    expect(share.querySelector('svg')).not.toBeNull()
    const { editorCss } = SHEETS()
    expect(effective(rulesAt(editorCss, 390), '.phoneIconLabel', 'position')).toBe('absolute')
    expect(effective(rulesAt(editorCss, 390), '.phoneIconLabel', 'clip')).toBe('rect(0 0 0 0)')
    expect(effective(rulesAt(editorCss, 820), '.phoneIconLabel', 'position')).toBeNull()
  })
})

describe('the row the phone draws, counted (review 4)', () => {
  // The controls a phone SHOWS in the header row: real buttons, not inside the closed options (`[hidden]`).
  const phoneVisibleControls = () => [...header().querySelectorAll('[data-tour="ask-row"] button')].filter((el) => !el.closest('[hidden]'))

  it('counts the controls the phone shows and the budget fits THAT count at 360 and 390 px', async () => {
    await renderAt(390)
    const n = phoneVisibleControls().length
    expect(n, phoneVisibleControls().map((b) => b.getAttribute('aria-label') || b.textContent).join(', ')).toBe(3)
    for (const w of [360, 390]) expect(headerRowBudget({ ...SHEETS(), width: w, count: n }).forTheWord, `${w}`).toBeGreaterThanOrEqual(WORD)
  })

  it('the way back in the row is the desktop\'s: a phone has the tab\'s round one, so this one is not drawn there', async () => {
    await renderAt(390)
    const outside = [...header().querySelectorAll('button')].filter((el) => !el.closest('[data-tour="ask-row"]'))
    for (const el of outside) expect(el.className).toContain(editorStyles.backBtn)
    expect(effective(rulesAt(SHEETS().editorCss, 390), '.backBtn', 'display')).toBe('none')
    expect(effective(rulesAt(SHEETS().editorCss, 820), '.backBtn', 'display')).toBeNull()
  })

  it('CONTROL: the count sees a control dropped into the row', async () => {
    await renderAt(390)
    const stray = document.createElement('button')
    header().querySelector('[data-tour="ask-row"]').appendChild(stray)
    expect(phoneVisibleControls()).toHaveLength(4)
    stray.remove()
  })
})

describe('the save indicator mounts EMPTY when the note arrives (review 1)', () => {
  // A live region that arrives already holding words is often not announced. The region must be inserted empty and
  // filled by a later commit -- on an open that goes LOADING -> loaded, which is every real open.
  async function openFromLoading(w) {
    width = w
    LOAD.loading = true
    const NoteEditorPage = (await import('./NoteEditorPage')).default
    const ui = <MemoryRouter><NoteEditorPage noteId="n1" onBack={vi.fn()} /></MemoryRouter>
    const { rerender } = render(ui)
    expect(document.querySelector('[data-save-indicator]')).toBeNull() // still loading: no region yet
    // Record the region's text AT INSERTION (inside React's commit, before any effect can fill it): a DOM insert
    // spy, because a MutationObserver reports after the commit, when the words may already be there.
    const origAppend = Node.prototype.appendChild
    const origInsert = Node.prototype.insertBefore
    const snap = []
    const watch = (node) => {
      if (node?.nodeType === 1) {
        const region = node.matches('[data-save-indicator]') ? node : node.querySelector('[data-save-indicator]')
        if (region) snap.push(region.textContent)
      }
    }
    Node.prototype.appendChild = function (n) { watch(n); return origAppend.call(this, n) }
    Node.prototype.insertBefore = function (n, r) { watch(n); return origInsert.call(this, n, r) }
    try {
      LOAD.loading = false
      await act(async () => { rerender(ui) })
    } finally {
      Node.prototype.appendChild = origAppend
      Node.prototype.insertBefore = origInsert
    }
    await screen.findByPlaceholderText('Title')
    await waitFor(() => expect(document.querySelector('[data-save-indicator]')?.textContent).toBe('Saved'))
    return snap
  }

  it.each([390, 1440])('at %i px the region is inserted with no words, then says "Saved"', async (w) => {
    const snap = await openFromLoading(w)
    expect(snap.length).toBeGreaterThan(0)
    expect(snap[0]).toBe('')
  })
})
