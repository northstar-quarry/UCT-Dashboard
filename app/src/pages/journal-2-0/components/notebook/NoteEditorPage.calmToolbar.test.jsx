// Notebook simplify, Task 4 ("a calmer editor"), through a REAL NoteEditorPage.
//
//   - the format bar is ONE line, the same at every width: B, I, H1, H2, the three lists, link, image, the mic, "Aa",
//     Insert; Undo, Redo and the camera are the touch tier's. Where it does not fit it slides sideways;
//   - "Aa" ("More formatting") holds Font, Size, Text color and highlight, Quote, Code, Attach a file and
//     Divider; it reads as active in a quote or code block;
//   - the header has ONE "AI" button and one AI window: ask this note, ask all notes, writing help;
//   - everything else a note can do is in one "…", in named groups;
//   - the line under the title says the folder, up to three tags and the ticker (no sector, no
//     "N properties", no review state).
//
// ⛔ WHAT jsdom CAN SAY. It applies no stylesheet. "On touch only" is a CSS fact, so the stylesheet is
// read (comments out) and the class that carries it is held to it; the rendered row is then read
// through that class.
import { render, screen, waitFor, fireEvent, within, act } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { SWRConfig } from 'swr'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { TextSelection } from '@tiptap/pm/state'
import { TEXT_COLOR_MENU_LABEL } from './TextColorMenu'
import { __resetNotebookFlags, latchNotebookFlags } from '../../lib/offline/notebookFlags'
import NoteMenuActions from './NoteMenuActions'
import NoteExportControls from './NoteExportControls'
import { EXPORT_FORMATS } from './export/exportFormats'
import { BUILTIN_NOTE_KINDS } from '../../lib/noteKinds'
import { FONT_OPTIONS } from '../../../../utils/fontFamilies'
import { expectSecondView } from '../../lib/testing/menuSecondView.testkit'
import { aiButton, formatButton, formatRow, openAi, optionGroups, pressFormat } from '../../lib/testing/note.testkit'

Range.prototype.getClientRects = () => []
Range.prototype.getBoundingClientRect = () => ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 })

const P = (t) => ({ type: 'paragraph', content: [{ type: 'text', text: t }] })
const baseNote = () => ({
  id: 'n1', title: 'NVDA thesis', subtitle: '', folderId: null, ticker: 'NVDA',
  tags: ['breakout', 'semis', 'ai', 'swing'], heroImageUrl: null, updatedAt: '2026-01-01T00:00:00Z',
  isFavorite: false, bodyJson: { type: 'doc', content: [P('First line.'), P('Second line.')] },
})
let NOTE = baseNote()
let PROPERTIES = []
const AUTH = { user: { id: 'u1' }, isPaid: true }
vi.mock('../../hooks/useJ2Notes', () => ({
  useJ2Note: () => ({ note: NOTE, isLoading: false, error: null, update: vi.fn(async (p) => ({ ...NOTE, ...p })), refresh: vi.fn() }),
  recordNoteOpened: vi.fn(),
  setNoteFavorite: vi.fn(),
}))
vi.mock('../../../../context/AuthContext', () => ({ useAuth: () => AUTH }))
vi.mock('../../hooks/useJ2NoteFolders', () => ({ default: () => ({ folders: [{ id: 'f1', name: 'Semis', parentId: null }] }) }))
vi.mock('../VoiceInputButton', async () => {
  const React = await import('react')
  const Stub = React.forwardRef(function StubMic(_props, ref) {
    React.useImperativeHandle(ref, () => ({ available: true, start: () => true }))
    return <button type="button" aria-label="Start voice input" />
  })
  return { default: Stub }
})

// "Keep live blocks" saves through lane B's client (the journal styles one); mocked at that module's boundary.
const createJournalStyle = vi.fn()
vi.mock('../../lib/journalStyles', async (importOriginal) => ({
  ...(await importOriginal()),
  createJournalStyle: (...a) => createJournalStyle(...a),
  fetchJournalStyles: async () => ({ kinds: BUILTIN_NOTE_KINDS.map((k) => ({ ...k, builtin: true })), styles: [], blockKinds: [] }),
}))
vi.mock('../../lib/exportNote', () => ({ exportNoteAsPng: vi.fn(async () => ({ ok: true })), printNote: vi.fn() }))

