// Lines at the end of an open note: where they land, that they are one change, and that an empty line for the caret is not saved.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { Editor } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { writeAtEnd } from './endOfNote'
import { HistoryCompleteWatch, historyIsComplete, undoCrossesSwap } from './noteContentGuard'

const P = (text) => ({ type: 'paragraph', ...(text ? { content: [{ type: 'text', text }] } : {}) })
const LIST = { type: 'bulletList', content: [{ type: 'listItem', content: [P('Only longs')] }] }
const HEADING = { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Plan' }] }
let editor, saves
function open(...content) {
  saves = []
  const element = document.body.appendChild(document.createElement('div'))
  // trailingNode: the library's own empty line after a list or a heading would be there before these are asked for one
  editor = new Editor({ element, extensions: [StarterKit.configure({ trailingNode: false }), HistoryCompleteWatch], content: { type: 'doc', content } })
  editor.on('update', ({ transaction }) => { saves.push(undoCrossesSwap(transaction, editor.state) ? 'as another note' : 'as an edit') })
}
const blocks = () => editor.getJSON().content.map((n) => (n.type === 'paragraph' ? n.content?.[0].text ?? '' : n.type))
const caretIn = () => editor.state.selection.$from.parent.textContent

const measured = { rects: Range.prototype.getClientRects, box: Range.prototype.getBoundingClientRect }
beforeAll(() => {
  Range.prototype.getClientRects = () => []
  Range.prototype.getBoundingClientRect = () => ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 })
})
afterAll(() => { Object.assign(Range.prototype, { getClientRects: measured.rects, getBoundingClientRect: measured.box }) })
afterEach(() => { editor.destroy(); document.body.replaceChildren(); vi.restoreAllMocks() })

describe('lines at the end of a note', () => {
  it.each([
    ['after the last line', [P('a')], ['a', 'one', '', 'two']],
    ['in place of an empty last line', [P('a'), P()], ['a', 'one', '', 'two']],
    ['in an empty note, with no blank line over them', [P()], ['one', '', 'two']],
    ['after a list, not in it', [LIST], ['bulletList', 'one', '', 'two']],
    ['after a heading', [HEADING], ['heading', 'one', '', 'two']],
    ['after an empty heading, which stays one', [P('a'), { type: 'heading', attrs: { level: 2 } }], ['a', 'heading', 'one', '', 'two']],
    ['after a divider', [P('a'), { type: 'horizontalRule' }], ['a', 'horizontalRule', 'one', '', 'two']],
  ])('%s', (_where, content, after) => {
    open(...content)
    const before = editor.getJSON()
    writeAtEnd(editor, ['one', '', 'two'])
    expect(blocks()).toEqual(after)
    expect(caretIn()).toBe('two')
    expect(editor.state.selection.$from.parentOffset).toBe(3)
    expect(saves).toEqual(['as an edit'])
    editor.commands.undo()                                                     // one step back, and the note is as it was
    expect(editor.getJSON()).toEqual(before)
    expect(saves).toEqual(['as an edit', 'as an edit'])                        // else an Undo left a "(conflicted copy)"
  })

  it('are the letters that were typed, not markup; a first line that is empty stays', () => {
    open(P())
    writeAtEnd(editor, ['', '<b>NVDA</b> & co', '# not a heading', '- not a list'])
    expect(blocks()).toEqual(['', '<b>NVDA</b> & co', '# not a heading', '- not a list'])
  })
})

describe('without lines', () => {
  it.each([
    ['a line of text', [P('a')], ['a', '']],
    ['a list', [LIST], ['bulletList', '']],
  ])('after %s the caret gets an empty line, and nothing is saved for it', (_what, content, after) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    open(...content)
    writeAtEnd(editor)
    expect(blocks()).toEqual(after)
    expect(caretIn()).toBe('')
    expect(saves).toEqual([])
    expect(historyIsComplete(editor.state)).toBe(true)
    editor.commands.insertContent('Sold half')
    editor.commands.undo()
    expect(saves).toEqual(['as an edit', 'as an edit'])
  })

  it('an empty last line is used as it is', () => {
    open(P('a'), P())
    writeAtEnd(editor)
    expect(blocks()).toEqual(['a', ''])
    expect(caretIn()).toBe('')
    expect(saves).toEqual([])
    expect(editor.can().undo()).toBe(false)
  })
})
