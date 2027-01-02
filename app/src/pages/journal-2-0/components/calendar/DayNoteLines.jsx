import PrivateDollars from '../../../../components/a11y/PrivateDollars'

const MORE = 'The rest of this note is in the Notebook.'
const NO_TEXT = 'A chart or another part without text. Open the note to see it.'

/** Lines of a day's note, to read: `{kind, text}` as the server gives them (GET /api/j2/notes/daily?full=1). They look as they do in the
 *  editor on this page (DayNote.module.css), so a press on "Write" changes what can be done with them, not where they stand.
 *  What they say is on the page without a press, so privacy mode hides their amounts. */
export default function DayNoteLines({ lines }) {
  return lines.map((l, i) => {
    const text = <PrivateDollars text={l.text} />
    if (l.kind === 'heading') return <h3 key={i} data-level={l.level}>{text}</h3>
    if (l.kind === 'rule') return <hr key={i} />
    if (l.kind === 'image') return <img key={i} src={l.src} alt={l.text || 'A picture in this note'} width={l.width} data-align={l.align} loading="lazy" />
    if (l.kind === 'task') return <p key={i} data-kind="task" data-done={l.done ? '' : undefined}><span className="sr-only">{l.done ? 'Done:' : 'To do:'} </span>{text}</p>
    if (l.kind === 'item') return <p key={i} data-kind="item">{l.n ? <span data-number="">{l.n}.</span> : <span data-dot="" aria-hidden="true" />}{text}</p>
    if (l.kind === 'block') return <p key={i} data-kind="block">{l.text ? text : NO_TEXT}</p>
    if (l.kind === 'more') return <p key={i} data-kind="block">{MORE}</p>
    return <p key={i}>{text}</p>
  })
}
