/**
 * Lines at the end of an open note, as one change (so one undo), with the caret after them (`focus`). An empty last line is written in, not left
 * behind.
 *
 * Without lines it only sees to an empty last line for the caret: the first word then starts a line of its own instead of running on
 * from the last one. Nothing is saved for that alone.
 *
 * ⛔ Every step goes into the editor's history, and none replaces the whole text, not even in an empty note. After a change that is not
 * in it, or one that replaces everything, an Undo leaves a "(conflicted copy)" of the note (lib/noteContentGuard.js, undoCrossesSwap).
 */
export function writeAtEnd(editor, lines = [], focus = true) {
  const { schema, doc } = editor.state
  const last = doc.lastChild
  const inLast = last?.type.name === 'paragraph' && !last.content.size
  const below = inLast ? lines.slice(1) : lines.length ? lines : ['']
  const chain = editor.chain().command(({ tr }) => {
    if (inLast && lines[0]) tr.insert(doc.content.size - 1, schema.text(lines[0]))
    if (below.length) tr.insert(tr.doc.content.size, below.map((text) => schema.nodes.paragraph.create(null, text ? schema.text(text) : null)))
    if (!lines.length) tr.setMeta('preventUpdate', true)
    return true
  })
  ;(focus ? chain.focus('end') : chain).run()
}
