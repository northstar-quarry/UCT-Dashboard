/**
 * "My metrics": the cards a member chose, and figures of their own (KPIs) worked out from a formula.
 *
 *   - Every card and KPI comes from ONE request, GET /api/j2/metrics?keys=…&kpi=name:formula, with the page's filters, so a
 *     figure here is the figure of every other section. A card with dates of its own asks for `key@period`.
 *   - The cards show results only. Their dates, their order and taking one away appear after Edit; a new KPI is made in a
 *     window. On a board both stand in the card's own "…".
 *   - The choice is saved in the preference `j2_custom_dashboard`: `{ cards: [key | { key, period }], kpis: [{ name, expr,
 *     period }] }`. It cannot be edited before it is read, or when it could not be read: a save would replace it.
 */
import { useMemo, useRef, useState } from 'react'
import ChoiceMenu from '../../../../components/chart/ChoiceMenu'
import UIcon from '../../../../components/ui/UIcon'
import useMobileSWR from '../../../../hooks/useMobileSWR'
import usePreferences, { parsePref } from '../../../../hooks/usePreferences'
import MenuButton from '../../board/MenuButton'
import Waiting from '../../board/Waiting'
import useCardMenu from '../../lib/cardMenu'
import ConfirmModal from '../ConfirmModal'
import LoadFailed from '../LoadFailed'
import { Figure, Figures, Nothing, Part } from '../analytics/parts'
import p from '../analytics/parts.module.css'
import KpiWindow from './KpiWindow'
import MetricBody from './MetricBody'
import { isDollars, METRIC_HELP, METRIC_NAMES, OWN_DATES, PERIODS, periodWords } from './metricWords'
import s from './MetricsDashboard.module.css'

const REGISTRY = '/api/j2/metrics/registry'
const fetcher = (url) => fetch(url, { credentials: 'include' }).then((r) => {
  if (!r.ok) throw new Error(`${r.status}`)
  return r.json()
})
const ONCE = { revalidateOnFocus: false, refreshInterval: 0 }

const DEFAULT_STATE = { cards: ['consistency', 'payoff_kelly', 'time_intel'], kpis: [] }
/** A saved card is a key, or a key with its own dates. */
const cardOf = (c) => (typeof c === 'string' ? { key: c, period: '' } : { key: c.key, period: c.period || '' })
const cardToken = (c) => (c.period ? `${c.key}@${c.period}` : c.key)
const kpiToken = (k) => (k.period ? `${k.name}@${k.period}` : k.name)

/** A KPI has no unit: two decimals, more where the figure is small. */
const plain = (v) => Number(v).toLocaleString('en-US', { maximumFractionDigits: Math.abs(v) < 1 ? 4 : 2 })
/** Why a formula does not work, in words (metrics_registry.py eval_kpi_expr). */
function whyNot(error) {
  const unknown = /unknown variable '([^']*)'/.exec(error)
  if (unknown) return `“${unknown[1]}” is not a name a formula can use.`
  return 'This formula does not work. Look at its brackets and signs.'
}