const derived = (id, name, value) => ({ id, name, type: 'text', source: 'financial_derived', value })

beforeEach(() => {
  NOTE = baseNote()
  PROPERTIES = []
  AUTH.isPaid = true
  __resetNotebookFlags()
  global.fetch = vi.fn(async (url) => {
    const u = String(url)
    if (u === '/api/j2/notes/n1/properties') return { ok: true, json: async () => ({ properties: PROPERTIES }) }
    if (u === '/api/j2/notes/n1/thesis-summary') return { ok: true, json: async () => ({ evidence: [], changelog: [] }) }
    if (u === '/api/j2/notes/n1/reviews') return { ok: true, json: async () => ({ reviews: [], attention: null }) }
    return { ok: true, json: async () => ({}) }
  })
})
afterEach(() => { __resetNotebookFlags(); vi.clearAllMocks(); vi.restoreAllMocks() })

async function mount({ noteMenu } = {}) {
  const NoteEditorPage = (await import('./NoteEditorPage')).default
  const view = render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <MemoryRouter><NoteEditorPage noteId="n1" onBack={vi.fn()} showBack noteMenu={noteMenu} /></MemoryRouter>
    </SWRConfig>,
  )
  const pm = await waitFor(() => {
    const el = view.container.querySelector('.ProseMirror')
    if (!el?.editor) throw new Error('editor not mounted')
    return el
  })
  const toolbar = screen.getByRole('toolbar', { name: 'Editor toolbar' })
  await within(toolbar).findByRole('button', { name: 'Start voice input' })
  return { view, editor: pm.editor, toolbar }
}

