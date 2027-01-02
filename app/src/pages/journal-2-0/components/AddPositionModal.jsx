/**
 * Log open position: from "Log trade", from the open book, or from a chart's right-click menu (`prefill` then brings the symbol,
 * the price and day of the bar, and its low and high for the stop).
 *
 * The stop fills itself in from the member's own rule (lib/disciplineGuards.js, prefillStop) until they type one, and the shares
 * from their default size, scaled by the market regime. A trade over their risk limit, or while their own lock is on, needs their
 * own Override first.
 *
 * ⛔ The thesis note: the position has no id until it is saved, so the note is made (or picked) first and linked only once the
 * server has given the position its id; never a made-up reference. `tradeRefType: 'position'`: it lives in j2_positions until it
 * closes, and note_trade_links.py moves the link to the trade then. A link that fails never undoes the position: the form stays
 * open to try the LINK again, and never saves the position twice. A position that fails keeps the note that was made for it: the
 * next try uses that one (until 2026-12-31 every try made another).
 */
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import UIcon from '../../../components/ui/UIcon'
import CompassAssistButton from '../../../components/voice/CompassAssistButton'
import { useIsPaid } from '../../../context/AuthContext'
import { computeDefaultShares, computeSuggestedTarget, prefillStop } from '../lib/disciplineGuards'
import { regimeWord } from '../lib/blocks/regimeWords'
import { stopInProfit } from '../../../lib/journal-2-0'
import { buildWidgetEmbedAttrs } from '../lib/widgetEmbedCore'
import { settleNoteWrite } from '../lib/offline/settleNoteWrite'
import { lastTradeDay, todayET } from '../lib/calendar'
import useJ2SelectedAccount from '../hooks/useJ2SelectedAccount'
import useAccountNote from '../hooks/useAccountNote'
import useEntryGuards from '../hooks/useEntryGuards'
import useJ2SetupStats from '../hooks/useJ2SetupStats'
import useJ2CurrentRegime from '../hooks/useJ2CurrentRegime'
import useInterventions from '../hooks/useInterventions'
import usePreTradeVerdict from '../hooks/usePreTradeVerdict'
import useLogTradeChecklist from '../hooks/useLogTradeChecklist'
import DisciplineLockBanner from './DisciplineLockBanner'
import EntryGuards from './EntryGuards'
import InterventionBanner from './InterventionBanner'
import LogTradeChecklistSlot from './LogTradeChecklistSlot'
import PreTradeVerdictCard from './PreTradeVerdictCard'
import SecuritySymbolInput from './SecuritySymbolInput'
import SetupStatsPanel from './SetupStatsPanel'
import ThesisNoteField from './ThesisNoteField'
import VoiceInputButton from './VoiceInputButton'
import { AreaField, CancelButton, ChoiceField, FormField, FormRow, FormWindow, MainButton, NumberField, PlainButton, SetupField, SideField, TextField } from './formParts'
import f from './formParts.module.css'

const FIVE_DAYS = 5 * 86400
/** The days round the entry, for the chart that goes into the thesis note. */
function chartRound(day) {
  const at = day ? Date.parse(day) : NaN
  return Number.isFinite(at) ? { from: Math.floor(at / 1000) - FIVE_DAYS, to: Math.floor(at / 1000) + FIVE_DAYS } : {}
}

/** Where the stop came from, when the form filled it in. */
function stopHint(rule, side, prefill) {
  const long = side === 'Long'
  if (rule?.mode === 'fixed_percent_distance') return `Set ${rule.percent}% ${long ? 'below' : 'above'} the entry.`
  if (rule?.mode === 'fixed_dollar_risk') return 'Set by your fixed dollar risk.'
  if (rule?.mode === 'bar_low_high' && prefill?.barLow != null && prefill?.barHigh != null) return `Set from the bar’s ${long ? 'low' : 'high'}.`
  return ''
}

