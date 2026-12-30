/**
 * "Tag recent trades": the last 20 closed trades one after the other, each with its mistakes and how it felt to pick. Save
 * writes the tags of this trade and goes on to the next; Skip goes on without writing. After the last one `onComplete` runs,
 * and the page reads its numbers again.
 *
 *   - The tags to pick are the account's own; an account that has none gets the Journal's standard lists.
 *   - A trade whose tags did not save stays on screen, with the tags as they were picked.
 *   - Closed halfway, the Journal reads its numbers again too: the tags saved until then are in them.
 */
import { useCallback, useEffect, useState } from 'react'
import { useSWRConfig } from 'swr'
import { dateWord, moneySigned } from '../../../../lib/journal-2-0'
import Waiting from '../../board/Waiting'
import { useFeatureFlag } from '../../featureFlags'
import useJ2Settings from '../../hooks/useJ2Settings'
import useTagSuggestions from '../../hooks/useTagSuggestions'
import { invalidateJournal } from '../../lib/invalidateJournal'
import tagWords from '../../lib/tagWords'
import LoadFailed from '../LoadFailed'
import TagChipPicker from '../TagChipPicker'
import { FormWindow, MainButton, PlainButton } from '../formParts'
import { toneOf } from '../analytics/partWords'
import { Nothing } from '../analytics/parts'
import p from '../analytics/parts.module.css'
import TagSuggestions from '../trade/TagSuggestions'
import s from './RapidTagFlow.module.css'

// The Journal's standard lists, as in PortfolioSettingsModal.jsx (STANDARD_MISTAKES / STANDARD_EMOTIONS): change both.
const STANDARD_MISTAKES = [
  'overtrading', 'FOMO', 'chasing', 'early_exit', 'late_entry',
  'no_stop', 'oversized', 'countertrend', 'revenge', 'ignored_thesis',
  'added_to_loser', 'cut_winner', 'broke_loss_rule', 'broke_size_rule',
  'broke_checklist', 'boredom', 'hesitation',
]
const STANDARD_EMOTIONS = [
  'confident', 'anxious', 'greedy', 'fearful', 'calm', 'frustrated',
  'euphoric', 'bored', 'disciplined', 'impulsive', 'patient', 'rushed',
  'focused', 'distracted', 'revenge-driven',
]
const MAX_TRADES = 20

/** The picker in words ("early_exit" reads "Early exit"); what is picked is kept as the tag itself. */
function Picker({ label, tags, picked, onChange }) {
  const all = [...tags, ...picked.filter((t) => !tags.includes(t))]
  return (
    <div>
      <p className={s.label}>{label}</p>
      <TagChipPicker label={label} available={tags.map(tagWords)} selected={picked.map(tagWords)} onChange={(words) => onChange(words.map((w) => all.find((t) => tagWords(t) === w)))} />
    </div>
  )
}

