/** A key or an address to take along, with its Copy. The field selects itself, so where the browser does not allow copying it is
 *  copied by hand. `label` names the field, `what` is the word for it in that sentence. */
import { useState } from 'react'
import UIcon from '../../../../components/ui/UIcon'
import c from './connections.module.css'

export default function CopyRow({ value, label, what }) {
  const [copied, setCopied] = useState(null)   // the value that was copied; false = the browser did not allow it
  const done = copied === value
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value)
      setCopied(value)
    } catch {
      setCopied(false)
    }
  }
  return (
    <>
      <div className={c.copy}>
        <input className={c.input} readOnly value={value} aria-label={label} onFocus={(e) => e.target.select()} />
        <button type="button" className={c.btn} onClick={copy}><UIcon name={done ? 'check' : 'copy'} size={14} gold={false} />{done ? 'Copied' : 'Copy'}</button>
      </div>
      {copied === false && <p className={c.said} role="status">Your browser did not allow copying. Select the {what} and copy it by hand.</p>}
    </>
  )
}
