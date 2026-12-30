// @vitest-environment node
// Go-live wave 1 (D1): on a phone, an open note's options (NoteMoreMenu, `position: fixed; z-index: 60`) must cover
// the in-note folders button and the back chevron (NotebookTab.module.css, `z-index: 41`). Measured at 390 wide, the
// folders button once painted over the options' rows.
//
// The cause: `.chrome` (the editor's header and toolbar) is a FLEX ITEM of `.page`, and a flex item with a z-index makes
// a stacking context, so every layer inside it -- the options' 60 included -- was painted inside a z 40 context, under
// the buttons' 41 outside it. On a phone the chrome has no box at all (`display: contents`): the header is laid out in
// the page itself, and the format bar is the sticky one. jsdom does no painting, so this reads the stylesheets.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseRules, declarations } from '../../a11y/cssAudit'

const HERE = join(process.cwd(), 'src', 'pages', 'journal-2-0')
const read = (rel) => readFileSync(join(HERE, rel), 'utf8')

/** The bodies of every `@media <query> { ... }` block, brace-matched. */
function mediaBodies(css, query) {
  const out = []
  let at = css.indexOf(`@media ${query}`)
  while (at >= 0) {
    const open = css.indexOf('{', at)
    let depth = 0
    let i = open
    for (; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1
      else if (css[i] === '}') { depth -= 1; if (depth === 0) break }
    }
    out.push(css.slice(open + 1, i))
    at = css.indexOf(`@media ${query}`, i)
  }
  return out
}
const props = (rule) => Object.fromEntries(declarations(rule).map((d) => [d.prop, d.value]))
const rulesFor = (css, selector) => parseRules(css).filter((r) => r.selector === selector).map(props)

const EDITOR = read('components/notebook/NoteEditorPage.module.css')

describe('the phone note: the open More panel covers the folders button and the back chevron', () => {
  it('on a phone the chrome has no box, so it makes no layer of its own', () => {
    const phone = mediaBodies(EDITOR, '(max-width: 640px)').join('\n')
    const chrome = rulesFor(phone, '.chrome')
    expect(chrome.length, 'non-vacuity: the phone block has a .chrome rule').toBeGreaterThan(0)
    expect(chrome.at(-1)).toMatchObject({ display: 'contents' })
  })

  it('nor does the header, which holds the options; the format bar is the one that sticks', () => {
    for (const css of [EDITOR, mediaBodies(EDITOR, '(max-width: 640px)').join('\n')]) {
      for (const p of rulesFor(css, '.header')) {
        for (const makesALayer of ['z-index', 'transform', 'filter', 'opacity', 'isolation', 'will-change', 'position']) expect(p[makesALayer], makesALayer).toBeUndefined()
      }
    }
    const bar = rulesFor(mediaBodies(EDITOR, '(max-width: 640px)').join('\n'), '.toolbarRow')[0]
    expect(bar).toMatchObject({ position: 'sticky', top: '0' })
    const panel = rulesFor(read('components/notebook/NoteMoreMenu.module.css'), '.panel')[0]
    expect(Number(panel['z-index']), 'the options lie over the bar too').toBeGreaterThan(Number(bar['z-index']))
  })

  it('the base chrome keeps its sticky layer (desktop and tablet are unchanged)', () => {
    const base = rulesFor(EDITOR, '.chrome')[0]
    expect(base).toMatchObject({ position: 'sticky', 'z-index': '40' })
  })

  it('the panel\'s layer is above the buttons\' (60 > 41), so with no context between them it wins', () => {
    const panel = rulesFor(read('components/notebook/NoteMoreMenu.module.css'), '.panel')[0]
    const tab = read('tabs/NotebookTab.module.css')
    const folders = rulesFor(mediaBodies(tab, '(max-width: 640px)').join('\n'), '.wrap[data-note-open] > .noteFoldersBtn')[0]
    const back = rulesFor(mediaBodies(tab, '(max-width: 640px)').join('\n'), '.phoneBack')[0]
    expect(Number(panel['z-index'])).toBeGreaterThan(Number(folders['z-index']))
    expect(Number(panel['z-index'])).toBeGreaterThan(Number(back['z-index']))
  })

  it('CONTROL: the check sees a phone chrome that keeps its box', () => {
    const css = '@media (max-width: 640px) {\n  .chrome { position: static; z-index: 40; }\n}'
    expect(rulesFor(mediaBodies(css, '(max-width: 640px)').join('\n'), '.chrome').at(-1).display).toBeUndefined()
  })
})
