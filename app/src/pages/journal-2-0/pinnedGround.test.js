// What stays in place while the rest slides under it (a table's headings, the note's bar) needs a ground, and that ground has to
// be the one it lies on: the page's on a page, the card's on a board. The note's bar was painted in the page's colour, so in every
// theme it stood on a Notebook card as a box; and the Notebook kept 70% of the screen in a lower card, so the card scrolled round
// it and the bar went away with the words.
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, it, expect } from 'vitest'

const J2 = join(globalThis.process.cwd(), 'src/pages/journal-2-0')
const sheets = (d = J2) => readdirSync(d).flatMap((n) => { const f = join(d, n); return statSync(f).isDirectory() ? sheets(f) : f.endsWith('.css') ? [f] : [] })
const bare = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '')
/** Every selector with all it says, wherever it says it: `[selector, declarations]`. */
const rulesOf = (css) => {
  const by = new Map()
  for (const [, sel, body] of bare(css).matchAll(/([^{}]+)\{([^{}]*)\}/g)) { const s = sel.trim().replace(/\s+/g, ' '); by.set(s, `${by.get(s) || ''};${body}`) }
  return [...by]
}
const CARD = /var\(--(?:nb-ground|jb-top|jb-ground|set-card|set-raised)\b/
/** A ground by a name the rule itself gives (`--book-ground: var(--jb-top …)`) is what that name says. */
const spelled = (d, g) => g.replace(/var\((--[\w-]+)\)/g, (all, name) => new RegExp(`(?:^|[;\\s])${name}:([^;]+)`).exec(d)?.[1] || all)
/** The grounds of pinned rules that are not the card's (`transparent` is none, a wash alone is not one). */
const strays = (css) => rulesOf(css).filter(([, d]) => /position:\s*sticky/.test(d)).flatMap(([s, d]) => (d.match(/background(?:-color)?:[^;]+/g) || [])
  .filter((g) => !/:\s*(?:transparent|none)\s*$/.test(g) && !CARD.test(spelled(d, g))).map((g) => `${s} { ${g.trim()} }`))

// These lie in a window (or in the viewer of a file, which has a frame of its own), whose ground is the panel's.
const IN_A_WINDOW = ['components/notebook/library/parts.module.css', 'components/notebook/myTools/myTools.module.css', 'components/notebook/SaveTranscriptPassage.module.css',
  'components/notebook/ScannedTextPanel.module.css', 'components/notebook/styles/StylesManager.module.css', 'components/notebook/widgetBuilder/WidgetBuilderSheet.module.css']

describe('what stays in place on a card is painted in the card', () => {
  const found = Object.fromEntries(sheets().map((f) => [relative(J2, f).replace(/\\/g, '/'), strays(readFileSync(f, 'utf8'))]).filter(([, l]) => l.length))
  it('no pinned piece outside a window has the page\'s ground', () => {
    expect(Object.fromEntries(Object.entries(found).filter(([f]) => !IN_A_WINDOW.includes(f)))).toEqual({})
  })
  it('the list of windows holds nothing that is no longer needed', () => {
    expect(IN_A_WINDOW.filter((f) => !found[f])).toEqual([])
  })
  it('CONTROL: the bar as it was is found; a card\'s ground, a wash over it and none at all are not', () => {
    expect(strays('.chrome { position: sticky; top: 0; background: var(--bg); }')).toEqual(['.chrome { background: var(--bg) }'])
    expect(strays('.a { position: sticky; }\n.a { background: var(--set-panel); }')).toHaveLength(1)
    expect(strays('.a { --own: var(--bg); position: sticky; background: var(--own); }')).toHaveLength(1)
    expect(strays('.a { --own: var(--jb-top, var(--set-card)); position: sticky; background: var(--own); }')).toEqual([])
    expect(strays('.a { position: sticky; background: var(--nb-ground, var(--bg)); } .b { position: sticky; background-color: transparent; } .c { background: var(--bg); }')).toEqual([])
  })
})

describe('on a board the card is the Notebook\'s frame', () => {
  const tab = readFileSync(join(J2, 'tabs/NotebookTab.module.css'), 'utf8'), note = readFileSync(join(J2, 'components/notebook/NoteEditorPage.module.css'), 'utf8')
  const says = (css, sel) => (rulesOf(css).find(([s]) => s === sel) || [])[1] || ''
  it('it is as high as the card, and a short note does not scroll', () => {
    expect(says(tab, ':global([data-jboard-part]) .wrap')).toMatch(/min-height: 0/)
    expect(says(note, ':global([data-jboard-part]) .page')).toMatch(/min-height: 0/)
  })
  it('its ground is the card\'s own top colour, else the card\'s, else the page\'s', () => {
    expect(says(tab, '.wrap')).toMatch(/--nb-ground: var\(--bg\)/)
    expect(says(tab, ':global([data-jboard-part]) .wrap')).toMatch(/--nb-ground: var\(--jb-top, var\(--jb-ground, var\(--bg\)\)\)/)
  })
})

// A pinned row is held BELOW its scroller's padding, and the rows leaving under it showed in that strip: 2px in a card, 14px in one
// whose title a member hid. (In a browser: tools/journal_theme_sweep.py, "through".)
describe('a book\'s headings cover the padding above them', () => {
  const card = readFileSync(join(J2, 'board/Board.module.css'), 'utf8'), book = readFileSync(join(J2, 'components/BookTable.module.css'), 'utf8')
  const says = (css, sel) => (rulesOf(css).find(([s]) => s === sel) || [])[1] || ''
  it('the card says how much there is, in the one place its padding comes from', () => {
    expect(says(card, '.wBody')).toMatch(/--jb-pad-top: 2px;.*padding: var\(--jb-pad-top\) /s)
    expect(says(card, ".w[data-head='off'] .wBody")).toMatch(/--jb-pad-top: 14px/)
    expect(says(card, ".w[data-head='off'] .wBody")).not.toMatch(/padding/)
  })
  it('the headings go up by what they cannot cover, and cover the rest with their own ground', () => {
    const th = says(book, '.table th'), over = says(book, '.table th::before')
    const above = /--book-above: min\((\d+)px, var\(--jb-pad-top, 0px\)\)/.exec(th)?.[1]
    expect(th).toMatch(/top: calc\(var\(--book-above\) - var\(--jb-pad-top, 0px\)\)/)
    expect(over).toMatch(/bottom: 100%; height: var\(--book-above\); background-color: inherit/)
    // 12px of room lie above the headings at rest (the figures end there): the cover stays inside it
    expect(Number(above)).toBeGreaterThan(0)
    expect(Number(above)).toBeLessThan(12)
  })
})
