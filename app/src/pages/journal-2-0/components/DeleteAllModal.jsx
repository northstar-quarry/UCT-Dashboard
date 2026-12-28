/**
 * Delete every trade in the Journal, in every account. There is no way back, so its button waits for the member to type DELETE, in
 * capitals (spec §15.9). `tradeCount`: how many there are, or null while that is not known.
 */
import { useState } from 'react'
import { CancelButton, DangerButton, FormWindow, TextField } from './formParts'
import f from './formParts.module.css'

const WORD = 'DELETE'

export default function DeleteAllModal({ tradeCount, onConfirm, onClose }) {
  const [typed, setTyped] = useState('')
  const [wrong, setWrong] = useState('')
  const [deleting, setDeleting] = useState(false)

  const deleteAll = async () => {
    setWrong('')
    setDeleting(true)
    try {
      await onConfirm()
      onClose?.()
    } catch (e) {
      console.error('Failed to delete all trades:', e)
      setWrong('Couldn’t delete your trades. Nothing was changed; try again.')
    } finally {
      setDeleting(false)
    }
  }

  const which = tradeCount == null ? 'every closed trade' : tradeCount === 1 ? 'the 1 closed trade' : `all ${tradeCount.toLocaleString('en-US')} closed trades`
  return (
    <FormWindow title="Delete all trades?" width={420} onClose={onClose} problem={wrong}
      foot={(
        <>
          <CancelButton onClick={onClose} disabled={deleting} />
          <DangerButton onClick={deleteAll} disabled={typed !== WORD || deleting}>{deleting ? 'Deleting…' : 'Delete all trades'}</DangerButton>
        </>
      )}
    >
      <div className={f.words}><p>This deletes {which} in your Journal, in every account. It can’t be undone. Open positions stay.</p></div>
      <TextField label={`Type ${WORD} to go on`} value={typed} onChange={setTyped} autoFocus autoComplete="off" autoCapitalize="characters" spellCheck={false} />
    </FormWindow>
  )
}