export default function AddPositionModal({ settings, onSave, onClose, prefill, accountName, preEntryChecklist = false, accountChoice = null }) {
  const notesId = useId()
  const [symbol, setSymbol] = useState(prefill?.symbol || '')
  const [side, setSide] = useState('Long')
  const [entryDate, setEntryDate] = useState(prefill?.entryDate || todayET())
  const [shares, setShares] = useState('')
  const [sharesTyped, setSharesTyped] = useState(false)
  const [entryPrice, setEntryPrice] = useState(prefill?.entryPrice != null ? String(prefill.entryPrice) : '')
  const [stopPrice, setStopPrice] = useState('')
  const [stopTyped, setStopTyped] = useState(false)
  const [setup, setSetup] = useState('')
  const [notes, setNotes] = useState('')
  const [thesis, setThesis] = useState(null)
  const [wrong, setWrong] = useState(null)              // { field, words }: why it was not saved
  const [saving, setSaving] = useState(false)
  const [linkLeft, setLinkLeft] = useState(null)        // the position is saved, its note is not linked: what a retry needs
  const [linkWords, setLinkWords] = useState('')

  const isPaid = useIsPaid()
  const { accountId } = useJ2SelectedAccount()
  const note = useAccountNote(accountName)
  const { run: runVerdict, verdict, isLoading: verdictLoading, error: verdictError, reset: resetVerdict } = usePreTradeVerdict(accountId)
  // Already moved into profit: it is saved as where the stop is now, and nothing measures the first risk from it.
  const moved = stopInProfit(side, entryPrice, stopPrice)
  const firstStop = moved ? '' : stopPrice
  const guards = useEntryGuards({ settings, accountId, setup, shares, entryPrice, stopPrice: firstStop, side })
  const { stats: setupStats } = useJ2SetupStats(accountId, setup)
  const { regime } = useJ2CurrentRegime()
  const { interventions, dismiss: dismissIntervention } = useInterventions(accountId)
  // The pre-entry checklist only warns. The two "Log trade" doors ask for it (they learn the id of the row they make), the
  // member's own setting turns it on, and the hook keeps the ticks and their one save after the position exists.
  const checklist = useLogTradeChecklist({ preEntryChecklist, kind: 'position', setup })

  const regimeNow = regime?.regime
  const regimeSize = (settings?.regimeSizeMultipliers || {})[regimeNow]
  const defaultStop = settings?.defaultStop

  const close = useCallback(() => { resetVerdict(); onClose?.() }, [resetVerdict, onClose])

  // The stop follows the member's rule until they type their own: when the form opens, on a change of side, and on leaving
  // the shares or the entry.
  const fillStop = () => {
    if (stopTyped) return
    const at = prefillStop({ side, sharesVal: shares, entryVal: entryPrice, defaultStop, barLow: prefill?.barLow, barHigh: prefill?.barHigh })
    if (at !== '') setStopPrice(String(at))
  }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { fillStop() }, [side])
  // So do the shares, from the default size; never over a number the member typed.
  useEffect(() => {
    if (sharesTyped) return
    const size = settings?.defaultSizePct
    const n = computeDefaultShares({ accountSize: settings?.accountSize, defaultSizePct: size != null && regimeSize != null ? size * regimeSize : size, entryPrice })
    if (n != null && n > 0) setShares(String(n))
  }, [entryPrice, settings?.accountSize, settings?.defaultSizePct, regimeSize, sharesTyped])

  const problemWith = () => {
    if (!symbol.trim()) return { field: 'symbol', words: 'Enter a symbol.' }
    if (!(Number(shares) > 0)) return { field: 'shares', words: 'Enter how many shares.' }
    const entry = Number(entryPrice)
    if (!(entry > 0)) return { field: 'entryPrice', words: 'Enter the entry price.' }
    if (!entryDate) return { field: 'entryDate', words: 'Enter the entry date.' }
    if (entryDate > lastTradeDay()) return { field: 'entryDate', words: 'The entry can’t be after today.' }
    if (stopPrice === '') return null
    const stop = Number(stopPrice)
    if (!(stop >= 0)) return { field: 'stopPrice', words: 'A stop can’t be below zero.' }
    return null
  }

  /** Links the note; null when it worked, else what went wrong. */
  const link = async ({ noteId, attrs }) => {
    try {
      const res = await fetch(`/api/j2/notes/${noteId}/embeds`, {
        method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ attrs }),
      })
      if (!res.ok) return String(res.status)
      // ⛔⛔ THE APPEND MOVED THE NOTE'S REVISION. A browser cannot record a revision it was never told, and an unrecorded
      // revision is what makes the offline queue decide somebody else wrote, and fork the member's note against their own
      // trade link. `settleNoteWrite` never throws.
      await settleNoteWrite(noteId, res)
      return null
    } catch (e) {
      console.error('Failed to link thesis note:', e)
      return 'no connection'
    }
  }

  const linkAgain = async () => {
    setLinkWords('')
    const failed = await link(linkLeft)
    if (failed) { setLinkWords(`The note still couldn’t be linked (${failed}). ${linkLeft.symbol} is saved either way.`); return }
    setLinkLeft(null)
    onClose?.()
  }

  /** The id of the thesis note: the picked one, or a new one made from its title. Null when there is none. */
  const thesisNote = async () => {
    if (!thesis) return null
    if (thesis.type === 'existing') return thesis.id
    const res = await fetch('/api/j2/notes', {
      method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: thesis.title.trim(), tags: ['thesis'] }),
    })
    if (!res.ok) throw new Error(`Could not create the thesis note (${res.status})`)
    const id = (await res.json())?.note?.id || null
    // Its research type too, so it is the same as a thesis note made any other way. Best effort: without it the note is still
    // usable. ⛔ But a PUT that SUCCEEDS has moved the revision, and that has to be landed or the next offline drain forks it.
    if (id) {
      setThesis({ type: 'existing', id, title: thesis.title, made: true })
      fetch(`/api/j2/notes/${id}`, {
        method: 'PUT', credentials: 'include', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ properties: { 'builtin:research_type': side === 'Short' ? 'short_thesis' : 'long_thesis' } }),
      }).then(async (r) => (r.ok ? settleNoteWrite(id, r) : null)).catch(() => {})
    }
    return id
  }

  const save = async () => {
    const no = problemWith()
    setWrong(no)
    setLinkWords('')
    if (no) return
    setSaving(true)
    let noteId = null
    try {
      noteId = await thesisNote()
      const position = {
        symbol: symbol.trim().toUpperCase(),
        side,
        entryDate,
        shares: Number(shares),
        entryPrice: Number(entryPrice),
        stopPrice: firstStop === '' ? null : Number(firstStop),
        ...(moved && { raiseToBreakeven: true, breakevenStop: Number(stopPrice) }),
        setup: setup.trim() || null,
        notes: notes.trim() || null,
        // What Compass said, when it was asked: the closed trade carries it on.
        contextAtEntry: verdict?.verdict_id ? { compass_verdict_id: verdict.verdict_id, compass_verdict_label: verdict.label } : {},
      }
      const created = await onSave(position)
      const ticksSaved = await checklist.saveFor(created, position.setup)
      if (noteId && created?.id != null) {
        const left = {
          noteId,
          symbol: position.symbol,
          attrs: buildWidgetEmbedAttrs('chart', { symbol: position.symbol, tf: 'D', ...chartRound(entryDate) },
            { tradeRef: String(created.id), tradeRefType: 'position', caption: 'Thesis for this position' }),
        }
        const failed = await link(left)
        if (failed) {
          setLinkLeft(left)
          setLinkWords(`${position.symbol} is saved, but its thesis note couldn’t be linked (${failed}). Try again, or link it from the note later.`)
          return
        }
      }
      // The form stays open to say so when the ticks could not be saved; and one closed while this was saving does not close
      // another opened since.
      if (ticksSaved && checklist.isOpen()) onClose?.()
    } catch (e) {
      console.error('Failed to save position:', e)
      const made = noteId && (thesis.type === 'new' || thesis.made)
      setWrong({ field: null, words: `Couldn’t save this position. ${made ? 'Its thesis note is in your Notebook, and the next try uses it.' : 'Nothing was changed; try again.'}` })
    } finally {
      setSaving(false)
    }
  }
  const saveTicksAgain = async () => { if ((await checklist.retry()) && checklist.isOpen()) close() }

  const target = computeSuggestedTarget({ side, entryPrice, stopPrice: firstStop, rMultiple: settings?.defaultRMultipleTarget })
  const canCheck = !!(symbol && shares && entryPrice && firstStop)
  const check = () => {
    runVerdict({ symbol: symbol.trim().toUpperCase(), side, shares: Number(shares) || 0, entry_price: Number(entryPrice) || 0, stop_price: Number(stopPrice) || 0, setup: setup || undefined })
    fetch('/api/j2/telemetry', {
      method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ event: 'verdict_embed_run' }),
    }).catch(() => {})
  }

  // What Compass answers is under the fields: shown as it arrives.
  const answer = useRef(null)
  useEffect(() => { if (verdict || verdictLoading || verdictError) answer.current?.scrollIntoView?.({ block: 'nearest' }) }, [verdict, verdictLoading, verdictError])

  const saved = linkLeft || checklist.notSaved
  return (
    <FormWindow
      title="Log open position" note={note} onClose={close} onEdit={() => setWrong(null)}
      problem={wrong?.words || linkWords || checklist.notSaved} mild={!wrong}
      aside={isPaid && !saved && (
        <PlainButton disabled={verdictLoading || !canCheck} title={canCheck ? undefined : 'Needs a symbol, shares, an entry and a stop'}
          onClick={check}>
          <UIcon name="compass" size={14} gold={false} />Check with Compass
        </PlainButton>
      )}
      foot={linkLeft ? (
        <><PlainButton onClick={() => { setLinkLeft(null); onClose?.() }}>Close without linking</PlainButton><MainButton onClick={linkAgain}>Try again</MainButton></>
      ) : checklist.notSaved ? (
        <>
          {checklist.canRetry && <PlainButton onClick={saveTicksAgain} disabled={checklist.retrying}>{checklist.retrying ? 'Trying again…' : 'Try again'}</PlainButton>}
          <MainButton onClick={close}>Done</MainButton>
        </>
      ) : (
        <>
          <CancelButton onClick={close} disabled={saving} />
          <MainButton onClick={save} disabled={saving || guards.blocked}>{saving ? 'Saving…' : 'Save position'}</MainButton>
        </>
      )}
    >
      {accountChoice && <ChoiceField label="Account" {...accountChoice} />}
      <DisciplineLockBanner state={guards.lock} overrideArmed={guards.lockAllowed} onArmOverride={guards.allowLock} />
      {isPaid && <InterventionBanner interventions={interventions} onDismiss={dismissIntervention} />}
      <FormRow>
        <FormField label="Symbol" needed>
          <SecuritySymbolInput value={symbol} onChange={setSymbol} placeholder="e.g. NVDA" autoFocus={!prefill?.symbol} disabled={!!prefill?.symbol} wrong={wrong?.field === 'symbol'} className={f.input} />
        </FormField>
        <SideField value={side} onChange={setSide} />
      </FormRow>
      <FormRow>
        <NumberField label="Shares" needed value={shares} onChange={(v) => { setShares(v); setSharesTyped(true) }} onBlur={fillStop} wrong={wrong?.field === 'shares'}
          hint={settings?.defaultSizePct != null && regimeSize != null && regimeSize !== 1
            && `${regimeSize === 0 ? 'No default size' : `${Math.round(regimeSize * 100)}% of your default size`}: the regime is ${regimeWord(regimeNow) || 'not known'}.`} />
        <NumberField label="Entry price" needed money value={entryPrice} onChange={setEntryPrice} onBlur={fillStop} wrong={wrong?.field === 'entryPrice'} />
      </FormRow>
      <FormRow>
        <NumberField label="Stop price" money value={stopPrice} onChange={(v) => { setStopPrice(v); setStopTyped(true) }} wrong={wrong?.field === 'stopPrice'}
          hint={moved ? 'This stop locks in profit. To see R, add your first stop later in Edit.' : [!stopTyped && stopPrice !== '' && stopHint(defaultStop, side, prefill), target != null && `Target at ${settings.defaultRMultipleTarget}R: $${/* privacy: price */ target.toFixed(2)}.`].filter(Boolean).join(' ')} />
        <TextField label="Entry date" needed type="date" value={entryDate} onChange={setEntryDate} max={lastTradeDay()} wrong={wrong?.field === 'entryDate'} />
      </FormRow>
      <div>
        <SetupField typed value={setup} setups={settings?.setups ?? []} onChange={setSetup} />
        <SetupStatsPanel stats={setupStats} isAPlus={guards.aPlus} />
      </div>
      {checklist.on && <LogTradeChecklistSlot {...checklist.slotProps} />}
      <AreaField label="Notes" id={notesId} value={notes} onChange={setNotes}
        tools={(
          <>
            <VoiceInputButton onTranscript={(said) => setNotes((was) => (was ? `${was} ${said}` : said))} />
            <CompassAssistButton className={f.tool} label={<UIcon name="compass" size={15} gold={false} />} ariaLabel="Talk it through with Compass"
              pageHint={['a new position', symbol, setup && `setup ${setup}`, entryPrice && `entry $${/* privacy: price */ entryPrice}`].filter(Boolean).join(', ')} />
          </>
        )} />
      <ThesisNoteField value={thesis} onChange={setThesis} />
      <EntryGuards {...guards} />
      {isPaid && <div ref={answer} className={f.answer}><PreTradeVerdictCard verdict={verdict} isLoading={verdictLoading} error={verdictError} /></div>}
    </FormWindow>
  )
}