// ── The stylesheet facts the rendered checks below lean on ─────────────────────────────────────────
const CSS = readFileSync(join(process.cwd(),
  'src/pages/journal-2-0/components/notebook/NoteEditorPage.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
/** The bodies of every `@media <query>` block, joined. */
function mediaBlocks(css, query) {
  let out = ''
  const re = /@media([^{]+)\{/g
  let m
  while ((m = re.exec(css))) {
    let depth = 1
    let j = re.lastIndex
    for (; j < css.length && depth > 0; j += 1) {
      if (css[j] === '{') depth += 1
      else if (css[j] === '}') depth -= 1
    }
    if (m[1].replace(/\s+/g, '') === query.replace(/\s+/g, '')) out += css.slice(re.lastIndex, j - 1)
    re.lastIndex = j
  }
  return out
}
function declares(text, selector, prop, value) {
  for (const [, sels, decls] of text.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!sels.split(',').some((s) => s.trim() === selector)) continue
    if (decls.split(';').some((d) => d.split(':')[0]?.trim() === prop && d.split(':').slice(1).join(':').trim() === value)) return true
  }
  return false
}
const TOUCH = mediaBlocks(CSS, '(max-width: 1024px)')
const PHONE = mediaBlocks(CSS, '(max-width: 640px)')

// The one class that takes a control out of the bar on a computer.
const onTouchOnly = (el, root) => {
  for (let n = el; n && n !== root.parentElement; n = n.parentElement) if (/touchTools/.test(n.className || '')) return true
  return false
}
const nameOf = (el) => (el.getAttribute('aria-label') || el.textContent || '').replace(/\s+/g, ' ').trim()
const controlsIn = (root) => [...root.querySelectorAll('button, select, input, textarea, a[href]')]

const ROW = ['Bold', 'Italic', 'Heading 1', 'Heading 2', 'Bulleted list', 'Numbered list', 'Checklist', 'Insert link', 'Insert image',
  'Start voice input', 'More formatting', 'Insert']

describe('the stylesheet carries one line at every width', () => {
  it('the bar never wraps: it slides sideways, and Insert stays at its end', () => {
    expect(declares(CSS, '.toolbarRow', 'display', 'flex')).toBe(true)
    expect(declares(CSS, '.toolbarRow', 'overflow-x', 'auto')).toBe(true)
    expect(CSS).not.toMatch(/\.toolbarRow[^{}]*\{[^}]*flex-wrap/)
    expect(declares(CSS, '.toolbarRow > *', 'flex-shrink', '0')).toBe(true)
    expect(declares(CSS, '.insertBtn', 'position', 'sticky')).toBe(true)
    expect(declares(CSS, '.insertBtn', 'right', '0')).toBe(true)
  })
  it('Undo, Redo and the camera show on the touch tier only; nothing else of the bar is hidden at any width', () => {
    expect(TOUCH.length, 'non-vacuity: a touch block exists').toBeGreaterThan(200)
    for (const s of ['.toolGroup.touchTools', '.toolBtn.touchTools']) {
      expect(declares(CSS, s, 'display', 'none')).toBe(true)
      expect(declares(TOUCH, s, 'display', 'inline-flex')).toBe(true)
    }
    const hidden = [...CSS.matchAll(/([^{}]+)\{[^{}]*display:\s*none/g)].flatMap((m) => m[1].split(',').map((s) => s.trim()))
      .filter((s) => /tool|insertBtn|farTools/i.test(s))
    expect(hidden).toEqual(['.toolbarRow::-webkit-scrollbar', '.toolGroup.touchTools', '.toolBtn.touchTools'])
  })
  it('the header is the same at every width but for the way back, which a phone has in its corner', () => {
    expect(declares(PHONE, '.backBtn', 'display', 'none')).toBe(true)
    expect(CSS).not.toMatch(/\.(headerControls|aiGroup|shareSlot)[^{}]*\{[^}]*display:\s*none/)
  })
  it('CONTROL: the checker can fail', () => {
    expect(declares('.x { display: none; }', '.touchTools', 'display', 'none')).toBe(false)
    expect(mediaBlocks('@media (max-width: 640px) { .a { b: c } }', '(max-width: 1024px)')).toBe('')
  })
})

describe('the format bar', () => {
  it('is exactly B, I, H1, H2, the lists, link, image, the mic, "Aa", Insert, in that order', async () => {
    const { toolbar } = await mount()
    expect(controlsIn(toolbar).filter((el) => !onTouchOnly(el, toolbar)).map(nameOf)).toEqual(ROW)
  }, 60000)

  it('the touch tier has the same line with Undo and Redo before it and the camera beside the picture', async () => {
    const { toolbar } = await mount()
    const image = ROW.indexOf('Insert image') + 1
    expect(controlsIn(toolbar).map(nameOf)).toEqual(
      ['Undo', 'Redo', ...ROW.slice(0, image), 'Scan a document with the camera', ...ROW.slice(image)])
  }, 60000)

  it('every tool is a button with a name and a tooltip, never a list of the browser\'s own', async () => {
    const { toolbar } = await mount()
    for (const el of controlsIn(toolbar).filter((b) => nameOf(b) !== 'Start voice input')) {
      expect(el.tagName, nameOf(el)).toBe('BUTTON')
      expect(nameOf(el), el.outerHTML).not.toBe('')
      expect(el.title, nameOf(el)).not.toBe('')
    }
  }, 60000)

  it('there is one "Aa", and it opens a menu', async () => {
    const { toolbar } = await mount()
    expect(formatButton(within(toolbar))).toHaveAttribute('aria-haspopup', 'menu')
    expect([...toolbar.querySelectorAll('button')].filter((b) => b.textContent.trim() === 'Aa')).toHaveLength(1)
    expect(within(toolbar).queryByRole('button', { name: 'Format' })).toBeNull()
  }, 60000)

  it('Insert is the last button and opens the panel of everything a note can hold', async () => {
    const { toolbar } = await mount()
    const insert = controlsIn(toolbar).at(-1)
    expect(nameOf(insert)).toBe('Insert')
    fireEvent.click(insert)
    expect(await screen.findByRole('dialog', { name: 'Insert into this note' })).toBeTruthy()
  }, 60000)
})

describe('"Aa" (More formatting)', () => {
  const aa = () => screen.getByRole('button', { name: 'More formatting' })
  const open = () => { fireEvent.click(aa()); return screen.getByRole('menu', { name: 'More formatting' }) }
  const selectAll = (editor) => act(() => {
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 1, editor.state.doc.content.size - 1)))
  })

  it('holds Font, Size, Text color and highlight, Quote, Code, Attach a file and Divider, in that order', async () => {
    await mount()
    const menu = open()
    expect(within(menu).getAllByRole('menuitem').map((el) => el.textContent.trim())).toEqual(
      ['Font', 'Size', TEXT_COLOR_MENU_LABEL, 'Quote', 'Code', 'Attach a file', 'Divider'])
    expect(document.activeElement).toBe(within(menu).getAllByRole('menuitem')[0])
  }, 60000)

  it('Escape closes it and puts focus back on "Aa"', async () => {
    await mount()
    const menu = open()
    fireEvent.keyDown(menu, { key: 'Escape' })
    expect(screen.queryByRole('menu', { name: 'More formatting' })).toBeNull()
    expect(document.activeElement).toBe(aa())
  }, 60000)

  it('Quote, Code and Divider run the editor\'s commands; a second press of Quote or Code takes it off again', async () => {
    const { editor } = await mount()
    pressFormat('Quote')
    expect(editor.isActive('blockquote')).toBe(true)
    pressFormat('Quote')
    expect(editor.isActive('blockquote')).toBe(false)
    pressFormat('Code')
    expect(editor.isActive('codeBlock')).toBe(true)
    pressFormat('Code')
    expect(editor.isActive('codeBlock')).toBe(false)
    const rules = () => editor.getJSON().content.filter((n) => n.type === 'horizontalRule').length
    expect(rules()).toBe(0)
    pressFormat('Divider')
    expect(rules()).toBe(1)
  }, 60000)

  it('Font and Size open their list in the menu; a pick sets it, and Back returns to the first view', async () => {
    const { editor } = await mount()
    selectAll(editor)
    fireEvent.click(within(open()).getByRole('menuitem', { name: 'Font' }))
    let menu = screen.getByRole('menu', { name: 'More formatting' })
    // Simplify pass 2: the second view is the engine's now (MenuRows `children`): focus goes to its first CHOICE, and
    // "Back" is named for the menu it goes back to.
    await waitFor(() => expect(document.activeElement).toBe(within(menu).getAllByRole('menuitemradio')[0]))
    expect(within(menu).getByRole('menuitem', { name: 'Back to More formatting' })).toBeTruthy()
    fireEvent.click(within(menu).getByRole('menuitemradio', { name: 'Georgia' }))
    expect(editor.getAttributes('textStyle').fontFamily).toBe('Georgia, serif')
    expect(screen.queryByRole('menu', { name: 'More formatting' })).toBeNull()
    selectAll(editor)
    fireEvent.click(within(open()).getByRole('menuitem', { name: 'Size' }))
    menu = screen.getByRole('menu', { name: 'More formatting' })
    expect(within(menu).getByRole('menuitemradio', { name: 'Default' })).toHaveAttribute('aria-checked', 'true')
    fireEvent.click(within(menu).getByRole('menuitemradio', { name: '24' }))
    expect(editor.getAttributes('textStyle').fontSize).toBe('24px')
    fireEvent.click(within(open()).getByRole('menuitem', { name: 'Size' }))
    menu = screen.getByRole('menu', { name: 'More formatting' })
    expect(within(menu).getByRole('menuitemradio', { name: '24' })).toHaveAttribute('aria-checked', 'true')
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Back to More formatting' }))
    expect(within(screen.getByRole('menu', { name: 'More formatting' })).getByRole('menuitem', { name: 'Size' })).toBeTruthy()
  }, 60000)

  // Simplify pass 2 (Review focus 5): the shared second-view contract, on the editor's own "Aa".
  it('Font meets the shared second-view contract: Back, Left and Escape return to Font; a second Escape closes', async () => {
    await mount()
    await expectSecondView({
      openMenu: open, parentRowName: 'Font', childRowNames: FONT_OPTIONS.map((o) => o.label), trigger: aa,
    })
  }, 60000)

  // Follow-up B, item 3b: the kit runs over Size as well.
  it('Size meets the shared second-view contract too', async () => {
    await mount()
    fireEvent.click(formatRow('Size'))
    const sizes = within(screen.getByRole('menu', { name: 'More formatting' })).getAllByRole('menuitemradio').map((el) => el.textContent.trim())
    expect(sizes[0]).toBe('Default')
    expect(sizes.length, 'non-vacuity: the menu offers sizes').toBeGreaterThan(5)
    expect(sizes.slice(1).every((s) => /^\d+$/.test(s))).toBe(true)
    fireEvent.keyDown(document.activeElement, { key: 'Escape' })
    fireEvent.keyDown(document.activeElement, { key: 'Escape' })
    expect(screen.queryByRole('menu', { name: 'More formatting' })).toBeNull()
    await expectSecondView({ openMenu: open, parentRowName: 'Size', childRowNames: sizes, trigger: aa })
  }, 60000)

  it('Attach a file presses the page\'s attachment input', async () => {
    await mount()
    const pressed = []
    vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(function click() { pressed.push(this) })
    pressFormat('Attach a file')
    expect(pressed).toEqual([screen.getByLabelText('Upload file attachment')])
  }, 60000)

  it('Text color and highlight opens the picker by "Aa"; Escape there returns focus to "Aa"', async () => {
    await mount()
    fireEvent.click(within(open()).getByRole('menuitem', { name: TEXT_COLOR_MENU_LABEL }))
    const picker = await screen.findByRole('group', { name: TEXT_COLOR_MENU_LABEL })
    expect(aa().parentElement.contains(picker)).toBe(true)
    fireEvent.keyDown(picker, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('group', { name: TEXT_COLOR_MENU_LABEL })).toBeNull())
    expect(document.activeElement).toBe(aa())
  }, 60000)

  it('reads as active while the caret is in a quote or a code block, and not otherwise', async () => {
    const { editor } = await mount()
    expect(aa()).not.toHaveAttribute('data-active')
    act(() => { editor.chain().focus().toggleBlockquote().run() })
    await waitFor(() => expect(aa()).toHaveAttribute('data-active', 'true'))
    expect(aa().className).toMatch(/toolBtnActive/)
    act(() => { editor.chain().focus().toggleBlockquote().run() })
    await waitFor(() => expect(aa()).not.toHaveAttribute('data-active'))
    act(() => { editor.chain().focus().toggleCodeBlock().run() })
    await waitFor(() => expect(aa()).toHaveAttribute('data-active', 'true'))
  }, 60000)

  it('the keyboard shortcuts still format with the buttons folded (Mod-B, Mod-I, Mod-Shift-H)', async () => {
    const { editor } = await mount()
    selectAll(editor)
    const key = (k, extra = {}) => fireEvent.keyDown(editor.view.dom, { key: k, ctrlKey: true, ...extra })
    // keyCode too: ProseMirror's keymap reads the BASE key from it when Shift changes `key` ('H' for h).
    key('b', { keyCode: 66 })
    expect(editor.isActive('bold')).toBe(true)
    key('i', { keyCode: 73 })
    expect(editor.isActive('italic')).toBe(true)
    key('H', { shiftKey: true, keyCode: 72 })
    expect(editor.isActive('highlight')).toBe(true)
  }, 60000)
})

