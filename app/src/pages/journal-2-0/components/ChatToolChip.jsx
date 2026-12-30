/**
 * What Compass did for an answer, by name: what it looked at, and what it changed or did not change after asking. Under
 * the names, what the open one said (compass/Found.jsx) or what became of the change.
 *
 * Props:
 *   calls: [{ id, name, args, status, preview? }]     // status 'confirmed' or 'cancelled' once a change was answered
 *   results: { [tool_call_id]: { tool_call_id, result } }
 */
import { useEffect, useId, useRef, useState } from 'react'
import UIcon from '../../../components/ui/UIcon'
import { renderInline } from '../lib/coachMarkdown'
import Found from './compass/Found'
import { inWords } from './compass/foundWords'
import toolWords, { changed, CHANGES, toolIcon } from './compass/toolWords'
import styles from './CoachWriting.module.css'

/** What was done in one sentence; where nothing was, what it had asked for and why it stayed as it was. */
function Outcome({ call, result }) {
  if (changed(call, result) === 'yes') return <p className={styles.said}>{renderInline(inWords(result.summary || 'It is done.'))}</p>
  return (
    <>
      {call.preview?.narration && <p className={styles.said}>{renderInline(call.preview.narration)}</p>}
      <p className={styles.said}>{result.cancelled ? 'You said not now.' : 'It could not be saved.'}</p>
    </>
  )
}

export default function ChatToolChips({ calls, results = {} }) {
  const [open, setOpen] = useState(null)
  const id = useId()
  // Under the last answer it opens below the edge of the chat. It comes into sight, and what was pressed stays there.
  const shown = useRef(null)
  useEffect(() => {
    const it = open && shown.current
    if (it) for (const el of [it, it.parentElement.querySelector('[aria-expanded="true"]')]) el?.scrollIntoView?.({ block: 'nearest' })
  }, [open])
  const resultOf = (c) => (results[c.id] ? results[c.id].result ?? null : undefined)
  const became = (c) => changed(c, resultOf(c))
  const changes = calls.filter((c) => Object.hasOwn(CHANGES, c.name))
  const groups = [
    ['Looked at', calls.filter((c) => !changes.includes(c))],
    ['Changed', changes.filter((c) => became(c) === 'yes')],
    ['Not changed', changes.filter((c) => became(c) === 'no')],
  ]
  return groups.map(([title, of]) => of.length > 0 && (
    <div key={title} className={styles.looked}>
      <span>{title}</span>
      {of.map((c) => (
        <button key={c.id} type="button" className={styles.look} aria-expanded={open === c.id} aria-controls={open === c.id ? id : undefined} onClick={() => setOpen(open === c.id ? null : c.id)}>
          <UIcon name={toolIcon(c.name)} size={12} gold={false} />{toolWords(c.name)}
        </button>
      ))}
      {of.filter((c) => c.id === open).map((c) => (
        <div key={c.id} ref={shown} id={id} className={styles.found} role="region" aria-label={toolWords(c.name)}>
          {title === 'Looked at' ? <Found tool={c.name} name={toolWords(c.name)} result={resultOf(c)} /> : <Outcome call={c} result={resultOf(c)} />}
        </div>
      ))}
    </div>
  ))
}
