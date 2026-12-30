// Tier 4 fix round 2 (the live scorecard, "field borders under 3:1"):
//   - the folder under the title measured 1:1: a native select with a transparent border. It is the app's own menu
//     button now (ChoiceMenu): a name, the folder in words and a drawn chevron, no field to have an edge.
//   - the note title input is borderless BY DESIGN (Notion's pattern): an exemption, recorded in the Tier 4 report.
//   - the card "Select" checkbox read borderRatio None: a MEASUREMENT ARTEFACT. Its element border is 0 on purpose and
//     the visible 1.5 px --field-edge box is drawn in ::before (the 16 px square stays 16 px inside a 24 / 44 px hit
//     area); the scorecard reads the element's own border. Railed here so neither half can drift.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const read = (rel) => readFileSync(join(process.cwd(), 'src', rel), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const body = (css, sel) => {
  const esc = sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  // every rule for the selector, in source order (a touch-tier rule may come first)
  const all = [...css.matchAll(new RegExp(`(?:^|[}\\s])${esc}\\s*\\{([^}]*)\\}`, 'g'))].map((m) => m[1])
  return all.length ? all.join(';') : null
}
const decl = (b, prop) => { const m = new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+)`).exec(b || ''); return m ? m[1].trim() : null }

describe('Notebook field edges', () => {
  const EDITOR = read('pages/journal-2-0/components/notebook/NoteEditorPage.module.css')
  const TAB = read('pages/journal-2-0/tabs/NotebookTab.module.css')

  // Final polish (WebKit at 390 px, production): with a border set, Safari drew its native LIGHT select -- a white box
  // with grey "Unfiled". There is no native select left in the open note for a browser to draw its own way.
  it('the folder under the title is the app\'s own menu, named, with its chevron and words that read', () => {
    const src = (rel) => readFileSync(join(process.cwd(), 'src', rel), 'utf8')
    const jsx = src('pages/journal-2-0/components/notebook/NoteEditorPage.jsx')
    const at = jsx.indexOf('data-note-folder=""')
    expect(at).toBeGreaterThan(0)
    const part = jsx.slice(at, jsx.indexOf('</span>', at))
    expect(part).toMatch(/<ChoiceMenu ariaLabel="Folder"/)
    expect(part).toMatch(/btnClassName=\{styles\.folderPick\}/)
    expect(jsx).not.toMatch(/<select\b/)
    expect(src('components/chart/ChoiceMenu.jsx')).toMatch(/<svg className=\{styles\.caret\}/)
    const b = body(EDITOR, '.folderPick,\n.folderPick:hover')
    expect(decl(b, 'color')).toBe('var(--set-dim)')
    expect(decl(b, 'opacity')).toBeNull()
    expect(EDITOR).toMatch(/\.folderPick:hover \{ color: var\(--set-bright\); \}/)
  })

  // Final polish: the floating "+" covered the last chart's corner in a note on a phone. The column scrolls clear of it
  // by the list's 96 px.
  it('on a phone the editor column keeps 96 px of room under its content for the floating "+"', () => {
    const phone = [...EDITOR.matchAll(/@media \(max-width: 640px\)\s*\{([\s\S]*?)\n\}/g)].map((m) => m[1]).join('\n')
    // 2 x --space-3xl (48) = the list's 96 px, on the spacing scale
    expect(phone).toMatch(/\.column\s*\{\s*padding-bottom:\s*calc\(2 \* var\(--space-3xl\) \+ env\(safe-area-inset-bottom, 0px\)\);\s*\}/)
  })

  // One tick box for the whole Journal (components/window.module.css). A second drawing in the Notebook's own sheet put a
  // border inside that ring: a box with a double edge.
  it('the tick box draws its 1.5 px field edge in ::before (the element border is 0 on purpose), and only once', () => {
    const SHARED = read('pages/journal-2-0/components/window.module.css')
    const BOX = `:global(:where(:is(html[data-journal-page], [data-journal-window]) input[type='checkbox']))`
    expect(decl(body(SHARED, BOX), 'border')).toBe('0')
    expect(decl(body(SHARED, `${BOX}::before`), 'box-shadow')).toBe('inset 0 0 0 1.5px var(--field-edge)')
    expect(TAB).not.toMatch(/input\[type=["']?checkbox["']?\]\)?::(?:before|after)/)
  })
})