describe('the header\'s AI control', () => {
  const header = () => document.querySelector('[data-note-header]')

  it('with writing help: ONE "AI" button, one window of three parts, each saying what it reads', async () => {
    latchNotebookFlags({ notebook_writing_help_enabled: true })
    await mount()
    const ai = aiButton(within(header()))
    expect(ai).toHaveAttribute('aria-haspopup', 'dialog')
    expect(ai).toHaveAttribute('aria-expanded', 'false')
    expect(ai.closest('[data-header-control]')).toHaveAttribute('data-header-control', 'ai')
    for (const gone of ['Ask about this note', 'Writing help']) expect(screen.queryByRole('button', { name: gone })).toBeNull()

    const win = await openAi('Ask this note')
    expect(ai).toHaveAttribute('aria-expanded', 'true')
    const tabs = within(win).getAllByRole('tab')
    expect(tabs.map((el) => el.textContent)).toEqual(['Ask this note', 'Ask all notes', 'Writing help'])
    expect(within(win).getByTestId('ai-reads')).toHaveTextContent('Reads this note only.')
    // Go-live wave 1 (C5): the walkthroughs point at the button, and at the tab once the window is open.
    expect(ai).toHaveAttribute('data-tour', 'note-ai')
    expect(ai.closest('[data-tour="writing-help"]')).not.toBeNull()
    expect(tabs[2]).toHaveAttribute('data-tour', 'writing-help-menu')

    await openAi('Ask all notes')
    expect(within(win).getByTestId('ai-reads')).toHaveTextContent('Reads all your notes, their files and your saved passages.')
    await openAi('Writing help')
    expect(within(win).getByRole('tabpanel', { name: 'Writing help' })).toBeTruthy()
    expect(within(win).queryByRole('textbox', { name: /Your question about/ })).toBeNull()
    fireEvent.click(within(win).getByRole('button', { name: 'Close AI' }))
    await waitFor(() => expect(document.activeElement).toBe(ai))
    expect(screen.queryByRole('dialog', { name: 'AI' })).toBeNull()
  }, 60000)

  it('opens with the cursor in the question field, and keeps what was typed while it is closed and across its parts', async () => {
    latchNotebookFlags({ notebook_writing_help_enabled: true })
    await mount()
    const win = await openAi('Ask this note')
    const field = within(win).getByRole('textbox', { name: /Your question about/ })
    await waitFor(() => expect(document.activeElement).toBe(field))
    fireEvent.change(field, { target: { value: 'What was my stop?' } })
    await openAi('Writing help')
    await openAi('Ask this note')
    expect(within(win).getByRole('textbox', { name: /Your question about/ })).toHaveValue('What was my stop?')
    fireEvent.click(aiButton())
    expect(screen.queryByRole('dialog', { name: 'AI' })).toBeNull()
    const again = await openAi('Ask this note')
    expect(within(again).getByRole('textbox', { name: /Your question about/ })).toHaveValue('What was my stop?')
  }, 60000)

  it('Escape closes the AI window and returns focus to "AI"', async () => {
    latchNotebookFlags({ notebook_writing_help_enabled: true })
    await mount()
    const win = await openAi('Ask this note')
    fireEvent.keyDown(within(win).getByRole('textbox', { name: /Your question about/ }), { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'AI' })).toBeNull()
    await waitFor(() => expect(document.activeElement).toBe(aiButton()))
  }, 60000)

  it('without writing help for this member the same button opens the two ways to ask', async () => {
    await mount()
    const win = await openAi('Ask this note')
    expect(within(win).getAllByRole('tab').map((el) => el.textContent)).toEqual(['Ask this note', 'Ask all notes'])
    expect(document.querySelector('[data-tour="writing-help"], [data-tour="writing-help-menu"]')).toBeNull()
  }, 60000)
})

