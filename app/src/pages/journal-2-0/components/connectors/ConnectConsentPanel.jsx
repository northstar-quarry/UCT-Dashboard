/**
 * ConnectConsentPanel — what a member agrees to before an app's own sign-in opens (Notion, Evernote). Nothing leaves for the
 * app until the box is ticked and Continue is pressed.
 *
 * `notes` (string[]): facts about the app that belong in front of the box (Evernote's paid plan, its beta, the `.enex` import).
 * `offer`: another way in, under them. `onConfirm`: opens the sign-in; what it throws is said here.
 */
import { useState } from 'react'
import { CancelButton, FormWindow, MainButton } from '../formParts'
import f from '../formParts.module.css'
import { iAuthorize, oneWay, refused } from './connectorWords'
import c from './connections.module.css'

export default function ConnectConsentPanel({ providerLabel, notes, offer = null, onConfirm, onClose }) {
  const [agreed, setAgreed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')

  const go = async () => {
    setBusy(true)
    setProblem('')
    try {
      await onConfirm()   // the browser is on its way to the app now
    } catch (err) {
      setProblem(refused(err, providerLabel, `${providerLabel} could not be opened. Try again.`))
      setBusy(false)
    }
  }

  return (
    <FormWindow title={`Connect ${providerLabel}`} onClose={onClose} problem={problem}
      foot={<><CancelButton onClick={onClose} /><MainButton disabled={!agreed || busy} onClick={go}>{busy ? 'Opening…' : 'Continue'}</MainButton></>}>
      <p className={c.words}>{oneWay(providerLabel)}</p>
      {notes?.length > 0 && <ul className={c.points}>{notes.map((n, i) => <li key={i}>{n}</li>)}</ul>}
      {offer}
      <label className={f.tick}>
        <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
        <span className={f.tickWords}>{iAuthorize(providerLabel)}</span>
      </label>
    </FormWindow>
  )
}
