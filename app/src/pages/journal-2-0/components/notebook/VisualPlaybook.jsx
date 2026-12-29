/**
 * Wave 13 lane 13I-2 — the visual playbook: the member's tagged chart blocks as a grid ("my
 * VCPs", "my breakouts"), each card with its frozen chart, its frozen fingerprint and the
 * outcome of the trade it planned, plus the stats of whatever slice the filters leave.
 *
 * The SERVER owns every number (`api/services/journal_two/visual_playbook.py`): the cards, the
 * outcome join on 13A's stable trade_ref, the slice stats from the per-setup authority, and the
 * R3 sample band. This file builds the query and shows the answer. ⛔ A failed read THROWS so
 * SWR carries an error — a swallowed failure would render as "no charts", a claim about the
 * member's playbook the server never made (the swallowedFetch census, TERM-033).
 *
 * R3 (ruling): under 10 trades the stats read "too few to judge" and sit behind a reveal;
 * 10-24 read "thin sample" with a range; 25 and up are shown plainly.
 *
 * The regime filter reads 13E's frozen entry context (wave 14 playbook fixes): it is offered, with
 * its `values` and their counts, when the server answers `regime.available`.
 *
 * ⛔ IT OPENS ON THE WHOLE PLAYBOOK (wave 14 playbook fixes, item 2). Opened from a chart's
 * fingerprint panel it used to PRE-SELECT that chart's own setup tag, so a member with five
 * tagged charts saw three (13I-2's walk recorded `cards_unfiltered: 3` and blamed indexing
 * timing; its own screenshot shows "VCP (3)" selected). The chart's tag is now a one-tap
 * shortcut beside the filters, never an invisible starting filter.
 *
 * Opened as a window from the fingerprint panel; `VisualPlaybookBody` is what it holds. Setup and
 * outcome are on the bar; the rest is behind "Filter".
 */
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import useSWR from 'swr'
import ChoiceMenu from '../../../../components/chart/ChoiceMenu'
import { dateWord } from '../../../../lib/journal-2-0/format'
import { notePath } from '../../../../hooks/useNoteBacklinks'
import InAppLink from '../../../../components/InAppLink'
import LoadFailed from '../LoadFailed'
import PoliteStatus from './PoliteStatus'
import { notebookFlag } from '../../lib/offline/notebookFlags'
import { SETUP_FAMILIES, canonicalSetupTag, tagsInFamily } from '../../lib/setupTagMap'
import { FIELD_LABELS, formatFingerprintValue } from '../../lib/fingerprintChecklist'
import { regimeWord } from '../../lib/blocks/regimeWords'
import Window from './library/Window'
import p from './library/parts.module.css'
import s from './page.module.css'
import styles from './VisualPlaybook.module.css'

export const VISUAL_PLAYBOOK_FLAG = 'notebook_visual_playbook_enabled'
const BASE = '/api/j2/notebook-visual-playbook'

/** The fingerprint ranges the filter bar offers: field, which bound, and its words. */
export const RANGE_INPUTS = Object.freeze([
  { field: 'rs_rank', bound: 'min', label: 'RS rank at least' },
  { field: 'base_depth_pct', bound: 'max', label: 'Base depth at most (%)' },
  { field: 'adr_pct', bound: 'min', label: 'ADR at least (%)' },
  { field: 'pole_pct', bound: 'min', label: 'Prior run at least (%)' },
])

const CARD_FIELDS = ['rs_rank', 'base_depth_pct', 'adr_pct', 'pole_pct']
const TIMEFRAME_WORDS = { D: 'Daily', W: 'Weekly', M: 'Monthly' }
const timeframeWord = (t) => TIMEFRAME_WORDS[t] || t
const OUTCOME_WORDS = { win: 'Win', loss: 'Loss', breakeven: 'Breakeven', none: 'No trade linked' }
// O8: the regime's word is lib/blocks/regimeWords.js's (amber is read as Yellow), by own key. An id that
// map does not hold is not a regime this client can name: it is "Unknown", never the raw id.
const regimeLabel = (r) => regimeWord(r) ?? 'Unknown'

async function getJson(url) {
  const res = await fetch(url, { credentials: 'include' })
  if (!res.ok) {
    const err = new Error(`Playbook request failed (${res.status})`)
    err.status = res.status
    throw err
  }
  return res.json()
}

