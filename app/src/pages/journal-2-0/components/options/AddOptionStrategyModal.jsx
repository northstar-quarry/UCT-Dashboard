/**
 * Log option strategy: from "Log trade", or from the options of the open book.
 *
 * One form: the strategy is a choice, and it brings its legs with it. Contracts and the expiration are typed once for all of
 * them, unless the member sets every leg on its own (lib/optionLegs.js). The foot says what it cost or brought in and the most
 * it can lose. The fees fill themselves in from the member's own fee per contract until they type one.
 */
import { useId, useState } from 'react'
import UIcon from '../../../../components/ui/UIcon'
import ChoiceMenu from '../../../../components/chart/ChoiceMenu'
import { money } from '../../../../lib/journal-2-0'
import useAccountNote from '../../hooks/useAccountNote'
import { lastTradeDay, todayET } from '../../lib/calendar'
import { computeMaxRisk, computeNetEntry } from '../../lib/optionCalcs'
import { legWords, newTicket, ownDays, ticketProblem, wholeLegs, withEachLeg, withStrategy } from '../../lib/optionLegs'
import { STRATEGY_TEMPLATES, STRATEGY_TEMPLATE_LIST } from '../../lib/strategyTemplates'
import SecuritySymbolInput from '../SecuritySymbolInput'
import { AreaField, CancelButton, ChoiceField, FormField, FormRow, FormWindow, MainButton, NumberBox, NumberField, PlainButton, SetupField, TextField } from '../formParts'
import StrategyIcon from './StrategyIcon'
import f from '../formParts.module.css'
import o from './optionForm.module.css'

const STRATEGIES = STRATEGY_TEMPLATE_LIST.map((t) => ({ value: t.type, label: t.label, icon: <StrategyIcon type={t.type} size={18} /> }))
const DIRECTIONS = [{ value: 'bullish', label: 'Bullish' }, { value: 'bearish', label: 'Bearish' }, { value: 'neutral', label: 'Neutral' }]
const KINDS = [['buy', 'call'], ['sell', 'call'], ['buy', 'put'], ['sell', 'put']].map(([side, contractType]) => ({ value: `${side} ${contractType}`, label: legWords({ side, contractType }) }))
const MOST_LEGS = 8

