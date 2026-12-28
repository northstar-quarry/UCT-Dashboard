import { createElement, useCallback, useEffect, useId, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import ChoiceMenu from '../../../../../components/chart/ChoiceMenu'
import UIcon from '../../../../../components/ui/UIcon'
import MenuButton from '../../../board/MenuButton'
import {
  loadSets, saveSets, setRefusal, newId, SET_TFS, MAX_CHARTS_PER_SET, MAX_SETS, NAME_MAX,
} from '../../../lib/notebookSets'
import { WIDGET_KINDS } from '../../../lib/notebookWidgets'
import { tfLabel } from '../../../lib/tradeCanvasModel'
import ConfirmModal from '../../ConfirmModal'
import LoadFailed from '../../LoadFailed'
import { CancelButton, ChoiceField, FormWindow, MainButton, PlainButton, TextField } from '../../formParts'
import f from '../../formParts.module.css'
import styles from './SetsDialog.module.css'

/**
 * Notebook widgets Task 17 (wave 5): the "Chart sets" window. The member's chart sets and saved presets; a set is made or
 * changed in the same window, from nothing, from a watchlist or from a theme's names.
 *
 * ⛔ LAZY. Nothing on the first open imports this file: the / menu's "Manage chart sets" row loads it with a
 * dynamic import and calls openSetsDialog, which mounts it on its own root (so no host on the first open
 * carries a slot for it). Every save goes through saveSets, the one read-modify-write of the preference.
 * Reordering is "Move up" and "Move down", never drag, so touch works.
 */

export const WATCHLISTS_URL = '/api/watchlists?include_prebuilt=0'
export const THEMES_URL = '/api/theme-performance'

const symOf = (it) => (typeof it === 'string' ? it : it?.sym)
const capped = (syms) => syms.slice(0, MAX_CHARTS_PER_SET).map((symbol) => ({ symbol, tf: 'D' }))
const TIMES = SET_TFS.map((tf) => ({ value: tf, label: tfLabel(tf) }))
const count = (n) => `${n} chart${n === 1 ? '' : 's'}`

async function getJson(url) {
  const res = await fetch(url, { credentials: 'include' })
  if (!res?.ok) throw new Error('not loaded')
  return res.json()
}

/** What a set can start from: `read` gives [{ id, name, syms }], the ones that hold a name. */
const SOURCES = {
  watchlist: {
    label: 'Watchlist', what: 'your watchlists', none: 'You have no watchlist with names in it yet.',
    read: async () => (await getJson(WATCHLISTS_URL)).filter((l) => Array.isArray(l?.items))
      .map((l) => ({ id: String(l.id), name: l.name, syms: l.items.map(symOf).filter(Boolean) })).filter((l) => l.syms.length),
  },
  theme: {
    label: 'Theme', what: 'the themes', none: 'There are no themes to start from right now.',
    read: async () => (await getJson(THEMES_URL)).themes.map((t) => ({
      id: String(t.ticker || t.name), name: t.name || t.ticker,
      // Owner rows only, as the tracker counts a theme (engine-overlay members never move it).
      syms: (t.holdings || []).filter((h) => h.source !== 'engine').map((h) => h.sym).filter(Boolean),
    })).filter((t) => t.syms.length),
  },
}
const START = [{ value: '', label: 'An empty set' }, { value: 'watchlist', label: 'A watchlist' }, { value: 'theme', label: 'A theme' }]

const move = (list, i, by) => {
  const j = i + by
  if (i < 0 || j < 0 || j >= list.length) return list
  const next = [...list]
  ;[next[i], next[j]] = [next[j], next[i]]
  return next
}

/** What a new set starts from. Choosing a list puts its names in the set at once. */
function StartFrom({ onPick }) {
  const [source, setSource] = useState('')
  const [got, setGot] = useState(null)       // null while it loads; { lists } or { error }
  const [choice, setChoice] = useState('')
  const asked = useRef(0)
  const open = async (kind) => {
    const turn = ++asked.current
    setSource(kind); setGot(null); setChoice('')
    if (!kind) return
    let next
    try { next = { lists: await SOURCES[kind].read() } } catch (error) { next = { error } }
    if (turn === asked.current) setGot(next)
  }
  const from = SOURCES[source]
  const picked = got?.lists?.find((l) => l.id === choice)
  return (
    <>
      <ChoiceField label="Start from" value={source} options={START} onChange={open} />
      {from && !got && <p className={f.facts} role="status">Loading…</p>}
      {got?.error && <LoadFailed compact what={from.what} error={got.error} onRetry={() => open(source)} />}
      {got?.lists && !got.lists.length && <p className={f.facts} role="status">{from.none}</p>}
      {got?.lists?.length > 0 && (
        <ChoiceField label={from.label} value={choice}
          hint={picked?.syms.length > MAX_CHARTS_PER_SET ? `A set holds ${MAX_CHARTS_PER_SET} charts: these are the first ${MAX_CHARTS_PER_SET} of ${picked.syms.length} names.` : null}
          options={[{ value: '', label: `Choose a ${source}` }, ...got.lists.map((l) => ({ value: l.id, label: `${l.name} (${l.syms.length})` }))]}
          onChange={(id) => { setChoice(id); const l = got.lists.find((x) => x.id === id); if (l) onPick({ name: l.name.slice(0, NAME_MAX), charts: capped(l.syms) }) }} />
      )}
    </>
  )
}

/** One set, being made or changed. */
function SetForm({ id, draft, onChange, onSave, problem }) {
  const nameRef = useRef(null)
  useEffect(() => { nameRef.current?.focus() }, [])
  const charts = draft.charts
  const put = (next) => onChange({ ...draft, charts: next })
  const setChart = (i, patch) => put(charts.map((c, k) => (k === i ? { ...c, ...patch } : c)))
  const full = charts.length >= MAX_CHARTS_PER_SET
  return (
    <form id={id} className={styles.form} onSubmit={(e) => { e.preventDefault(); onSave() }}>
      <TextField ref={nameRef} label="Name" value={draft.name} maxLength={NAME_MAX} placeholder="Semis" wrong={!!problem && !draft.name.trim()}
        onChange={(name) => onChange({ ...draft, name })} />
      {!draft.id && <StartFrom onPick={(from) => onChange({ ...draft, ...from })} />}
      <div className={f.field}>
        <div className={f.nameLine}><span className={f.name}>Charts</span><span className={styles.count}>{charts.length} of {MAX_CHARTS_PER_SET}</span></div>
        <ol className={styles.charts} aria-label="Charts in this set">
          {charts.map((c, i) => (
            <li key={i}>
              <input className={f.input} value={c.symbol} aria-label={`Chart ${i + 1} symbol`} placeholder="NVDA" autoComplete="off" spellCheck={false}
                aria-invalid={(!!problem && c.symbol && problem.startsWith(`${c.symbol} is not`)) || undefined}
                onChange={(e) => setChart(i, { symbol: e.target.value.toUpperCase().trim() })} />
              <ChoiceMenu value={c.tf} options={TIMES} ariaLabel={`Chart ${i + 1} timeframe`} btnClassName={f.choice} onChange={(tf) => setChart(i, { tf })} />
              <MenuButton label={`Options for chart ${i + 1}`} className={styles.more} items={[
                { label: 'Move up', icon: 'chevronUp', off: i === 0, run: () => put(move(charts, i, -1)) },
                { label: 'Move down', icon: 'chevronDown', off: i === charts.length - 1, run: () => put(move(charts, i, 1)) },
                { label: 'Remove', icon: 'x', danger: true, line: true, run: () => put(charts.filter((_, k) => k !== i)) },
              ]} />
            </li>
          ))}
        </ol>
        <PlainButton className={`${f.plain} ${styles.add}`} disabled={full} onClick={() => put([...charts, { symbol: '', tf: 'D' }])}>
          <UIcon name="plus" size={16} gold={false} />{full ? 'This set is full' : 'Add a chart'}
        </PlainButton>
      </div>
    </form>
  )
}

export default function SetsDialog({ onClose, uid }) {
  const [doc, setDoc] = useState(null)       // null = loading; {failed} = could not read
  const [draft, setDraft] = useState(null)   // the set being made or changed, or null
  const [asking, setAsking] = useState(null) // { name, key: 'sets' | 'presets', id }: what is about to be deleted
  const [problem, setProblem] = useState('')
  const [busy, setBusy] = useState(false)
  const alive = useRef(true)
  const newRef = useRef(null)
  const formId = useId()

  const read = useCallback(() => {
    loadSets({ fresh: true, uid }).then((d) => { if (alive.current) setDoc(d) })
  }, [uid])
  useEffect(() => {
    alive.current = true
    read()
    // The back button closes the window through the Sheet's own history entry (components/mobile/useSheetHistory.js).
    return () => { alive.current = false }
  }, [read])

  // Every edit is an updater over a FRESH read (saveSets), so another tab's change is never dropped.
  const commit = async (next, done) => {
    setBusy(true)
    setProblem('')
    const res = await saveSets(next, { uid })
    if (!alive.current) return
    setBusy(false)
    if (res.ok) { setDoc(res.doc); done?.() } else setProblem(res.reason)
  }

  const edit = (set) => { setProblem(''); setDraft(set) }
  // Back at the list: its own button is the next thing to press.
  const leave = () => { setProblem(''); setDraft(null); requestAnimationFrame(() => newRef.current?.focus()) }
  const saveDraft = () => {
    const set = { id: draft.id || newId('s'), name: draft.name.trim(), charts: draft.charts.filter((c) => c.symbol) }
    const why = setRefusal(set)
    if (why) { setProblem(why); return }
    commit((fresh) => ({
      sets: fresh.sets.some((s) => s.id === set.id) ? fresh.sets.map((s) => (s.id === set.id ? set : s)) : [...fresh.sets, set],
    }), leave)
  }

  const sets = doc?.sets || []
  const presets = doc?.presets || []
  const full = sets.length >= MAX_SETS
  const place = (id, by) => commit((fresh) => ({ sets: move(fresh.sets, fresh.sets.findIndex((x) => x.id === id), by) }))
  return (
    <>
      <FormWindow onClose={onClose} width={480} problem={problem} onEdit={() => setProblem('')}
        title={!draft ? 'Chart sets' : draft.id ? 'Edit chart set' : 'New chart set'}
        foot={draft ? (
          <>
            <CancelButton onClick={leave} />
            <MainButton type="submit" form={formId} disabled={busy}>Save</MainButton>
          </>
        ) : (
          <MainButton ref={newRef} disabled={!doc || doc.failed || full} title={full ? `You can keep up to ${MAX_SETS} chart sets` : undefined}
            onClick={() => edit({ id: null, name: '', charts: [{ symbol: '', tf: 'D' }] })}>New chart set</MainButton>
        )}>
        {doc === null && <p className={f.facts} role="status">Loading your chart sets…</p>}
        {doc?.failed && <LoadFailed what="your chart sets" error={doc} onRetry={read} />}
        {doc && !doc.failed && draft && <SetForm id={formId} draft={draft} onChange={setDraft} onSave={saveDraft} problem={problem} />}
        {doc && !doc.failed && !draft && (
          <div>
            <p className={f.facts}>
              {sets.length ? <>Type <b className={styles.typed}>/set</b> and its name in a note to put a whole set in at once.</>
                : 'No chart sets yet. A set is up to 12 charts that go into a note together.'}
            </p>
            {sets.length > 0 && (
              <ul className={styles.list} aria-label="Your chart sets">
                {sets.map((s, i) => (
                  <li key={s.id}>
                    <button type="button" className={styles.open} aria-label={`Edit ${s.name}, ${count(s.charts.length)}`}
                      onClick={() => edit({ ...s, charts: s.charts.map((c) => ({ ...c })) })}>
                      <span className={styles.name}>{s.name}</span><span className={styles.count}>{count(s.charts.length)}</span>
                    </button>
                    <MenuButton label={`Options for ${s.name}`} className={styles.more} items={[
                      { label: 'Move up', icon: 'chevronUp', off: busy || i === 0, run: () => place(s.id, -1) },
                      { label: 'Move down', icon: 'chevronDown', off: busy || i === sets.length - 1, run: () => place(s.id, 1) },
                      { label: 'Delete', icon: 'trash', danger: true, line: true, run: () => setAsking({ key: 'sets', id: s.id, name: s.name }) },
                    ]} />
                  </li>
                ))}
              </ul>
            )}
            {presets.length > 0 && (
              <>
                <h3 className={styles.heading}>Saved presets</h3>
                <ul className={styles.list} aria-label="Your saved presets">
                  {presets.map((p) => (
                    <li key={p.id}>
                      <span className={styles.open}>
                        <span className={styles.name}>{p.name}</span><span className={styles.count}>{WIDGET_KINDS.find((k) => k.id === p.kind)?.label}</span>
                      </span>
                      <MenuButton label={`Options for ${p.name}`} className={styles.more} items={[
                        { label: 'Delete', icon: 'trash', danger: true, run: () => setAsking({ key: 'presets', id: p.id, name: p.name }) },
                      ]} />
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        )}
      </FormWindow>
      {asking && (
        <ConfirmModal title={`Delete “${asking.name}”?`} body={asking.key === 'sets' ? 'Charts it already put into your notes stay.' : 'Cards already in your notes stay as they are.'}
          fallbackFocus={newRef} onClose={() => setAsking(null)}
          onConfirm={() => commit((fresh) => ({ [asking.key]: fresh[asking.key].filter((x) => x.id !== asking.id) }))} />
      )}
    </>
  )
}

let _open = null

/** Mount the dialog on its own root (one at a time) and unmount it on close. */
export function openSetsDialog({ editor } = {}) {
  if (_open) return _open
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  const close = () => {
    if (_open !== close) return
    _open = null
    // After the closing event has finished: a root is never unmounted from inside its own update.
    setTimeout(() => { root.unmount(); host.remove() }, 0)
  }
  _open = close
  // The signed-in member, so the dialog's reads and saves are cached for that member only (R60).
  root.render(createElement(SetsDialog, { onClose: close, uid: editor?.storage?.uctJournalWidgets?.uid }))
  return close
}