export default function RapidTagFlow({ open, onClose, onComplete }) {
  const { settings, accountId } = useJ2Settings()
  const [trades, setTrades] = useState(null)   // null while they are read
  const [unread, setUnread] = useState(null)   // why they could not be read
  const [index, setIndex] = useState(0)
  const [draft, setDraft] = useState(null)     // what is picked for one trade: { id, wrong, felt }
  const [saving, setSaving] = useState(false)
  const [unsaved, setUnsaved] = useState(null) // the trade whose tags did not save
  const [wrote, setWrote] = useState(false)    // some tags were saved
  const { mutate } = useSWRConfig()
  const leave = (then, saved = wrote) => { if (saved) invalidateJournal(mutate); then?.() }

  const read = useCallback(async (still = () => true) => {
    const query = new URLSearchParams({ ...(accountId ? { account_id: accountId } : {}), limit: String(MAX_TRADES) })
    try {
      const res = await fetch(`/api/j2/trades?${query}`, { credentials: 'include' })
      if (!res.ok) throw new Error(`${res.status}`)
      const data = await res.json()
      if (!still()) return
      setUnread(null)
      setTrades((Array.isArray(data?.trades) ? data.trades : []).slice(0, MAX_TRADES))
    } catch (e) {
      if (still()) setUnread(e)
    }
  }, [accountId])
  useEffect(() => {
    if (!open) return undefined
    let live = true
    read(() => live)
    return () => { live = false }
  }, [open, read])

  const trade = trades?.[index] || null
  const suggest = useFeatureFlag('tagSuggest')
  const { suggestions } = useTagSuggestions(suggest && trade ? trade.id : null)
  if (!open) return null

  if (!trade) {
    return (
      <FormWindow title="Tag recent trades" onClose={onClose} width={520} foot={<PlainButton onClick={onClose}>Close</PlainButton>}>
        {unread
          ? <LoadFailed what="your trades" error={unread} onRetry={() => read()} />
          : trades === null ? <Waiting kind="list" n={4} /> : <Nothing>No closed trades to tag yet.</Nothing>}
      </FormWindow>
    )
  }

  const last = index >= trades.length - 1
  const picked = draft?.id === trade.id ? draft : { id: trade.id, wrong: trade.mistakeTags || [], felt: trade.emotionTags || [] }
  const pick = (key, list) => setDraft({ ...picked, [key]: list })
  const add = (key) => (tag) => { if (!picked[key].includes(tag)) pick(key, [...picked[key], tag]) }
  const next = (saved) => (last ? leave(onComplete || onClose, saved) : setIndex(index + 1))
  const save = async () => {
    setSaving(true)
    setUnsaved(null)
    try {
      const res = await fetch(`/api/j2/trades/${encodeURIComponent(trade.id)}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, credentials: 'include',
        body: JSON.stringify({ mistakeTags: picked.wrong, emotionTags: picked.felt }),
      })
      if (!res.ok) throw new Error(`${res.status}`)
      setSaving(false)
      setWrote(true)
      next(true)
    } catch {
      setSaving(false)
      setUnsaved(trade.id)
    }
  }

  const result = trade.pnlDollarNet ?? trade.pnlDollar
  const mistakes = settings?.mistakeTags?.length ? settings.mistakeTags : STANDARD_MISTAKES
  const feelings = settings?.emotionTags?.length ? settings.emotionTags : STANDARD_EMOTIONS
  return (
    <FormWindow
      title="Tag recent trades" onClose={() => leave(onClose)} width={520}
      problem={unsaved === trade.id ? 'These tags could not be saved. They are still picked here: try again.' : ''}
      aside={<span className={s.place} aria-live="polite">{index + 1} of {trades.length}</span>}
      foot={(
        <>
          <PlainButton disabled={saving} onClick={() => next()}>{last ? 'Finish' : 'Skip'}</PlainButton>
          <MainButton disabled={saving} onClick={save}>{saving ? 'Saving…' : last ? 'Save and finish' : 'Save and next'}</MainButton>
        </>
      )}
    >
      <div className={s.trade}>
        <span className={s.symbol}>{trade.symbol}</span>
        {Number.isFinite(result) && <span data-private className={p.value} data-tone={toneOf(result)}>{moneySigned(result)}</span>}
        <span className={s.about}>{[trade.side, trade.exitDate && `closed ${dateWord(trade.exitDate)}`].filter(Boolean).join(', ')}</span>
      </div>
      <TagSuggestions suggestions={suggestions} currentMistakes={picked.wrong} currentEmotions={picked.felt} onAcceptMistake={add('wrong')} onAcceptEmotion={add('felt')} />
      <Picker label="What went wrong" tags={mistakes} picked={picked.wrong} onChange={(list) => pick('wrong', list)} />
      <Picker label="How it felt" tags={feelings} picked={picked.felt} onChange={(list) => pick('felt', list)} />
    </FormWindow>
  )
}