describe('the line under the title', () => {
  const summary = () => document.querySelector('[data-note-details-summary]')

  it('says up to three tags and the ticker; no sector, no property count, no review state', async () => {
    PROPERTIES = [derived('builtin:ticker', 'Ticker', 'NVDA'), derived('builtin:sector', 'Sector', 'Technology'),
      derived('builtin:industry', 'Industry', 'Semiconductors')]
    NOTE = { ...baseNote(), propertiesJson: { 'builtin:note_kind': 'thesis' } }
    const { view } = await mount()
    await waitFor(() => expect(summary()?.textContent).toContain('NVDA'))
    // let the properties and the review history answer: what they would have added must still be absent
    await waitFor(() => expect(global.fetch.mock.calls.map(([u]) => String(u))).toContain('/api/j2/notes/n1/properties'))
    await act(async () => { await new Promise((r) => setTimeout(r, 30)) })
    const parts = [...summary().querySelectorAll('[class*="item"]')].map((el) => el.textContent)
    expect(parts).toEqual(['#breakout', '#semis', '#ai', '+1', 'NVDA'])
    expect(summary().textContent).not.toMatch(/Technology|propert|review/i)
    // the folder and the Details toggle are on the same line
    const line = view.container.querySelector('[data-note-details-line]')
    expect(within(line).getByRole('button', { name: 'Folder: Unfiled' })).toBeTruthy()
    expect(within(line).getByRole('button', { name: /^details$/i })).toBeTruthy()
  }, 60000)
})

