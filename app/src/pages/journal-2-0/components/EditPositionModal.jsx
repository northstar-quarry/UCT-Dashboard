/**
 * Edit an open position (spec §9). Only what the member changed is sent.
 *
 * ⛔ "Raise stop to breakeven" has its own number and never touches the original stop (spec §18): the closed trade's R stays on the
 * stop it was opened with. So `stopPrice` goes along only when that field was changed; and as none, when it is empty and the side or
 * the entry is another one now: a broker's import is stored with its entry price as its stop, which would read as a stop from then on.
 */
import { useId, useRef, useState } from 'react'
import { realStop } from '../../../lib/journal-2-0'
import { AreaField, CancelButton, FormRow, FormWindow, MainButton, NumberField, SetupField, SideField, TextField } from './formParts'
import f from './formParts.module.css'

/** The stop it was opened with, as text for its field. Empty when it has none: one logged without a stop is stored as 0, and a
 *  broker's import as the entry price. */
const firstStop = (position) => {
  const stop = realStop({ ...position, raiseToBreakeven: false })
  return stop == null ? '' : String(stop)
}

export default function EditPositionModal({ position, settings, onSave, onClose }) {
  const notesId = useId()
  const [side, setSide] = useState(position.side)
  const [entryDate, setEntryDate] = useState(position.entryDate.slice(0, 10))
  const [shares, setShares] = useState(String(position.shares))
  const [entryPrice, setEntryPrice] = useState(String(position.entryPrice))
  const [stopPrice, setStopPrice] = useState(() => firstStop(position))
  const [raised, setRaised] = useState(!!position.raiseToBreakeven)
  const [raisedStop, setRaisedStop] = useState(String(position.breakevenStop ?? position.entryPrice))
  const [setup, setSetup] = useState(position.setup || '')
  const [notes, setNotes] = useState(position.notes || '')
  const [wrong, setWrong] = useState(null)              // { field, words }: why it was not saved
  const [saving, setSaving] = useState(false)
  const changed = useRef(new Set())
  const change = (field, set) => (value) => { changed.current.add(field); set(value) }

  const problemWith = () => {
    if (!entryDate) return { field: 'entryDate', words: 'Enter the entry date.' }
    if (!(Number(shares) > 0)) return { field: 'shares', words: 'Enter how many shares.' }
    const [entry, stop] = [Number(entryPrice), Number(stopPrice)]
    if (!(entry > 0)) return { field: 'entryPrice', words: 'Enter the entry price.' }
    if (stop < 0) return { field: 'stopPrice', words: 'A stop can’t be below zero.' }
    if (stop > 0 && side === 'Long' && stop >= entry) return { field: 'stopPrice', words: 'On a long position the stop goes below the entry.' }
    if (stop > 0 && side === 'Short' && stop <= entry) return { field: 'stopPrice', words: 'On a short position the stop goes above the entry.' }
    if (raised && !(Number(raisedStop) > 0)) return { field: 'raisedStop', words: 'Enter the breakeven stop.' }
    return null
  }

  const save = async () => {
    const no = problemWith()
    setWrong(no)
    if (no) return
    setSaving(true)
    const has = (field) => changed.current.has(field)
    try {
      await onSave({
        ...(has('side') && { side }),
        ...(has('entryDate') && { entryDate }),
        ...(has('shares') && { shares: Number(shares) }),
        ...(has('entryPrice') && { entryPrice: Number(entryPrice) }),
        ...((has('stopPrice') || ((has('side') || has('entryPrice')) && stopPrice === '')) && { stopPrice: Number(stopPrice) }),
        ...(has('setup') && { setup: setup.trim() || null }),
        ...(has('notes') && { notes: notes.trim() || null }),
        // Always sent: turning it off takes its stop away with it.
        raiseToBreakeven: raised,
        breakevenStop: raised ? Number(raisedStop) : null,
      })
      onClose?.()
    } catch (e) {
      console.error('Failed to save position changes:', e)
      setWrong({ field: null, words: 'Couldn’t save these changes. Nothing was changed; try again.' })
    } finally {
      setSaving(false)
    }
  }

  return (
    <FormWindow
      title={`Edit ${position.symbol}`} onClose={onClose} onEdit={() => setWrong(null)} problem={wrong?.words}
      foot={(
        <>
          <CancelButton onClick={onClose} disabled={saving} />
          <MainButton onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Save changes'}</MainButton>
        </>
      )}
    >
      <FormRow>
        <SideField value={side} onChange={change('side', setSide)} />
        <TextField label="Entry date" needed type="date" value={entryDate} onChange={change('entryDate', setEntryDate)} wrong={wrong?.field === 'entryDate'} />
      </FormRow>
      <FormRow>
        <NumberField label="Shares" needed value={shares} onChange={change('shares', setShares)} wrong={wrong?.field === 'shares'} />
        <NumberField label="Entry price" needed money value={entryPrice} onChange={change('entryPrice', setEntryPrice)} wrong={wrong?.field === 'entryPrice'} />
      </FormRow>
      <FormRow>
        <NumberField label="Stop price" money value={stopPrice} onChange={change('stopPrice', setStopPrice)} wrong={wrong?.field === 'stopPrice'} />
        <SetupField value={setup} setups={settings?.setups ?? []} onChange={change('setup', setSetup)} />
      </FormRow>
      <label className={f.tick}>
        <input type="checkbox" checked={raised} onChange={(e) => setRaised(e.target.checked)} />
        <span className={f.tickWords}>
          Raise stop to breakeven
          <small>Counts for your open risk. The closed trade’s R stays on the first stop.</small>
        </span>
      </label>
      {raised && (
        <FormRow>
          <NumberField label="Breakeven stop" money value={raisedStop} onChange={setRaisedStop} wrong={wrong?.field === 'raisedStop'} />
        </FormRow>
      )}
      <AreaField label="Notes" id={notesId} value={notes} onChange={change('notes', setNotes)} />
    </FormWindow>
  )
}