export default function MetricsDashboard({ apiParams }) {
  const { prefs, setPref, loading, readFailed } = usePreferences()
  const saved = prefs.j2_custom_dashboard
  const { cards, kpis } = useMemo(() => {
    const state = parsePref(saved, DEFAULT_STATE)
    return { cards: (Array.isArray(state.cards) ? state.cards : DEFAULT_STATE.cards).map(cardOf), kpis: Array.isArray(state.kpis) ? state.kpis : [] }
  }, [saved])
  const [editing, setEditing] = useState(false)
  const [kpiOpen, setKpiOpen] = useState(null)      // { kpi } while the window is open: null for a new one
  const [removing, setRemoving] = useState(null)    // the KPI whose removal is asked about
  const dragged = useRef(null)

  const { data: listed, error: listError, mutate: rereadList } = useMobileSWR(REGISTRY, fetcher, ONCE)
  const registry = Array.isArray(listed) ? listed : []
  const names = registry.find((r) => r.key === 'custom')?.vocabulary || []
  const nameOf = (key) => METRIC_NAMES[key] || registry.find((r) => r.key === key)?.title || key

  const url = useMemo(() => {
    if (!cards.length && !kpis.length) return null
    const params = new URLSearchParams()
    for (const [k, v] of Object.entries(apiParams || {})) if (v != null && v !== '') params.set(k, String(v))
    params.set('keys', cards.map(cardToken).join(','))
    for (const k of kpis) params.append('kpi', `${kpiToken(k)}:${k.expr}`)
    return `/api/j2/metrics?${params.toString()}`
  }, [apiParams, cards, kpis])
  const { data, error, mutate } = useMobileSWR(loading ? null : url, fetcher, { ...ONCE, keepPreviousData: true })

  const canEdit = !loading && !readFailed
  const save = (next) => setPref('j2_custom_dashboard', { cards, kpis, ...next })
  const menu = useMemo(() => (canEdit ? [
    { label: 'Edit my metrics', icon: 'sliders', run: () => setEditing(true) },
    { label: 'Add a KPI', icon: 'plus', run: () => setKpiOpen({ kpi: null }) },
  ] : []), [canEdit])
  const inCard = useCardMenu(menu)

  const place = (key, to) => {
    const from = cards.findIndex((c) => c.key === key)
    if (from < 0 || to < 0 || to >= cards.length || from === to) return
    const next = [...cards]
    next.splice(to, 0, ...next.splice(from, 1))
    save({ cards: next })
  }
  const saveKpi = (kpi) => {
    const was = kpiOpen.kpi
    save({ kpis: was ? kpis.map((k) => (k.name === was.name ? kpi : k)) : [...kpis, kpi] })
    setKpiOpen(null)
  }

  if (loading) return <Waiting kind="part" />

  const more = registry.filter((r) => r.key !== 'custom' && !cards.some((c) => c.key === r.key))
  const byName = Object.fromEntries((data?.custom || []).map((r) => [r.name, r]))
  const empty = !cards.length && !kpis.length
  const addCard = more.length > 0 && <MenuButton label="Add a card" title="Add a card" icon="plus" size={13} className={p.btn} items={more.map((r) => ({ label: nameOf(r.key), run: () => save({ cards: [...cards, { key: r.key, period: '' }] }) }))}>Add a card</MenuButton>
  const buttons = canEdit && !editing && !inCard && (
    <>
      <button type="button" className={p.quiet} onClick={() => setKpiOpen({ kpi: null })}><UIcon name="plus" size={13} gold={false} />Add KPI</button>
      <button type="button" className={p.btn} onClick={() => setEditing(true)}>Edit</button>
    </>
  )

  return (
    <>
      {editing && (
        <div className={s.bar}>
          {addCard}
          <button type="button" className={p.btn} onClick={() => setKpiOpen({ kpi: null })}><UIcon name="plus" size={13} gold={false} />Add KPI</button>
          <button type="button" className={`${p.btn} ${s.done}`} data-main="" onClick={() => setEditing(false)}>Done</button>
        </div>
      )}
      {readFailed && <LoadFailed what="the cards you chose" error={new Error('preferences')} />}
      {error && <LoadFailed what="your metrics" error={error} onRetry={mutate} stale={!!data} />}
      {empty && !editing && <Nothing action={canEdit && <>{addCard}<button type="button" className={p.quiet} onClick={() => setKpiOpen({ kpi: null })}>Add KPI</button></>}>No cards yet.</Nothing>}

      {(!error || data || editing) && cards.map((c, i) => {
        const name = nameOf(c.key)
        const result = data?.metrics?.[cardToken(c)]
        return (
          <Part
            key={c.key} title={name} data-card={c.key} data-editing={editing || undefined}
            help={editing ? null : METRIC_HELP[c.key]} hint={editing ? null : periodWords(c.period)}
            draggable={editing || undefined}
            onDragStart={editing ? () => { dragged.current = c.key } : undefined}
            onDragOver={editing ? (e) => e.preventDefault() : undefined}
            onDrop={editing ? (e) => { e.preventDefault(); place(dragged.current, i) } : undefined}
            right={editing ? (
              <>
                {!OWN_DATES.includes(c.key) && <ChoiceMenu ariaLabel={`Dates of ${name}`} value={c.period} options={PERIODS} onChange={(period) => save({ cards: cards.map((x) => (x.key === c.key ? { ...x, period } : x)) })} />}
                <button type="button" className={p.icon} disabled={i === 0} aria-label={`Move ${name} up`} title="Move up" onClick={() => place(c.key, i - 1)}><UIcon name="chevronUp" size={14} gold={false} /></button>
                <button type="button" className={p.icon} disabled={i === cards.length - 1} aria-label={`Move ${name} down`} title="Move down" onClick={() => place(c.key, i + 1)}><UIcon name="chevronDown" size={14} gold={false} /></button>
                <button type="button" className={p.icon} aria-label={`Take ${name} away`} title="Take away" onClick={() => save({ cards: cards.filter((x) => x.key !== c.key) })}><UIcon name="x" size={14} gold={false} /></button>
              </>
            ) : i === 0 ? buttons || null : null}
          >
            {!data ? (!error && <Waiting kind="line" />) : result === undefined && !data.unknownKeys?.includes(cardToken(c)) ? <Waiting kind="line" /> : <MetricBody metric={c.key} data={result} />}
          </Part>
        )
      })}

      {kpis.length > 0 && (!error || data || editing) && (
        <Part title="My KPIs" right={cards.length ? null : buttons || null}>
          {editing ? (
            <ul className={s.kpis}>
              {kpis.map((k) => (
                <li key={k.name}>
                  <span className={s.kpiName}>{k.name}<code>{k.expr}</code></span>
                  <button type="button" className={p.quiet} aria-label={`Change ${k.name}`} onClick={() => setKpiOpen({ kpi: k })}>Change</button>
                  <button type="button" className={p.icon} aria-label={`Remove ${k.name}`} title="Remove" onClick={() => setRemoving(k)}><UIcon name="x" size={14} gold={false} /></button>
                </li>
              ))}
            </ul>
          ) : (
            <Figures>
              {kpis.map((k) => {
                const r = byName[kpiToken(k)]
                return <Figure key={k.name} label={k.name} value={r?.error || r?.value == null ? '—' : plain(r.value)} money={isDollars(k.expr)} note={r?.error ? whyNot(r.error) : periodWords(k.period)} />
              })}
            </Figures>
          )}
        </Part>
      )}

      {kpiOpen && <KpiWindow kpi={kpiOpen.kpi} taken={kpis.map((k) => k.name)} names={names} namesError={listError} onNames={rereadList} onSave={saveKpi} onClose={() => setKpiOpen(null)} />}
      {removing && (
        <ConfirmModal
          title={`Remove “${removing.name}”?`} body="Its formula goes with it. Your trades stay as they are." confirmLabel="Remove the KPI"
          onConfirm={() => { save({ kpis: kpis.filter((k) => k.name !== removing.name) }); setRemoving(null) }} onClose={() => setRemoving(null)}
        />
      )}
    </>
  )
}
