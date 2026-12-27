// Words or a number typed into a small box: kept as they are typed, and handed over when it is done, on Enter or on leaving it.
import { useState } from 'react'

/** `kept`: what is in force, as text; when that changes the box says it. `onDone(text)`: only when it is something else. False
 *  puts the box back to what was kept. */
export default function useTyped(kept, onDone) {
  const [text, setText] = useState(kept), [was, setWas] = useState(kept)
  if (was !== kept) { setWas(kept); setText(kept) }
  const done = () => { const t = text.trim(); if (t !== kept && onDone(t) === false) setText(kept) }
  return { value: text, onChange: e => setText(e.target.value), onBlur: done, onKeyDown: e => { if (e.key === 'Enter') { e.preventDefault(); done() } } }
}