describe('the note\'s options', () => {
  it('is one list in named groups, and Move to Trash stands last and apart', async () => {
    latchNotebookFlags({ notebook_journal_styles_enabled: true })
    await mount({
      noteMenu: (note, api) => <NoteMenuActions note={note} onChanged={api.refresh} onOpenBeside={vi.fn()} />,
    })
    await waitFor(() => expect(optionGroups()[0].rows).toContain('Make this a thesis'))
    const groups = optionGroups()
    expect(groups.map((g) => g.name)).toEqual(['This note', 'Share and export', 'Tools'])
    expect(groups[0].rows).toEqual(['Add to favorites', 'Duplicate note', 'Make this a thesis', 'Lock', 'Archive', 'Open a note beside…'])
    expect(groups[1].rows).toEqual(['Export', 'Save as template'])
    expect(groups[2].rows).toEqual(['Find in noteCtrl+F', 'Outline', 'Version history'])
    const panel = screen.getByRole('group', { name: 'Options for this note' })
    const all = within(panel).getAllByRole('button')
    expect(all).toHaveLength(groups.flatMap((g) => g.rows).length + 1)
    expect(all.at(-1).textContent).toBe('Move to Trash')
    expect(all.at(-1).className).toMatch(/danger/)
  }, 60000)
})

