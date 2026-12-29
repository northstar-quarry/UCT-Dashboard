import { useState } from 'react'
import UIcon from '../../../../components/ui/UIcon'
import rows from './PropertiesSection.module.css'

/** A list among a note's details that opens under its own button. A new `openSignal` opens it: a link that lands on something inside. */
export default function RowFold({ label, openSignal = null, children }) {
  const [open, setOpen] = useState(Boolean(openSignal))
  const [seenSignal, setSeenSignal] = useState(openSignal)
  if (openSignal !== seenSignal) {
    setSeenSignal(openSignal)
    if (openSignal) setOpen(true)
  }
  return (
    <>
      <button type="button" className={rows.ghostBtn} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        {label}
        <UIcon name={open ? 'chevronUp' : 'chevronDown'} size={16} gold={false} />
      </button>
      {open && children}
    </>
  )
}