export default function AddOptionStrategyModal({ defaultFeePerContract = 0, setups = [], accountName, onSave, onClose }) {
  const notesId = useId()
  const note = useAccountNote(accountName)
  const [symbol, setSymbol] = useState('')
  const [ticket, setTicket] = useState(() => newTicket())
  const [entryDate, setEntryDate] = useState(todayET())
  const [fees, setFees] = useState(null)               // null: still filled in from the fee per contract
  const [setup, setSetup] = useState('')
  const [notes, setNotes] = useState('')
  const [wrong, setWrong] = useState(null)              // { field, words }: why it was not saved
  const [saving, setSaving] = useState(false)

  const { type, each, legs } = ticket
  const days = ownDays(ticket)
  const custom = type === 'custom'
  const whole = wholeLegs(ticket)
  const count = whole.reduce((n, l) => n + (l.qty > 0 ? l.qty : 0), 0)
  const usualFees = defaultFeePerContract > 0 && count > 0 ? String(Math.round(defaultFeePerContract * count * 100) / 100) : ''
  const feesNow = fees ?? usualFees
  const net = computeNetEntry(whole)
  const most = computeMaxRisk(type, whole, net)

  const change = (patch) => setTicket((t) => ({ ...t, ...patch }))
  const changeLeg = (i, patch) => setTicket((t) => ({ ...t, legs: t.legs.map((l, at) => (at === i ? { ...l, ...patch } : l)) }))
  const choose = (next) => { setWrong(null); setTicket((t) => next(t)) }

  const save = async () => {
    const no = !symbol.trim() ? { field: 'symbol', words: 'Enter a symbol.' }
      : symbol.trim().length > 16 ? { field: 'symbol', words: 'This symbol is too long.' }
        : ticketProblem(ticket, entryDate) || (!entryDate ? { field: 'entryDate', words: 'Enter the entry date.' } : entryDate > lastTradeDay() ? { field: 'entryDate', words: 'The entry can’t be after today.' } : null)
    setWrong(no)
    if (no) return
    setSaving(true)
    try {
      await onSave?.({
        underlying: symbol.trim().toUpperCase(),
        strategy_type: type,
        direction: ticket.direction,
        entry_date: entryDate,
        fees: Number(feesNow) || 0,
        setup: setup.trim() || null,
        notes: notes.trim() || null,
        linked_playbook_id: null,
        legs: whole.map((l) => ({
          side: l.side, contract_type: l.contractType, strike: Number(l.strike), expiration: l.expiration, qty: l.qty, entry_price: Number(l.entryPrice),
        })),
      })
    } catch (e) {
      console.error('Failed to save option strategy:', e)
      setWrong({ field: null, words: 'Couldn’t save this strategy. Nothing was changed; try again.' })
    } finally {
      setSaving(false)
    }
  }

  const bad = (field) => wrong?.field === field
  return (
    <FormWindow
      title="Log option strategy" note={note} width={560} onClose={onClose} onEdit={() => setWrong(null)} problem={wrong?.words}
      aside={net !== 0 && (
        <p className={f.result}>
          <strong data-private>{money(Math.abs(net))}</strong><span>{net > 0 ? 'debit' : 'credit'}</span>
          {most > 0 && <small>max risk <span data-private>{money(most)}</span></small>}
        </p>
      )}
      foot={<><CancelButton onClick={onClose} disabled={saving} /><MainButton onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Save strategy'}</MainButton></>}
    >
      <FormRow long>
        <FormField label="Symbol" needed>
          <SecuritySymbolInput value={symbol} onChange={setSymbol} placeholder="e.g. NVDA" autoFocus wrong={bad('symbol')} className={f.input} />
        </FormField>
        <ChoiceField label="Strategy" value={type} options={STRATEGIES} onChange={(next) => choose((t) => withStrategy(t, next))} />
      </FormRow>
      {/* ⛔ No `min` on an expiration, here or at a leg: the calendar would grey out the last day of an option that has run out while the
          entry date, further down, still says today. A day before the entry is said in words. */}
      {!each && (
        <FormRow>
          <NumberField label="Contracts" needed step="1" inputMode="numeric" value={ticket.contracts} onChange={(contracts) => change({ contracts })} wrong={bad('contracts')} />
          {!days && <TextField label="Expiration" needed type="date" value={ticket.expiration} onChange={(expiration) => change({ expiration })} wrong={bad('expiration')} />}
        </FormRow>
      )}

      <div role="group" aria-label="Legs">
        <p className={o.hint}>{STRATEGY_TEMPLATES[type].hint}</p>
        <div className={o.legs} data-legs={each ? (custom ? 'custom' : 'each') : days ? 'days' : 'plain'}>
          {/* Every field below says its own name, with its leg's place in it. */}
          <div className={o.names} aria-hidden="true">
            <span /><span>Strike *</span>{days && <span>Expiration *</span>}{each && <span>Contracts *</span>}<span>Price *</span>
          </div>
          {legs.map((l, i) => {
            const leg = `Leg ${i + 1}`
            return (
              <div key={i} className={o.leg}>
                {each ? (
                  <span className={o.kind}>
                    <ChoiceMenu ariaLabel={leg} value={`${l.side} ${l.contractType}`} options={KINDS} btnClassName={f.choice}
                      onChange={(kind) => { const [side, contractType] = kind.split(' '); changeLeg(i, { side, contractType }) }} />
                  </span>
                ) : <span className={o.kind}>{legWords(l)}</span>}
                <span className={o.cell} data-name="Strike *"><NumberBox aria-label={`${leg} strike`} value={l.strike} onChange={(strike) => changeLeg(i, { strike })} wrong={bad(`strike-${i}`)} /></span>
                {days && (
                  <span className={o.cell} data-name="Expiration *">
                    <input type="date" className={f.input} aria-label={`${leg} expiration`} value={l.expiration} aria-invalid={bad(`expiration-${i}`) || undefined}
                      onChange={(e) => changeLeg(i, { expiration: e.target.value })} />
                  </span>
                )}
                {each && <span className={o.cell} data-name="Contracts *"><NumberBox aria-label={`${leg} contracts`} step="1" inputMode="numeric" value={l.qty} onChange={(qty) => changeLeg(i, { qty })} wrong={bad(`qty-${i}`)} /></span>}
                <span className={o.cell} data-name="Price *"><NumberBox aria-label={`${leg} price`} money value={l.entryPrice} onChange={(entryPrice) => changeLeg(i, { entryPrice })} wrong={bad(`price-${i}`)} /></span>
                {custom && (
                  <button type="button" className={`${f.tool} ${o.remove}`} disabled={legs.length < 2} aria-label={`Remove leg ${i + 1}`} title="Remove this leg"
                    onClick={() => choose((t) => ({ ...t, legs: t.legs.filter((_, at) => at !== i) }))}>
                    <UIcon name="x" size={13} gold={false} />
                  </button>
                )}
              </div>
            )
          })}
        </div>
        {custom && (
          <PlainButton className={`${f.plain} ${o.add}`} disabled={legs.length >= MOST_LEGS}
            onClick={() => choose((t) => ({ ...t, legs: [...t.legs, { side: 'buy', contractType: 'call', strike: '', expiration: t.legs.at(-1).expiration, qty: 1, entryPrice: '' }] }))}>
            <UIcon name="plus" size={13} gold={false} />Add a leg
          </PlainButton>
        )}
        {!custom && legs.length > 1 && (
          <label className={`${f.tick} ${o.each}`}>
            <input type="checkbox" checked={each} onChange={(e) => { const on = e.target.checked; choose((t) => withEachLeg(t, on)) }} />
            <span>Set every leg on its own</span>
          </label>
        )}
      </div>

      <FormRow three>
        <TextField label="Entry date" needed type="date" max={lastTradeDay()} value={entryDate} onChange={setEntryDate} wrong={bad('entryDate')} />
        <NumberField label="Fees" money value={feesNow} onChange={setFees} hint={fees == null && usualFees !== '' && 'From your fee per contract.'} />
        <ChoiceField label="Direction" value={ticket.direction} options={DIRECTIONS} onChange={(direction) => change({ direction })} />
      </FormRow>
      <SetupField typed value={setup} setups={setups} onChange={setSetup} />
      <AreaField label="Notes" id={notesId} value={notes} onChange={setNotes} />
    </FormWindow>
  )
}
