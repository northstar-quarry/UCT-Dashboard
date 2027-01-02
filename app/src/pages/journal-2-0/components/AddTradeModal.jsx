/**
 * Log closed trade: one that is already over, typed in by hand. The server works out its result, its R and how long it was held
 * (`positionId` is a `manual-…` it makes up); the foot shows what it comes to while it is typed.
 */
import { useId, useState } from 'react'
import { lastTradeDay, todayET } from '../lib/calendar'
import { tradeResult } from '../lib/tradeResult'
import useAccountNote from '../hooks/useAccountNote'
import useEntryGuards from '../hooks/useEntryGuards'
import useLogTradeChecklist from '../hooks/useLogTradeChecklist'
import DisciplineLockBanner from './DisciplineLockBanner'
import EntryGuards from './EntryGuards'
import LogTradeChecklistSlot from './LogTradeChecklistSlot'
import SecuritySymbolInput from './SecuritySymbolInput'
import { AreaField, CancelButton, FormField, FormRow, FormWindow, MainButton, NumberField, PlainButton, Result, SetupField, SideField, TagFields, TextField } from './formParts'
import f from './formParts.module.css'

export default function AddTradeModal({ settings, onSave, onClose, accountName, accountId, preEntryChecklist = false }) {
  const notesId = useId()
  const [symbol, setSymbol] = useState('')
  const [side, setSide] = useState('Long')
  const [shares, setShares] = useState('')
  const [setup, setSetup] = useState('')
  const [entryPrice, setEntryPrice] = useState('')
  const [entryDate, setEntryDate] = useState(todayET())
  const [entryTime, setEntryTime] = useState('')
  const [exitPrice, setExitPrice] = useState('')
  const [exitDate, setExitDate] = useState(todayET())
  const [exitTime, setExitTime] = useState('')
  const [stop, setStop] = useState('')
  const [fees, setFees] = useState('')
  const [notes, setNotes] = useState('')
  const [mistakes, setMistakes] = useState([])
  const [emotions, setEmotions] = useState([])
  const [wrong, setWrong] = useState(null)              // { field, words }: why it was not saved
  const [saving, setSaving] = useState(false)

  const note = useAccountNote(accountName)
  const guards = useEntryGuards({ settings, accountId, setup, shares, entryPrice, stopPrice: stop, side })
  // The pre-entry checklist only warns; see AddPositionModal.jsx.
  const checklist = useLogTradeChecklist({ preEntryChecklist, kind: 'trade', setup })

  const problemWith = () => {
    if (!symbol.trim()) return { field: 'symbol', words: 'Enter a symbol.' }
    if (!(Number(shares) > 0)) return { field: 'shares', words: 'Enter how many shares.' }
    const entry = Number(entryPrice)
    if (!(entry > 0)) return { field: 'entryPrice', words: 'Enter the entry price.' }
    if (!entryDate) return { field: 'entryDate', words: 'Enter the entry date.' }
    if (entryDate > lastTradeDay()) return { field: 'entryDate', words: 'The entry can’t be after today.' }
    if (!(Number(exitPrice) > 0)) return { field: 'exitPrice', words: 'Enter the exit price.' }
    if (!exitDate) return { field: 'exitDate', words: 'Enter the exit date.' }
    if (exitDate < entryDate) return { field: 'exitDate', words: 'The exit can’t be before the entry.' }
    if (exitDate > lastTradeDay()) return { field: 'exitDate', words: 'The exit can’t be after today.' }
    if (exitDate === entryDate && entryTime && exitTime && exitTime < entryTime) return { field: 'exitTime', words: 'The exit can’t be before the entry.' }
    if (Number(stop) < 0) return { field: 'stop', words: 'A stop can’t be below zero.' }
    if (Number(stop) > 0 && side === 'Long' && Number(stop) >= entry) return { field: 'stop', words: 'On a long trade the stop goes below the entry.' }
    if (Number(stop) > 0 && side === 'Short' && Number(stop) <= entry) return { field: 'stop', words: 'On a short trade the stop goes above the entry.' }
    if (Number(fees) < 0) return { field: 'fees', words: 'Fees can’t be below zero.' }
    return null
  }

  const save = async () => {
    const no = problemWith()
    setWrong(no)
    if (no) return
    setSaving(true)
    try {
      const setupSaved = setup.trim() || null
      const created = await onSave({
        symbol: symbol.trim().toUpperCase(),
        side,
        shares: Number(shares),
        entryPrice: Number(entryPrice),
        entryDate,
        entryTimeEt: entryTime || null,
        exitPrice: Number(exitPrice),
        exitDate,
        exitTimeEt: exitTime || null,
        originalStop: stop === '' ? null : Number(stop),
        setup: setupSaved,
        notes: notes.trim() || null,
        fees: fees === '' ? 0 : Number(fees),
        mistakeTags: mistakes,
        emotionTags: emotions,
        contextAtEntry: {},
      })
      // The trade is logged. Its ticks go under the id the server gave it, and a failure there never undoes it: the form stays
      // open to say so, without the button that would log it twice. One closed while this was saving closes nothing else.
      if ((await checklist.saveFor(created, setupSaved)) && checklist.isOpen()) onClose?.()
    } catch (e) {
      console.error('Failed to save trade:', e)
      setWrong({ field: null, words: 'Couldn’t save this trade. Nothing was changed; try again.' })
    } finally {
      setSaving(false)
    }
  }
  const saveTicksAgain = async () => { if ((await checklist.retry()) && checklist.isOpen()) onClose?.() }

  return (
    <FormWindow
      title="Log closed trade" note={note} onClose={onClose} onEdit={() => setWrong(null)}
      problem={wrong?.words || checklist.notSaved} mild={!wrong}
      aside={<Result of={tradeResult({ side, shares, entryPrice, exitPrice, stop, fees })} />}
      foot={checklist.notSaved ? (
        <>
          {checklist.canRetry && <PlainButton onClick={saveTicksAgain} disabled={checklist.retrying}>{checklist.retrying ? 'Trying again…' : 'Try again'}</PlainButton>}
          <MainButton onClick={onClose}>Done</MainButton>
        </>
      ) : (
        <>
          <CancelButton onClick={onClose} disabled={saving} />
          <MainButton onClick={save} disabled={saving || guards.blocked}>{saving ? 'Saving…' : 'Save trade'}</MainButton>
        </>
      )}
    >
      <DisciplineLockBanner state={guards.lock} overrideArmed={guards.lockAllowed} onArmOverride={guards.allowLock} />
      <FormRow>
        <FormField label="Symbol" needed>
          <SecuritySymbolInput value={symbol} onChange={setSymbol} placeholder="e.g. NVDA" autoFocus wrong={wrong?.field === 'symbol'} className={f.input} />
        </FormField>
        <SideField value={side} onChange={setSide} />
      </FormRow>
      <FormRow>
        <NumberField label="Shares" needed value={shares} onChange={setShares} wrong={wrong?.field === 'shares'} />
        <SetupField value={setup} setups={settings?.setups ?? []} onChange={setSetup} />
      </FormRow>
      <FormRow three>
        <NumberField label="Entry price" needed money value={entryPrice} onChange={setEntryPrice} wrong={wrong?.field === 'entryPrice'} />
        <TextField label="Entry date" needed type="date" value={entryDate} onChange={setEntryDate} max={lastTradeDay()} wrong={wrong?.field === 'entryDate'} />
        <TextField label="Entry time (ET)" type="time" value={entryTime} onChange={setEntryTime} />
      </FormRow>
      <FormRow three>
        <NumberField label="Exit price" needed money value={exitPrice} onChange={setExitPrice} wrong={wrong?.field === 'exitPrice'} />
        <TextField label="Exit date" needed type="date" value={exitDate} onChange={setExitDate} max={lastTradeDay()} wrong={wrong?.field === 'exitDate'} />
        <TextField label="Exit time (ET)" type="time" value={exitTime} onChange={setExitTime} wrong={wrong?.field === 'exitTime'} />
      </FormRow>
      <FormRow>
        <NumberField label="Original stop" money value={stop} onChange={setStop} wrong={wrong?.field === 'stop'} />
        <NumberField label="Fees" money value={fees} onChange={setFees} wrong={wrong?.field === 'fees'} />
      </FormRow>
      {checklist.on && <LogTradeChecklistSlot {...checklist.slotProps} />}
      <AreaField label="Notes" id={notesId} value={notes} onChange={setNotes} />
      <TagFields settings={settings} mistakes={mistakes} onMistakes={setMistakes} emotions={emotions} onEmotions={setEmotions} />
      <EntryGuards {...guards} />
    </FormWindow>
  )
}