/** The query string for a filter state. Pure, so the rail can read it. */
export function buildPlaybookQuery({ setupChoice = '', outcome = '', timeframe = '', ranges = {}, regime = '' } = {}) {
  const q = new URLSearchParams()
  if (setupChoice.startsWith('tag:')) q.append('setup', setupChoice.slice(4))
  else if (setupChoice.startsWith('family:')) for (const t of tagsInFamily(setupChoice.slice(7))) q.append('setup', t)
  if (outcome) q.set('outcome', outcome)
  if (timeframe) q.set('timeframe', timeframe)
  if (regime) q.set('regime', regime)
  for (const { field, bound } of RANGE_INPUTS) {
    const raw = ranges[field]
    if (raw === '' || raw == null) continue
    const n = Number(raw)
    if (!Number.isFinite(n)) continue
    q.append('range', bound === 'min' ? `${field}:${n}:` : `${field}::${n}`)
  }
  const s = q.toString()
  return s ? `?${s}` : ''
}

const pct = (v) => (v == null ? '—' : `${Math.round(v * 100)}%`)
export const LEFT_OUT = 'left out of your statistics'
const rFmt = (v) => (v == null ? '—' : `${v > 0 ? '+' : ''}${Number(v).toFixed(2)}R`)

function SliceStats({ stats }) {
  const [revealed, setRevealed] = useState(false)
  if (!stats) return null
  const few = stats.band === 'too_few'
  const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`
  return (
    <section className={p.stack} aria-label="This slice" data-testid="slice-stats" data-band={stats.band} data-tour="vp-stats">
      <p className={styles.statHead}>
        {count(stats.trades, 'trade')} from {count(stats.charts, 'chart')}
        {stats.unlinkedCharts ? `, ${stats.unlinkedCharts} with no trade linked yet` : ''}
        {stats.wording ? `, ${stats.wording}` : ''}.
        {few && stats.trades > 0 && (
          <> <button type="button" className={p.link} aria-expanded={revealed} onClick={() => setRevealed((v) => !v)}>
            {revealed ? 'Hide the numbers' : 'Show the numbers anyway'}
          </button></>
        )}
      </p>
      {(few ? revealed && stats.trades > 0 : true) && (
        <dl className={styles.figures}>
          <div><dt>Win rate</dt><dd>{pct(stats.winRate)}</dd>
            {stats.winRateRange && <dd className={styles.range}>likely {pct(stats.winRateRange[0])} to {pct(stats.winRateRange[1])}</dd>}</div>
          <div><dt>Average R</dt><dd>{rFmt(stats.avgR)}</dd>
            {stats.avgRRange && <dd className={styles.range}>likely {rFmt(stats.avgRRange[0])} to {rFmt(stats.avgRRange[1])}</dd>}</div>
          <div><dt>Results</dt><dd>{stats.wins} won, {stats.losses} lost{stats.breakeven ? `, ${stats.breakeven} even` : ''}</dd></div>
        </dl>
      )}
    </section>
  )
}

function Card({ card }) {
  const day = card.asOf ? dateWord(card.asOf) : ''
  const alt = `${card.symbol} ${card.timeframe} chart as of ${day || 'unknown day'}`
  const primary = card.trades[0]
  const [lost, setLost] = useState(false)   // the picture's address no longer answers
  // The regime is named only where the server recorded one; "not known" is said, never guessed.
  const facts = [
    ...CARD_FIELDS.map((f) => [FIELD_LABELS[f], formatFingerprintValue(f, card.values?.[f])]),
    ...(card.regime ? [['Regime at entry', regimeWord(card.regime.value) ?? null]] : []),
  ]
  return (
    <li className={styles.card} data-testid="playbook-card" data-outcome={card.outcome}>
      {card.image?.url && !lost ? (
        <img className={styles.cardImg} src={card.image.url} alt={alt} loading="lazy" onError={() => setLost(true)}
          width={card.image.w || undefined} height={card.image.h || undefined} />
      ) : (
        <div className={styles.cardImgEmpty} role="img" aria-label={`${alt}: ${lost ? 'the picture did not load' : 'no frozen image yet'}`}>
          {lost ? 'The picture did not load' : 'No frozen image yet'}
        </div>
      )}
      <div className={styles.cardBody}>
        <p className={styles.cardTitle}>
          <span className={styles.sym}>{card.symbol}</span>
          <span className={styles.tag}>{card.setupTag}</span>
          {/* The SERVER says which card is the sample's (`example`); never inferred here. */}
          {card.example && <span className={s.word} data-example="">Example</span>}
          <span className={styles.when}>{day}{day && card.timeframe ? ', ' : ''}{timeframeWord(card.timeframe)}</span>
        </p>
        <p className={`${styles.outcome} ${styles[`o_${card.outcome}`] || ''}`} data-tour="vp-card-outcome">
          {OUTCOME_WORDS[card.outcome]}
          {primary ? ` · ${rFmt(primary.rMultiple)}` : ''}
          {card.trades.length > 1 ? ` · ${card.trades.length} trades` : ''}
          {/* a trade the member left out of their statistics is shown, and is in none of the numbers above */}
          {primary?.excluded ? ` · ${LEFT_OUT}` : ''}
        </p>
        <ul className={styles.cardFields} aria-label="Fingerprint" data-tour="vp-card-fields">
          {card.fingerprintAsOf || facts.some(([, v]) => v != null)
            ? facts.map(([name, value]) => (
              <li key={name}>{name} {value != null ? <b>{value}</b> : <><span aria-hidden="true">—</span><span className="sr-only">not known</span></>}</li>
            ))
            : <li>Not fingerprinted yet</li>}
        </ul>
        <InAppLink className={styles.noteLink} href={notePath(card.noteId)}>{card.noteTitle || 'Untitled note'}</InAppLink>
      </div>
    </li>
  )
}

export function VisualPlaybookBody({ initialSetup = null, landOnSetup = false }) {
  const tag = canonicalSetupTag(initialSetup)
  const bodyRef = useRef(null)
  const landedRef = useRef(false)
  // ⛔ '' — the WHOLE playbook. Never `tag:${tag}` (see the file header, item 2).
  const [setupChoice, setSetupChoice] = useState('')
  const [outcome, setOutcome] = useState('')
  const [timeframe, setTimeframe] = useState('')
  const [regime, setRegime] = useState('')
  const [ranges, setRanges] = useState({})
  const [filtering, setFiltering] = useState(false)
  const filtersId = useId()
  const query = buildPlaybookQuery({ setupChoice, outcome, timeframe, ranges, regime })
  // Typing a number fetches once it settles, not per keystroke.
  const [settled, setSettled] = useState(query)
  useEffect(() => {
    const t = setTimeout(() => setSettled(query), 300)
    return () => clearTimeout(t)
  }, [query])

  const { data, error, isLoading, mutate } = useSWR(`${BASE}/cards${settled}`, getJson, { revalidateOnFocus: false, keepPreviousData: true })
  const facets = data?.facets || { setups: {}, timeframes: {} }
  const tagOptions = useMemo(() => Object.keys(facets.setups || {}).sort(), [facets.setups])
  const regimeInfo = data?.regime
  const totalTagged = Object.values(facets.setups || {}).reduce((a, n) => a + n, 0)

  // Lane KEYS3 (Q22): opened from a chart (`landOnSetup`), focus lands on that chart's own
  // shortcut, "Only this chart's setup", once the playbook has loaded: it is what the chart's
  // door is for, and it sat behind the Close button and nine filter fields. Once per opening,
  // and only while focus is still on the sheet itself or outside it: a member who has
  // already moved inside the sheet keeps their place. The filters are one Shift+Tab back.
  const scopeShown = Boolean(tag && data && setupChoice === '')
  useEffect(() => {
    if (!landOnSetup || !scopeShown || landedRef.current) return
    landedRef.current = true
    const btn = bodyRef.current?.querySelector('[data-scope-only]')
    const dlg = bodyRef.current?.closest('[role="dialog"]')
    const at = document.activeElement
    // inside the sheet and not on the sheet itself: the member (or a tour) put it there
    const moved = Boolean(dlg && at && at !== dlg && dlg.contains(at))
    if (btn && !moved) btn.focus()
  }, [landOnSetup, scopeShown])

  const setupOptions = [
    { value: '', label: 'All setups' },
    ...tagOptions.map((t) => ({ value: `tag:${t}`, label: `${t} (${facets.setups[t]})` })),
    ...(setupChoice.startsWith('tag:') && !tagOptions.includes(setupChoice.slice(4)) ? [{ value: setupChoice, label: `${setupChoice.slice(4)} (0)` }] : []),
    ...SETUP_FAMILIES.map((f) => ({ value: `family:${f}`, label: `All ${f}` })),
  ]
  const more = Boolean(timeframe || regime || RANGE_INPUTS.some(({ field }) => ranges[field]))
  const clear = () => { setSetupChoice(''); setOutcome(''); setTimeframe(''); setRegime(''); setRanges({}) }

  return (
    <div className={styles.body} data-testid="visual-playbook" ref={bodyRef}>
      <form aria-label="Filter your playbook" onSubmit={(e) => e.preventDefault()} data-tour="vp-filters">
        <div className={p.bar}>
          <ChoiceMenu ariaLabel="Setup" value={setupChoice} onChange={setSetupChoice} options={setupOptions} />
          <ChoiceMenu ariaLabel="Outcome" value={outcome} onChange={setOutcome}
            options={[{ value: '', label: 'Any outcome' }, ...Object.entries(OUTCOME_WORDS).map(([value, label]) => ({ value, label }))]} />
          <button type="button" className={`${p.btn} ${p.ghost}`} aria-expanded={filtering} aria-controls={filtersId}
            onClick={() => setFiltering((on) => !on)}>
            Filter{more && <><span className={p.dot} aria-hidden="true" /><span className="sr-only">, in use</span></>}
          </button>
          {/* Opened from a chart: that chart's own setup is one press away; "All setups" is the way back. */}
          {tag && data && setupChoice === '' && (
            <button type="button" className={`${p.btn} ${p.ghost}`} data-scope-only="" onClick={() => setSetupChoice(`tag:${tag}`)}>
              Only this chart’s setup ({tag})
            </button>
          )}
          {query && <button type="button" className={`${p.btn} ${p.ghost}`} onClick={clear}>Clear</button>}
        </div>
        <div id={filtersId} className={styles.filters} hidden={!filtering}>
          <div className={p.setting}>
            <span className={p.settingName}>Timeframe</span>
            <ChoiceMenu ariaLabel="Timeframe" value={timeframe} onChange={setTimeframe}
              options={[{ value: '', label: 'Any' }, ...Object.keys(facets.timeframes || {}).sort().map((t) => ({ value: t, label: timeframeWord(t) }))]} />
          </div>
          {regimeInfo?.available && (
            <div className={p.setting}>
              <span className={p.settingName}>Market regime at entry</span>
              <ChoiceMenu ariaLabel="Market regime at entry" value={regime} onChange={setRegime}
                options={[{ value: '', label: 'Any' }, ...(regimeInfo.values || []).map((r) => ({ value: r, label: `${regimeLabel(r)} (${regimeInfo.facets?.[r] ?? 0})` }))]} />
            </div>
          )}
          {RANGE_INPUTS.map(({ field, label }) => (
            <label key={field} className={p.setting}>
              <span className={p.settingName}>{label}</span>
              <input className={`${p.input} ${styles.number}`} type="number" inputMode="decimal" value={ranges[field] ?? ''}
                onChange={(e) => { const typed = e.target.value; setRanges((r) => ({ ...r, [field]: typed })) }} />
            </label>
          ))}
        </div>
      </form>

      {error && <LoadFailed what="your playbook" error={error} onRetry={() => mutate()} />}
      {isLoading && !data && <p className={p.note} role="status">Loading your playbook…</p>}

      {/* FIN-A11Y (review R4, M-16): a filter changes the grid silently; say how many it leaves. */}
      <PoliteStatus data-vp-count=""
        text={data ? `${data.cards.length} tagged ${data.cards.length === 1 ? 'chart matches' : 'charts match'}.` : ''} />
      {data && (
        <>
          <SliceStats key={settled} stats={data.stats} />
          {Object.entries(data.excludedMissing || {}).map(([f, n]) => (
            <p key={f} className={p.note}>
              {n} {n === 1 ? 'chart was' : 'charts were'} left out: no {FIELD_LABELS[f] || f} in the fingerprint.
            </p>
          ))}
          {regimeInfo?.available && regimeInfo.selected && regimeInfo.excludedUnknown > 0 && (
            <p className={p.note}>
              {regimeInfo.excludedUnknown} {regimeInfo.excludedUnknown === 1 ? 'chart was' : 'charts were'} left out: no market regime was frozen at {regimeInfo.excludedUnknown === 1 ? 'its' : 'their'} entry.
            </p>
          )}
          {data.pending > 0 && <p className={p.note}>{data.pending} more charts are still being fingerprinted.</p>}
          {data.cards.length ? (
            <ul className={styles.grid} aria-label="Tagged charts" data-tour="vp-grid">
              {data.cards.map((c) => <Card key={`${c.noteId}/${c.embedKey}`} card={c} />)}
            </ul>
          ) : null}
          {/* Decided on the member's OWN charts: a sample card beside this is not theirs. */}
          {data.cards.some((c) => !c.example) ? null : (
            <p className={p.note}>
              {totalTagged ? 'No tagged chart matches.' : 'Tag a chart in a note with its setup (under the chart) and it shows here.'}
            </p>
          )}
        </>
      )}
    </div>
  )
}

export default function VisualPlaybook({ open, onClose, initialSetup = null, landOnSetup = false }) {
  if (!open || notebookFlag(VISUAL_PLAYBOOK_FLAG) !== true) return null
  return (
    <Window open onClose={onClose} title="Visual playbook" maxWidth={1000} steady>
      <VisualPlaybookBody initialSetup={initialSetup} landOnSetup={landOnSetup} />
    </Window>
  )
}
