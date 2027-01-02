/**
 * Closing an open option strategy: the exit price of each leg, how it ended, and what that comes to after fees.
 * Saved with POST /api/j2/options/:id/close { exitPrices: { "0": 1.23, … by leg_index }, exitDate, exitFees, status, notes? }.
 */
import { useId, useState } from 'react'
import { money } from '../../../../lib/journal-2-0'
import { dateWord } from '../../../../lib/journal-2-0/format'
import { lastTradeDay, todayET, tradeDay } from '../../lib/calendar'
import { computeMaxRisk, computeNetExit, computePnl, strategyFace } from '../../lib/optionCalcs'
import { AreaField, CancelButton, ChoiceField, FormRow, FormWindow, MainButton, NotesSoFar, NumberBox, NumberField, Result, TextField } from '../formParts'
import f from '../formParts.module.css'
import o from './optionForm.module.css'

const ENDINGS = [
  { value: 'closed', label: 'Closed' }, { value: 'expired', label: 'Expired' }, { value: 'assigned', label: 'Assigned' }, { value: 'rolled', label: 'Rolled' },
]
const dollars = (n) => `$${/* privacy: price */ Number(n).toFixed(2)}`

export default function CloseOptionStrategyModal({ strategy, defaultFeePerContract = 0, onSave, onClose }) {
  const notesId = useId()
  const legs = strategy.legs || []
  const contracts = legs.reduce((n, l) => n + (l.qty || 0), 0)
  const usualFees = defaultFeePerContract > 0 && contracts > 0 ? String(Math.round(defaultFeePerContract * contracts * 100) / 100) : ''
  const [typed, setTyped] = useState({})                // the exit prices, by leg_index
  const [exitDate, setExitDate] = useState(todayET())
  const [fees, setFees] = useState(null)               // null: still filled in from the fee per contract
  const [status, setStatus] = useState('closed')
  const [notes, setNotes] = useState('')
  const [wrong, setWrong] = useState(null)              // { field, words }: why it was not saved
  const [saving, setSaving] = useState(false)

  // Expired: every price the member did not type is 0.
  const priceOf = (l) => typed[l.legIndex] ?? (status === 'expired' ? '0' : '')
  const feesNow = fees ?? usualFees
  const paid = Number(feesNow) || 0

  const netExit = computeNetExit(legs.map((l) => ({ ...l, exitPrice: priceOf(l) === '' ? null : Number(priceOf(l)) })))
  const net = legs.length ? computePnl(strategy.netEntry, netExit, Number(strategy.fees) || 0, paid) : null
  const risk = computeMaxRisk(strategy.strategyType, legs, strategy.netEntry)

  const problemWith = () => {
    const leg = legs.find((l) => priceOf(l) === '' || !(Number(priceOf(l)) >= 0))
    if (leg) return { field: leg.legIndex, words: priceOf(leg) === '' ? 'Enter the exit price.' : 'A price can’t be below zero.' }
    if (!exitDate) return { field: 'exitDate', words: 'Enter the exit date.' }
    if (exitDate > lastTradeDay()) return { field: 'exitDate', words: 'The exit can’t be after today.' }
    // As for shares; not for one that ran out, nor while nobody knows since when it is held (options.close_strategy).
    if (status !== 'expired' && strategy.entryDate && !strategy.entryEstimated && exitDate < tradeDay(strategy.entryDate)) return { field: 'exitDate', words: 'The exit can’t be before the entry.' }
    return null
  }

  const save = async () => {
    const no = problemWith()
    setWrong(no)
    if (no) return
    setSaving(true)
    try {
      await onSave?.({
        exitPrices: Object.fromEntries(legs.map((l) => [String(l.legIndex), Number(priceOf(l))])),
        exitDate, exitFees: paid, status,
        ...(notes.trim() ? { notes: notes.trim() } : {}),
      })
    } catch (e) {
      console.error('Failed to close option strategy:', e)
      setWrong({ field: null, words: 'Couldn’t close this strategy. Nothing was changed; try again.' })
    } finally {
      setSaving(false)
    }
  }

  const way = strategy.netEntry > 0 ? ' debit' : strategy.netEntry < 0 ? ' credit' : ''
  return (
    <FormWindow
      title={`Close ${strategyFace(strategy).symbol}`} width={560} onClose={onClose} onEdit={() => setWrong(null)} problem={wrong?.words}
      aside={<Result of={net == null ? null : { net, r: risk > 0 ? net / risk : null, fees: (Number(strategy.fees) || 0) + paid }} />}
      foot={<><CancelButton onClick={onClose} disabled={saving} /><MainButton onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Close strategy'}</MainButton></>}
    >
      <p className={f.facts} data-testid="strategy-facts">
        {strategy.entryDate && !strategy.entryEstimated ? `Opened ${dateWord(strategy.entryDate)} for ` : 'Opened for '}<span data-private>{money(Math.abs(strategy.netEntry))}</span>{way}
      </p>
      <div role="group" aria-label="Legs">
        <div className={o.legs} data-legs="close">
          <div className={o.names} aria-hidden="true"><span /><span>Entry</span><span>Exit price *</span></div>
          {legs.map((l, i) => (
            <div key={l.id ?? l.legIndex} className={o.leg}>
              <span className={o.kind}>
                {l.side === 'buy' ? 'Long' : 'Short'} {l.strike} {l.contractType}{l.qty > 1 && <> ×<span data-private="short">{l.qty}</span></>} <small>{dateWord(l.expiration)}</small>
              </span>
              <span className={o.entry}>{/* privacy: price */ dollars(l.entryPrice)}</span>
              <NumberBox aria-label={`Leg ${i + 1} exit price`} money autoFocus={i === 0} value={priceOf(l)} wrong={wrong?.field === l.legIndex}
                onChange={(price) => setTyped((was) => ({ ...was, [l.legIndex]: price }))} />
            </div>
          ))}
        </div>
      </div>
      <FormRow three>
        <ChoiceField label="How it ended" value={status} options={ENDINGS} onChange={(next) => { setStatus(next); setWrong(null) }} />
        <TextField label="Exit date" needed type="date" max={lastTradeDay()} value={exitDate} onChange={setExitDate} wrong={wrong?.field === 'exitDate'} />
        <NumberField label="Exit fees" money value={feesNow} onChange={setFees} hint={fees == null && usualFees !== '' && 'From your fee per contract.'} />
      </FormRow>
      <NotesSoFar>{strategy.notes}</NotesSoFar>
      <AreaField label="Notes" id={notesId} value={notes} onChange={setNotes} />
    </FormWindow>
  )
}
