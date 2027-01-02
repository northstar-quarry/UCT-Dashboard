/**
 * Close a position, or part of it. It opens on all the shares that are left, today, and the last price; the server writes the trade
 * and takes the shares off the position (spec §10). The foot shows what it comes to while it is typed.
 */
import { useId, useState } from 'react'
import usePrivacyOn from '../../../components/a11y/usePrivacyOn'
import { money, realStop } from '../../../lib/journal-2-0'
import { hideIfPrivate } from '../../../lib/privacyMode'
import { lastTradeDay, todayET, tradeDay } from '../lib/calendar'
import { tradeResult } from '../lib/tradeResult'
import { AreaField, CancelButton, FormRow, FormWindow, MainButton, NotesSoFar, NumberField, Result, TagFields, TextField } from './formParts'
import f from './formParts.module.css'

export default function ClosePositionModal({ position, currentPrice, onSave, onClose, settings }) {
  const notesId = useId()
  const isPrivate = usePrivacyOn()
  // While figures are hidden the field does not give the number away: left empty it means all of them, and says so.
  const [typed, setShares] = useState(isPrivate ? '' : String(position.shares))
  const shares = isPrivate && typed === '' ? String(position.shares) : typed
  const [exitPrice, setExitPrice] = useState(currentPrice ? String(currentPrice) : '')
  const [exitDate, setExitDate] = useState(todayET())
  const [fees, setFees] = useState('')
  const [notes, setNotes] = useState('')
  const [mistakes, setMistakes] = useState([])
  const [emotions, setEmotions] = useState([])
  const [wrong, setWrong] = useState(null)              // { field, words }: why it was not closed
  const [saving, setSaving] = useState(false)

  const problemWith = () => {
    if (!(Number(shares) > 0)) return { field: 'shares', words: 'Enter how many shares to close.' }
    if (Number(shares) > position.shares + 1e-9) return { field: 'shares', words: `You can’t close more than ${hideIfPrivate(position.shares)} shares.` }
    if (!(Number(exitPrice) > 0)) return { field: 'exitPrice', words: 'Enter the exit price.' }
    if (!exitDate) return { field: 'exitDate', words: 'Enter the exit date.' }
    if (exitDate < tradeDay(position.entryDate)) return { field: 'exitDate', words: 'The exit can’t be before the entry.' }
    if (exitDate > lastTradeDay()) return { field: 'exitDate', words: 'The exit can’t be after today.' }
    if (Number(fees) < 0) return { field: 'fees', words: 'Fees can’t be below zero.' }
    return null
  }

  const save = async () => {
    const no = problemWith()
    setWrong(no)
    if (no) return
    setSaving(true)
    try {
      await onSave({
        shares: Number(shares),
        exitPrice: Number(exitPrice),
        exitDate,
        notes: notes.trim() || null,
        fees: fees === '' ? 0 : Number(fees),
        mistakeTags: mistakes,
        emotionTags: emotions,
      })
      onClose?.()
    } catch (e) {
      console.error('Failed to close position:', e)
      setWrong({ field: null, words: 'Couldn’t close this position. Nothing was changed; try again.' })
    } finally {
      setSaving(false)
    }
  }

  // ⛔ `realStop`: a position logged without a stop is stored with a stop of 0, which protects nothing and is never shown as one.
  const stop = realStop(position)
  // R is on the stop it was opened with, not on one moved up since.
  const firstStop = realStop({ ...position, raiseToBreakeven: false })
  return (
    <FormWindow
      title={`Close ${position.symbol}`} onClose={onClose} onEdit={() => setWrong(null)} problem={wrong?.words}
      aside={<Result of={tradeResult({ side: position.side, shares, entryPrice: position.entryPrice, exitPrice, stop: firstStop, fees })} />}
      foot={(
        <>
          <CancelButton onClick={onClose} disabled={saving} />
          <MainButton onClick={save} disabled={saving}>{saving ? 'Closing…' : 'Close position'}</MainButton>
        </>
      )}
    >
      <p className={f.facts} data-testid="position-facts">
        <span data-private="short">{position.shares}</span> shares {position.side === 'Short' ? 'sold short' : 'bought'} at {/* privacy: price */ money(position.entryPrice)}, {stop == null ? 'no stop' : `stop ${/* privacy: price */ money(stop)}`}
      </p>
      <FormRow>
        <NumberField label="Shares to close" needed={!isPrivate} placeholder={isPrivate ? 'All' : undefined} value={typed} onChange={setShares} autoFocus wrong={wrong?.field === 'shares'} />
        <NumberField label="Exit price" needed money value={exitPrice} onChange={setExitPrice} wrong={wrong?.field === 'exitPrice'} />
      </FormRow>
      <FormRow>
        <TextField label="Exit date" needed type="date" value={exitDate} onChange={setExitDate} max={lastTradeDay()} wrong={wrong?.field === 'exitDate'} />
        <NumberField label="Fees" money value={fees} onChange={setFees} wrong={wrong?.field === 'fees'} />
      </FormRow>
      <NotesSoFar>{position.notes}</NotesSoFar>
      <AreaField label="Notes" id={notesId} value={notes} onChange={setNotes} />
      <TagFields settings={settings} mistakes={mistakes} onMistakes={setMistakes} emotions={emotions} onEmotions={setEmotions} />
    </FormWindow>
  )
}
