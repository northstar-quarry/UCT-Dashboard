/**
 * The window that makes a rule: its words, to be changed and saved, and what it comes from. `save(words)` writes it and
 * answers whether it did; a rule that did not save stays in the window with its words, and `failedText` says so.
 */
import { useRef, useState } from 'react'
import { CancelButton, FormWindow, MainButton, TextField } from '../formParts'
import f from '../formParts.module.css'

const LONGEST = 140

export default function RuleWindow({ first, from, failedText, save, onClose }) {
  const [words, setWords] = useState(first)
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  const busy = useRef(false)   // a second press before the button is drawn as pressed
  const text = words.trim()
  const go = async (e) => {
    e?.preventDefault()
    if (!text || busy.current) return
    busy.current = true
    setSaving(true)
    setFailed(false)
    const saved = await save(text)
    busy.current = false
    setSaving(false)
    setFailed(!saved)
  }
  return (
    <FormWindow
      title="Make a rule" onClose={onClose} width={420} problem={failed ? failedText : ''} onEdit={() => setFailed(false)}
      foot={<><CancelButton onClick={onClose} /><MainButton disabled={saving || !text} onClick={go}>{saving ? 'Saving…' : 'Save rule'}</MainButton></>}
    >
      <form className={f.body} onSubmit={go}>
        <TextField label="Your rule" value={words} maxLength={LONGEST} autoFocus onChange={setWords} />
        <p className={f.facts}>{from}</p>
      </form>
    </FormWindow>
  )
}
