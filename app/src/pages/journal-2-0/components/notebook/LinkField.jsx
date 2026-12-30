/**
 * A link's address, asked for in a small window under the format bar's link button. It goes on the selected words, or on the link
 * the caret stands in; with neither, the address itself becomes the link's words. LAZY: loaded when the button is pressed.
 */
import { useEffect, useRef, useState } from 'react'
import ContextPopover from '../../../../components/mobile/ContextPopover'
import { keptSchemeHref } from '../../lib/linkSchemes'
import { MainButton, PlainButton, TextField } from '../formParts'
import styles from './LinkField.module.css'

/** What was typed, as an address a note keeps and opens ("nasdaq.com" is https://nasdaq.com), or null when it is not one. */
// eslint-disable-next-line react-refresh/only-export-components
export function linkAddress(text) {
  const typed = text.trim()
  if (/^(https?:\/\/|mailto:|tel:|sms:)/i.test(typed)) return keptSchemeHref(typed)
  if (/^[^\s/@:]+@[^\s/@:]+\.[^\s/@:]+$/.test(typed)) return keptSchemeHref(`mailto:${typed}`)
  if (/^[a-z][a-z\d+.-]*:(?!\d)/i.test(typed)) return null // another kind of address (file:, ftp:); "example.com:8080" is a web one
  return typed.includes('.') ? keptSchemeHref(`https://${typed}`) : null
}

export default function LinkField({ editor, at, onClose }) {
  const [now] = useState(() => editor.getAttributes('link').href || '')
  const [text, setText] = useState(now)
  const [wrong, setWrong] = useState(false)
  const [note] = useState(() => ({ current: editor.view.dom }))
  const field = useRef(null)
  // A sheet takes the focus itself on the frame after it opens: the field is given it on the next one.
  useEffect(() => {
    let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => field.current?.focus()) })
    return () => cancelAnimationFrame(frame)
  }, [])

  const change = (run) => { onClose(); run(editor.chain().focus()).run() }
  const save = (e) => {
    e.preventDefault()
    e.stopPropagation()
    if (now && text.trim() === now) { onClose(); return }
    const href = linkAddress(text)
    if (!href) { setWrong(true); return }
    change((c) => {
      if (now) return c.extendMarkRange('link').setLink({ href })
      if (!editor.state.selection.empty) return c.setLink({ href })
      return c.insertContent({ type: 'text', text: text.trim(), marks: [{ type: 'link', attrs: { href } }] }).unsetMark('link')
    })
  }

  return (
    <ContextPopover open onClose={onClose} anchor={at} title={now ? 'Edit link' : 'Add a link'} width={320} signature themed returnFocusTo={note}>
      <form className={styles.form} onSubmit={save} noValidate>
        <TextField ref={field} label="Address" value={text} onChange={(v) => { setText(v); setWrong(false) }} wrong={wrong} placeholder="https://"
          inputMode="url" autoComplete="off" autoCapitalize="none" spellCheck={false} data-autofocus="" />
        {wrong && <p role="alert" className={styles.problem}>That is not a web address. One looks like nasdaq.com.</p>}
        <div className={styles.buttons}>
          {now && <PlainButton onClick={() => change((c) => c.extendMarkRange('link').unsetLink())}>Remove link</PlainButton>}
          <span className={styles.gap} />
          <PlainButton onClick={onClose}>Cancel</PlainButton>
          <MainButton type="submit">{now ? 'Save' : 'Add'}</MainButton>
        </div>
      </form>
    </ContextPopover>
  )
}