describe('Export holds the picture and Print, above the file formats', () => {
  const trigger = () => screen.getByRole('button', { name: /^export/i })

  it('no picture or Print beside Export; the menu opens on them, then the four formats', () => {
    render(<NoteExportControls noteId="n1" title="Plan" columnRef={{ current: null }} onMessage={() => {}} />)
    expect(screen.getAllByRole('button')).toEqual([trigger()])
    fireEvent.click(trigger())
    const items = within(screen.getByRole('menu', { name: 'Export this note as' })).getAllByRole('menuitem')
    expect(items.map((i) => i.getAttribute('aria-label'))).toEqual(['Picture (PNG)', 'Print or PDF', ...EXPORT_FORMATS.map((f) => f.menuLabel)])
    expect(document.activeElement).toBe(items[0])
  })
})

describe('ONE "Save as template": plain by default, or keep live blocks', () => {
  const NOTE_FOR_MENU = { id: 'n1', title: 'NVDA plan', kindId: 'trade_plan' }
  const renderMenu = () => render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <NoteMenuActions note={NOTE_FOR_MENU} onBeforeTemplate={async () => true} />
    </SWRConfig>,
  )
  beforeEach(() => {
    createJournalStyle.mockReset()
    createJournalStyle.mockImplementation(async (body) => ({ style: { id: 's9', name: body.name }, leftOut: [] }))
  })

  it('one entry; it opens on the plain choice and saves a plain template', async () => {
    latchNotebookFlags({ notebook_journal_styles_enabled: true })
    global.fetch = vi.fn(async (url, init) => ({
      ok: true, status: 200, json: async () => ({ template: { id: 't9', name: JSON.parse(init.body).name } }),
    }))
    renderMenu()
    expect(screen.getAllByRole('button', { name: /Save as template/ })).toHaveLength(1)
    expect(screen.queryByRole('button', { name: 'Save as template with blocks' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Save as template' }))
    expect(screen.getByRole('checkbox', { name: 'Keep live blocks' })).not.toBeChecked()
    expect(screen.queryByRole('button', { name: /^Note type/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Save template' }))
    expect(await screen.findByText(/Saved “NVDA plan” as a template/)).toBeInTheDocument()
    expect(global.fetch.mock.calls.map(([u]) => String(u))).toContain('/api/j2/note-templates')
    expect(createJournalStyle).not.toHaveBeenCalled()
  })

  it('"Keep live blocks" saves through the blocks path, and says so after the form closes', async () => {
    latchNotebookFlags({ notebook_journal_styles_enabled: true })
    renderMenu()
    fireEvent.click(screen.getByRole('button', { name: 'Save as template' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Keep live blocks' }))
    expect(await screen.findByRole('button', { name: /^Note type/ }, { timeout: 10000 })).toBeTruthy()
    expect(screen.getByRole('checkbox', { name: 'Keep live blocks' })).toBeChecked()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save template' })).not.toBeDisabled())
    fireEvent.click(screen.getByRole('button', { name: 'Save template' }))
    expect(await screen.findByText('Saved as the template “NVDA plan”.')).toBeInTheDocument()
    expect(createJournalStyle).toHaveBeenCalledWith({ fromNoteId: 'n1', name: 'NVDA plan' }, { via: 'from_note' })
    expect(screen.queryByRole('textbox', { name: 'Template name' })).toBeNull()
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Save as template' })))
  })

  it('with journal styles off there is no choice: the plain form, as before', () => {
    renderMenu()
    fireEvent.click(screen.getByRole('button', { name: 'Save as template' }))
    expect(screen.getByRole('textbox', { name: 'Template name' })).toHaveValue('NVDA plan')
    expect(screen.queryByRole('checkbox', { name: 'Keep live blocks' })).toBeNull()
  })
})

// Preview fix round 1 (found walking the built branch in Chromium at 1920 x 945). jsdom lays nothing out, so each
// layout fix is held where it lives -- the rule in the stylesheet and the class or nesting it needs in the DOM. The
// browser walk is the verdict.
const sheet = (name) => readFileSync(join(process.cwd(), 'src/pages/journal-2-0/components/notebook', name), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')

describe('preview fix round 1: the layout the browser walk found wrong', () => {
  it('item 1: the colour picker sizes to its swatch rows, not to the button it hangs from', () => {
    expect(declares(sheet('TextColorMenu.module.css'), '.popover', 'width', 'max-content')).toBe(true)
  })

  it('item 5: the "Aa" menu is placed against the window, so the sliding bar never cuts it off', async () => {
    const css = sheet('NoteFormatMenu.module.css')
    expect(declares(css, '.anchor > .placed', 'position', 'fixed')).toBe(true)
    expect(declares(css, '.anchor > .placed', 'right', 'auto')).toBe(true)
    // It is measured as it opens: a transition, however short, would have it measured on its way.
    expect(declares(css, '.anchor > .placed', 'transition', 'none')).toBe(true)
    await mount()
    fireEvent.click(formatButton())
    const menu = screen.getByRole('menu', { name: 'More formatting' })
    expect(menu.className).toMatch(/placed/)
    expect(menu.parentElement.className).toMatch(/anchor/)
    expect(menu.style.top).not.toBe('')
    expect(menu.style.left).not.toBe('')
  }, 60000)

  it('item 2: on a computer the AI window hangs from the AI button, below the header row', async () => {
    expect(declares(CSS, '.aiGroup', 'position', 'relative')).toBe(true)
    expect(declares(sheet('AskPanel.module.css'), '.panel', 'position', 'absolute')).toBe(true)
    await mount()
    const win = await openAi('Ask this note')
    const group = win.parentElement
    expect(group.getAttribute('data-header-control')).toBe('ai')
    expect(group.className).toMatch(/aiGroup/)
    expect(group.firstElementChild.contains(aiButton())).toBe(true)
  }, 60000)

  it('item 3: the header\'s buttons centre their icon and word in one row', async () => {
    expect(declares(CSS, '.chromeBtn', 'display', 'inline-flex')).toBe(true)
    expect(declares(CSS, '.chromeBtn', 'align-items', 'center')).toBe(true)
    await mount()
    const ai = aiButton(within(document.querySelector('[data-note-header]')))
    expect(ai.className).toMatch(/chromeBtn/)
    // no icon nudged by hand any more (the inline vertical-align that left the word low)
    for (const svg of ai.querySelectorAll('svg')) expect(svg.style.verticalAlign).toBe('')
  }, 60000)
})
