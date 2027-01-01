/**
 * Delete "<account>"? An empty account goes after this one question. One that still holds trades or positions turns the window
 * into a choice: move them to another account first, or delete them too, which needs a tick of its own.
 * A caller may open it before knowing which (the account button's menu, the Accounts page): the DELETE then answers 409 with
 * the counts, nothing is deleted, and the window becomes the choice in place.
 */
import { useState } from 'react'
import { useSWRConfig } from 'swr'
import { showAppToast } from '../../../../lib/appToast'
import { invalidateJournal } from '../../lib/invalidateJournal'
import { CancelButton, ChoiceField, DangerButton, FormWindow } from '../formParts'
import f from '../formParts.module.css'
import w from './AccountWindows.module.css'

const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`
const holds = ({ tradeCount, openPositionCount }) => [
  tradeCount > 0 && count(tradeCount, 'trade'), openPositionCount > 0 && count(openPositionCount, 'open position'),
].filter(Boolean).join(' and ')

export default function DeleteAccountModal({ account, allAccounts, conflict, onClose }) {
  const { mutate } = useSWRConfig()
  const others = allAccounts.filter((a) => a.id !== account.id)
  const [moveTo, setMoveTo] = useState(others[0]?.id || '')
  const [mode, setMode] = useState('move')
  const [purgeConfirmed, setPurgeConfirmed] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  // What the DELETE itself reported (409), when the caller did not know.
  const [found, setFound] = useState(null)
  conflict = conflict || found

  const isBlocked = !!conflict && ((conflict.openPositionCount || 0) > 0 || (conflict.tradeCount || 0) > 0)
  const isPurge = isBlocked && mode === 'purge'

  const doDelete = async () => {
    setError('')
    setBusy(true)
    let moved = false
    try {
      if (isBlocked && mode === 'move') {
        const moveRes = await fetch(`/api/j2/accounts/${account.id}/move-all-to/${moveTo}`, { method: 'POST', credentials: 'include' })
        if (!moveRes.ok) throw new Error(`move: ${moveRes.status}`)
        moved = true
      }
      const delRes = await fetch(`/api/j2/accounts/${account.id}${isPurge ? '?purge=true' : ''}`, { method: 'DELETE', credentials: 'include' })
      if (!delRes.ok) {
        const body = await delRes.json().catch(() => ({}))
        if (delRes.status === 409 && !isBlocked && body.detail?.tradeCount != null) {
          setFound(body.detail)
          return
        }
        throw new Error(`delete: ${delRes.status}`)
      }
      // Every board and list, not the accounts alone: until 2026-12-31 a deleted account's trades stayed on them for a minute.
      invalidateJournal(mutate)
      onClose?.()
    } catch (e) {
      console.error('Failed to delete account:', e)
      if (moved) invalidateJournal(mutate)          // the trades are the other account's now
      const target = others.find((a) => a.id === moveTo)
      const sentence = moved
        ? `The trades are in "${target?.name}" now, but this account couldn't be deleted. Please try again.`
        : "Couldn't delete this account. Nothing was removed. Please try again."
      setError(sentence)
      // Said in the app's message too, so a member who looks at the page behind it sees it.
      showAppToast(sentence)
    } finally {
      setBusy(false)
    }
  }

  const title = <span className={w.named}>{`Delete "${account.name}"?`}</span>
  // The Journal needs one account, so the last one stays: say so, and offer nothing that would be refused.
  if (others.length === 0) {
    return (
      <FormWindow title={title} width={420} onClose={onClose} foot={<CancelButton autoFocus onClick={onClose}>Close</CancelButton>}>
        <div className={f.words}><p>This is your only account, and the Journal needs one. Add another account first, then delete this one.</p></div>
      </FormWindow>
    )
  }

  const label = busy ? 'Working…' : isPurge ? 'Delete everything' : isBlocked ? 'Move and delete' : 'Delete account'
  return (
    <FormWindow
      title={title} width={420} onClose={onClose} problem={error}
      foot={(
        <>
          <CancelButton autoFocus onClick={onClose} disabled={busy} />
          <DangerButton onClick={doDelete} disabled={busy || (isPurge && !purgeConfirmed)}>{label}</DangerButton>
        </>
      )}
    >
      {isBlocked ? (
        <>
          <div className={f.words}><p>This account still holds {holds(conflict)}.</p></div>
          <div className={w.ways} role="radiogroup" aria-label="How to delete this account">
            <label className={w.way}>
              <input type="radio" name="deleteMode" checked={mode === 'move'} onChange={() => setMode('move')} />
              <span>Move trades, then delete<small>Trades and open positions go to the account you pick.</small></span>
            </label>
            <label className={w.way}>
              <input type="radio" name="deleteMode" checked={isPurge} onChange={() => setMode('purge')} />
              <span>Delete the account and all its trades<small>The {holds(conflict)} go with it.</small></span>
            </label>
          </div>
          <div className={w.then}>
            {isPurge ? (
              <label className={f.tick}>
                <input type="checkbox" checked={purgeConfirmed} onChange={(e) => setPurgeConfirmed(e.target.checked)} />
                <span className={`${f.tickWords} ${w.named}`}>Yes, delete "{account.name}" and all of its trades. This can’t be undone.</span>
              </label>
            ) : (
              <ChoiceField label="Move them to" value={moveTo} onChange={setMoveTo} options={others.map((a) => ({ value: a.id, label: a.name }))} />
            )}
          </div>
        </>
      ) : (
        // Before anyone knows what it holds, only what is true is said.
        <div className={`${f.words} ${w.named}`}>
          <p>
            {conflict
              ? 'This account has no trades or positions. It will be removed permanently.'
              : `This removes the account "${account.name}" permanently. If it still holds trades or positions, you choose next whether to move them or delete them too.`}
          </p>
        </div>
      )}
    </FormWindow>
  )
}
