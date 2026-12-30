// A question asked in place, under the row it is about: the words, then the two answers. ⛔ The answers stay side by side when the line
// breaks (on a tablet "Delete" stood behind the words and "Keep" under them). The safe one comes first, as in every window, and takes
// the keyboard.
import p from './parts.module.css'

/** `yes`: the word for doing it, `keep`: for leaving it. `yesName` / `keepName`: what a screen reader hears when the word alone does not
 *  say of what. `keepProps`: more for the safe answer's button. */
export default function AskRow({ label, children, yes, onYes, yesName, keep = 'Keep it', onKeep, keepName, keepProps = null, busy = false, inset = false }) {
  return (
    <div className={`${p.actions} ${inset ? p.inset : ''}`} role="group" aria-label={label}>
      <span className={p.askWords}>{children}</span>
      <span className={p.answers}>
        <button type="button" className={p.btn} autoFocus aria-label={keepName} onClick={onKeep} {...keepProps}>{keep}</button>
        <button type="button" className={`${p.btn} ${p.danger}`} aria-label={yesName} disabled={busy} onClick={onYes}>{yes}</button>
      </span>
    </div>
  )
}
