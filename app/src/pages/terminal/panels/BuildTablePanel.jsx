// TABLE: build your own table (plan step 2, 2026-12-23).
//
// Pick the stocks (a watchlist, sector, theme, industry, the UCT universe or a typed list), the columns (every column the
// Screener has), the filters, and formula columns of your own; sort, save, and click a row to load it into the linked panels.
//
// ⭐ NO NEW ROUTE AND NO NEW NUMBER. The rows are `POST /api/screener/scan` through the Screener's own hook, drawn by the
// Screener's own grid (formats, heat colours, row links), so a cell always equals the Screener's. A table is stored as a
// saved screen (buildTableModel.js says why) and opens there too. Formula cells are the member's saved indicators
// (POST /api/user-definitions/columns).
// ⛔ A FAILED READ IS NEVER AN EMPTY TABLE, and a name the snapshot does not hold is NAMED, never silently missing.
// ⛔ SORTING BY A FORMULA orders the rows loaded here, because the server cannot sort by one: the panel says so.
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { PanelSkeleton, PanelState, panelAsOf, useInTerminalPanel, usePanelFreshness, usePanelSymbolRows } from '../../../components/terminal'
import CoverageLine from '../../../components/provenance/CoverageLine'
import Input from '../../../components/ui/Input'
import Select from '../../../components/ui/Select'
import UIcon from '../../../components/ui/UIcon'
import useIndicatorColumns from '../../../hooks/useIndicatorColumns'
import { formatNumber } from '../../../lib/presentation/presentationPrimitives'
import jsonFetcher from '../../../utils/jsonFetcher'
import { toScanColumns } from '../../watchlist/indicatorColumns'
import { COLUMN_DEFS } from '../../screener/columnDefs'
import useSavedScreens from '../../screener/hooks/useSavedScreens'
import useScreenerMeta from '../../screener/hooks/useScreenerMeta'
import { useIsPhone } from '../../../hooks/useBreakpoint'
import useScreenerScan from '../../screener/hooks/useScreenerScan'
import { LIVE_REFRESH_MS } from '../../screener/hooks/liveRefresh'
import ColumnPicker from '../../screener/shell/ColumnPicker'
import FilterControl from '../../screener/shell/FilterControl'
import IndicatorColumnsPicker from '../../screener/shell/IndicatorColumnsPicker'
import VirtualResults from '../../screener/shell/VirtualResults'
import { onTable, takeTable } from '../../../agent/tableSlot'
import { decodeSpec, encodeSpec, SAVED_SCREEN_PARAM, SPEC_PARAM } from '../../screener/shell/specUrl'
import { usePanelWriteBack } from './commandWriteBack'
import {
  FORMULA_ROWS_MAX, NAME_MAX, ROW_MAX, ROW_STEP, TABLE_CODE, addableFilters, chipFilters, handedDraft, missingTickers, newTable, orderRows, parseTableId,
  parseTickers, putBackDraft, readDraft, sameTable, savedGroups, scanBodyOf, scopeGroups, scopeOf, specOf, tableOf, tableOfScreen, takeHanded, withColumns, withFilter, withLogic, withScope, writeDraft,
} from './buildTableModel'
import { AlertButton, DescribeButton, WatchlistButton } from './TableActions'
import TableTest from './TableTest'
import styles from './marketPanels.module.css'
import own from './buildTable.module.css'

const SOURCE = 'UCT screener (nightly snapshot, live prices in the session)'
const NO_ROWS = []
const count = (n) => formatNumber(n, { decimals: 0 })
const plural = (n, one, many) => `${count(n)} ${n === 1 ? one : many}`

/** Plain words for a scan that failed. */
export function tableFailure(err) {
  const s = err?.status
  if (s === 400 || s === 422) return { retry: false, title: 'This table cannot run as it is set.', hint: 'One of its filters or columns is not available. Remove the last one you added.' }
  if (s === 401 || s === 403) return { retry: false, title: 'You are signed out. Sign in again to read this table.' }
  if (s === 402) return { retry: false, title: 'Building tables needs a paid plan.' }
  if (s === 429) return { retry: true, title: 'Too many reads at once. Wait a few seconds, then retry.' }
  return { retry: true, title: 'This table could not be read just now.', hint: 'That is not the same as no stocks matching.' }
}

function StocksPicker({ table, meta, onChange }) {
  const groups = useMemo(() => scopeGroups(meta), [meta])
  const scope = scopeOf(table, groups)
  const [typing, setTyping] = useState(false)
  const typed = scope.id === 'typed'
  const shownTickers = typed ? (scope.filter.values || []).join(', ') : ''
  const [draft, setDraft] = useState(shownTickers)
  const [problem, setProblem] = useState(null)
  useEffect(() => { setDraft(shownTickers) }, [shownTickers])
  const pick = (id) => {
    setProblem(null)
    if (id === 'typed') { setTyping(true); return }
    setTyping(false)
    if (id === 'all') onChange(withScope(table, null))
    else if (id === 'uct') onChange(withScope(table, { key: 'universe', op: 'eq', value: 'uct' }))
    else {
      const it = groups.flatMap((g) => g.items).find((x) => x.id === id)
      if (it) onChange(withScope(table, it.filter))
    }
  }
  const useTyped = (e) => {
    e.preventDefault()
    const { tickers, bad, over } = parseTickers(draft)
    if (!tickers.length) { setProblem('Type at least one ticker, like NVDA, AMD, BRK.B.'); return }
    setProblem([bad.length ? `Not a ticker, left out: ${bad.slice(0, 5).join(', ')}.` : '', over ? `Only the first 500 are used (${over} left out).` : ''].filter(Boolean).join(' ') || null)
    onChange(withScope(table, { key: 'tickers', op: 'in', values: tickers }))
  }
  return (
    <>
      <label className={own.field}>
        <span className={styles.lede}>Stocks</span>
        <Select className={own.select} value={typing || typed ? 'typed' : scope.id} onChange={(e) => pick(e.target.value)} data-testid="terminal-table-stocks">
          <option value="uct">UCT universe (liquid stocks)</option>
          <option value="all">Every US stock and fund</option>
          <option value="typed">Type my own list…</option>
          {scope.id === 'other' ? <option value="other">As saved ({scope.filter.key})</option> : null}
          {groups.map((g) => (
            <optgroup key={g.group} label={g.group}>{g.items.map((it) => <option key={it.id} value={it.id}>{it.label}</option>)}</optgroup>
          ))}
        </Select>
      </label>
      {typing || typed ? (
        <form className={own.typed} onSubmit={useTyped}>
          <Input className={own.input} value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="NVDA, AMD, BRK.B" aria-label="Your tickers" data-testid="terminal-table-tickers" />
          <button type="submit" className={styles.chip}>Use these</button>
        </form>
      ) : null}
      {problem ? <p className={styles.note} role="status">{problem}</p> : null}
    </>
  )
}

function SaveBar({ id, saved, table, changed, onSaved, onDeleted, onRevert }) {
  const [naming, setNaming] = useState(false)
  const [name, setName] = useState('')
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const send = async (method, url, body) => {
    setBusy(true); setError(null)
    try {
      const rec = await jsonFetcher(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      if (!rec?.id) throw new Error('no record')
      await onSaved(Number(rec.id), table)
      setNaming(false)
    } catch (e) {
      setError(e?.status === 404 ? 'This table was deleted, so it could not be saved. Save it under a new name.' : 'It could not be saved just now. Your changes are still here; try again.')
    } finally { setBusy(false) }
  }
  const remove = async () => {
    setBusy(true); setError(null)
    const r = await onDeleted()
    setBusy(false); setAsking(false)
    if (!r.ok) setError(r.error)
  }
  const create = (e) => {
    e.preventDefault()
    const n = name.trim()
    if (n) send('POST', '/api/screener/saved-screens', { name: n, spec: specOf(table) })
  }
  return (
    <>
      {naming ? (
        <form className={own.typed} onSubmit={create}>
          <Input className={own.input} value={name} maxLength={NAME_MAX} onChange={(e) => setName(e.target.value)} placeholder="Name this table" aria-label="Table name" autoFocus data-testid="terminal-table-name" />
          <button type="submit" className={styles.chip} disabled={busy || !name.trim()}>{busy ? 'Saving…' : 'Save'}</button>
          <button type="button" className={styles.chip} onClick={() => setNaming(false)}>Cancel</button>
        </form>
      ) : (
        <>
          {id && changed ? <button type="button" className={styles.chip} disabled={busy} data-testid="terminal-table-save"
            onClick={() => send('PUT', `/api/screener/saved-screens/${id}`, { spec: specOf(table) })}>{busy ? 'Saving…' : 'Save changes'}</button> : null}
          {changed && id ? <button type="button" className={styles.chip} onClick={onRevert}>Undo changes</button> : null}
          <button type="button" className={styles.chip} data-testid="terminal-table-save-as" onClick={() => { setName(id && saved ? `${saved.name} copy`.slice(0, NAME_MAX) : ''); setNaming(true) }}>
            {id ? 'Save as new' : 'Save table'}</button>
          {id && !asking ? <button type="button" className={styles.chip} onClick={() => setAsking(true)}>Delete</button> : null}
          {id && asking ? (
            <span className={own.typed} role="group" aria-label="Delete this table">
              <button type="button" className={styles.chip} disabled={busy} data-testid="terminal-table-delete" onClick={remove}>Yes, delete {saved?.name || 'it'}</button>
              <button type="button" className={styles.chip} onClick={() => setAsking(false)}>Keep it</button>
            </span>
          ) : null}
        </>
      )}
      {error ? <p className={styles.note} role="alert">{error}</p> : null}
    </>
  )
}

function TableRows({ table, onChange, label, onRetry }) {
  const [limit, setLimit] = useState(ROW_STEP)
  const spec = useMemo(() => scanBodyOf(table, limit), [table, limit])
  const scopeKey = JSON.stringify(spec.filters)
  useEffect(() => { setLimit(ROW_STEP) }, [scopeKey])
  const scan = useScreenerScan(spec, { leading: true, refreshMs: LIVE_REFRESH_MS })
  const body = scan.result
  const rows = Array.isArray(body?.rows) ? body.rows : NO_ROWS
  const total = Number.isFinite(body?.total) ? body.total : rows.length
  const formulaSyms = useMemo(() => (table.indicators.length ? rows.slice(0, FORMULA_ROWS_MAX).map((r) => r.ticker) : NO_ROWS), [rows, table.indicators])
  const formulas = useIndicatorColumns(table.indicators, formulaSyms)
  const extra = useMemo(() => (table.indicators.length ? toScanColumns(formulas, table.indicators, formulaSyms) : null), [formulas, table.indicators, formulaSyms])
  const shown = useMemo(() => orderRows(rows, table.sort, formulas), [rows, table.sort, formulas])
  const byFormula = !!table.sort && table.indicators.includes(table.sort.key)
  const missing = body ? missingTickers(table, rows, total) : NO_ROWS
  const asOf = body?.snapshot?.snapshot_date || body?.snapshot_date || null
  usePanelFreshness(body && asOf ? panelAsOf(SOURCE, asOf) : null)
  usePanelSymbolRows(shown.map((r) => r.ticker), label, { total })

  if (!body && !scan.error) return <PanelSkeleton label="Reading your table" testId="terminal-table-loading" />
  if (scan.error && (!body || [400, 422].includes(scan.error.status))) {
    const f = tableFailure(scan.error)
    return (
      <PanelState kind={scan.error.status === 402 ? 'locked' : 'error'} title={f.title} testId="terminal-table-error"
        action={f.retry ? <button type="button" className={styles.chip} onClick={onRetry}>Retry</button> : null}>{f.hint}</PanelState>
    )
  }
  const more = total > rows.length && limit < ROW_MAX
  return (
    <>
      {scan.error ? <p className={styles.note} role="status">{tableFailure(scan.error).title} Showing the last read.</p> : null}
      <p className={styles.lede} role="status" data-testid="terminal-table-count">
        {total > rows.length ? `Showing ${count(rows.length)} of ${plural(total, 'stock', 'stocks')}.` : `${plural(total, 'stock', 'stocks')}.`}
        {byFormula ? ' Sorted here by your formula, among the stocks shown.' : ''}
        {total > ROW_MAX && rows.length >= ROW_MAX ? ' That is the most one table shows: add a filter, or open it in the Screener for the rest.' : ''}
        {table.indicators.length && rows.length > FORMULA_ROWS_MAX ? ` Formulas are worked out for the first ${count(FORMULA_ROWS_MAX)}.` : ''}
      </p>
      {missing.length ? (
        <p className={styles.note} role="status" data-testid="terminal-table-missing">
          Not in the Screener&apos;s list, so not shown: {missing.slice(0, 12).join(', ')}{missing.length > 12 ? ` and ${missing.length - 12} more` : ''}. A pending buyout, a halted stock or a mistyped ticker is left out.
        </p>
      ) : null}
      {rows.length ? (
        <div className={own.stage}>
          <VirtualResults rows={shown} columns={table.columns} sort={table.sort} density="compact" extraColumns={extra} sortExtraColumns
            onSort={(next) => onChange({ ...table, sort: typeof next === 'function' ? next(table.sort) : next })}
            hasMore={more} isLoading={scan.isLoading} onLoadMore={() => setLimit((n) => Math.min(ROW_MAX, n + ROW_STEP))} />
        </div>
      ) : (
        <PanelState kind="empty" title="No stock passes this table's filters." testId="terminal-table-empty">Remove a filter, or pick other stocks.</PanelState>
      )}
      <CoverageLine coverage={body.coverage || null} density="widget" />
    </>
  )
}

function TableEditor({ id, savedRec, saved, stored, onOpen, reload, remove, handed = false, onPutBack }) {
  const [table, setTableState] = useState(() => readDraft(id) || stored)
  const [aside] = useState(() => (id ? null : handedDraft()))
  const [picker, setPicker] = useState(false)
  const pickerRef = useRef(null)
  const { meta, error: metaError, retry: retryMeta } = useScreenerMeta()
  // The scan hook never asks the same question twice, so Retry starts the rows afresh.
  const [attempt, setAttempt] = useState(0)
  const phone = useIsPhone()
  const [editing, setEditing] = useState(false)   // phone only: the controls below the table picker
  const showControls = !phone || editing
  const [testing, setTesting] = useState(false)   // the table's record in the grid's place
  const changed = !sameTable(table, stored)
  const setTable = (next) => { setTableState(next); writeDraft(id, sameTable(next, stored) ? null : next) }
  useEffect(() => {
    if (!picker) return undefined
    const down = (e) => { if (pickerRef.current && !pickerRef.current.contains(e.target)) setPicker(false) }
    document.addEventListener('mousedown', down)
    return () => document.removeEventListener('mousedown', down)
  }, [picker])
  const allColumns = useMemo(() => {
    const keys = new Set(Object.keys(COLUMN_DEFS))
    for (const v of meta?.views || []) (v.columns || []).forEach((c) => keys.add(c))
    for (const k of meta?.picker_hidden || []) if (!table.columns.includes(k)) keys.delete(k)
    return [...keys].map((k) => ({ key: k, label: COLUMN_DEFS[k]?.label || k }))
  }, [meta, table.columns])
  const filterDefs = useMemo(() => new Map((meta?.filters || []).map((f) => [f.key, f])), [meta])
  const [adding, setAdding] = useState([])       // filters picked but not set yet
  const chips = chipFilters(table)
  const open = [...chips.map((f) => f.key), ...adding.filter((k) => !chips.some((f) => f.key === k))]
  const addable = useMemo(() => addableFilters(meta, table), [meta, table])
  const groups = savedGroups(saved)
  const screenerHref = id && !changed ? `/screener?${SAVED_SCREEN_PARAM}=${id}` : `/screener?${SPEC_PARAM}=${encodeSpec({
    filters: Object.fromEntries(table.filters.map(({ key, ...f }) => [key, f])), sort: scanBodyOf(table).sort, columns: table.columns, rank: table.rest.rank, logic: table.rest.logic,
  }) || ''}`

  return (
    <>
      <div className={styles.toolbar} role="toolbar" aria-label="Table controls">
        <label className={own.field}>
          <span className={styles.lede}>Table</span>
          <Select className={own.select} value={id ? String(id) : 'new'} data-testid="terminal-table-pick"
            onChange={(e) => onOpen(e.target.value === 'new' ? null : Number(e.target.value))}>
            <option value="new">New table</option>
            {groups.map((g) => <optgroup key={g.group} label={g.group}>{g.items.map((s) => <option key={s.id} value={String(s.id)}>{s.name}</option>)}</optgroup>)}
          </Select>
        </label>
        {phone ? <button type="button" className={styles.chip} aria-expanded={editing} data-testid="terminal-table-edit" onClick={() => setEditing((o) => !o)}>{editing ? 'Done' : 'Edit'}</button> : null}
        <button type="button" className={styles.chip} aria-pressed={testing} data-testid="terminal-table-test-it" title="What stocks did after joining this table, every week since 2006"
          onClick={() => setTesting((o) => !o)}>{testing ? 'Back to the table' : 'Test it'}</button>
        {showControls ? <>
        <StocksPicker table={table} meta={meta} onChange={setTable} />
        <label className={own.field}>
          <span className={styles.lede}>Filter</span>
          <Select className={own.select} value="" disabled={!addable.length} data-testid="terminal-table-add-filter"
            onChange={(e) => { const k = e.target.value; if (k) setAdding((a) => [...a.filter((x) => x !== k), k]) }}>
            <option value="">Add a filter…</option>
            {addable.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
          </Select>
        </label>
        <span className={own.anchor} ref={pickerRef}>
          <button type="button" className={styles.chip} aria-expanded={picker} data-testid="terminal-table-columns" onClick={() => setPicker((o) => !o)}>
            <UIcon name="columns" size={12} /> Columns ({table.columns.length})
          </button>
          <ColumnPicker open={picker} onClose={() => setPicker(false)} allColumns={allColumns} visible={table.columns}
            onChange={(cols) => setTable(withColumns(table, cols))} onReset={() => setTable(withColumns(table, newTable().columns))}
            layouts={meta?.views} onApplyLayout={(cols) => setTable(withColumns(table, cols))} />
        </span>
        <IndicatorColumnsPicker className={styles.chip} value={table.indicators} onChange={(keys) => setTable({ ...table, indicators: keys })} />
        <DescribeButton table={table} onChange={setTable} />
        <SaveBar key={id || 'new'} id={id} saved={savedRec} table={table} changed={changed}
          onRevert={() => { setTable(stored); setAdding([]) }}
          onSaved={async (newId, was) => { writeDraft(id, null); if (!id) putBackDraft(); if (newId !== id) writeDraft(newId, null); await reload(was, newId); onOpen(newId) }}
          onDeleted={async () => { const r = await remove(id); if (r.ok) { writeDraft(id, null); onOpen(null) } return r }} />
        <AlertButton key={`alert-${id || 'new'}`} id={id} name={savedRec?.name || 'My table'} table={table} changed={changed} />
        <WatchlistButton name={savedRec?.name || 'My table'} table={table} />
        </> : null}
      </div>
      {handed || aside ? (
        <p className={styles.note} role="status" data-testid="terminal-table-handed">
          {handed ? 'Opened as a new table. Change anything here, or press Save table to keep it.' : ''}
          {aside ? <> <button type="button" className={styles.linkBtn} data-testid="terminal-table-put-back" onClick={onPutBack}>Go back to the table I was making</button></> : null}
        </p>
      ) : null}
      {metaError ? <p className={styles.note} role="status">The list of filters could not be read. <button type="button" className={styles.linkBtn} onClick={retryMeta}>Retry</button></p> : null}
      {showControls && open.length ? (
        <div className={own.filters} data-testid="terminal-table-filters">
          {open.map((key) => {
            const def = filterDefs.get(key)
            const value = chips.find((f) => f.key === key) || null
            const name = def?.label || key
            return (
              <div key={key} className={own.filter} data-filter={key}>
                {def ? <FilterControl filter={def} value={value} onChange={(v) => setTable(withFilter(table, key, v))} /> : <span className={styles.lede}>{name} (as saved)</span>}
                <button type="button" className={styles.linkBtn} aria-label={`Remove the ${name} filter`}
                  onClick={() => { setAdding((a) => a.filter((x) => x !== key)); if (value) setTable(withFilter(table, key, null)) }}>Remove</button>
              </div>
            )
          })}
        </div>
      ) : null}
      {table.rest.logic ? <p className={styles.lede}>This table also uses written rules. <button type="button" className={styles.linkBtn} data-testid="terminal-table-drop-rules" onClick={() => setTable(withLogic(table, null))}>Remove them</button></p> : null}
      {table.rest.rank ? <p className={styles.lede}>This table also keeps its saved ranking. Edit it on the Screener page.</p> : null}
      {testing ? <TableTest table={table} /> : <TableRows key={attempt} table={table} onChange={setTable} label={savedRec?.name || 'My table'} onRetry={() => setAttempt((n) => n + 1)} />}
      <p className={styles.muted}>
        The same numbers as the Screener. Click a symbol to load it into the linked panels, or a column name to sort.{' '}
        <Link to={screenerHref} data-testid="terminal-table-open" style={{ color: 'var(--ut-gold)' }}>Open it in the Screener</Link>
      </p>
    </>
  )
}

export default function BuildTablePanel({ tableId = null }) {
  const inPanel = useInTerminalPanel()
  const writeBack = usePanelWriteBack()
  const lib = useSavedScreens()
  const [id, setId] = useState(() => parseTableId(tableId))
  // What a save just wrote, so the table is never compared with (or replaced by) the list as it was before the save.
  const [wrote, setWrote] = useState(null)
  // A screen UCT Agent ran, handed to the table being made (never to a saved one): the table that was here is set aside.
  const [handed, setHanded] = useState(0)
  useEffect(() => {
    if (id) return undefined
    const take = () => {
      const t = tableOfScreen(decodeSpec(takeTable()), (k) => !!COLUMN_DEFS[k])
      if (t) { takeHanded(t); setHanded((n) => n + 1) }
    }
    take()
    return onTable(take)
  }, [id])
  const { meta } = useScreenerMeta()
  const rec = id ? lib.saved.find((s) => Number(s.id) === id) || null : null
  const viewColumns = (key) => (meta?.views || []).find((v) => v.key === key)?.columns || null
  const viewsKey = rec && !rec.spec?.columns?.length ? (meta ? 'views' : 'wait') : 'own'
  const stored = useMemo(() => (wrote && wrote.id === id ? wrote.table : id ? (rec ? tableOf(rec.spec, viewColumns) : null) : newTable()),
    [id, rec?.updated_at, viewsKey, wrote]) // eslint-disable-line react-hooks/exhaustive-deps
  const open = (next) => { setId(next); writeBack(next ? [String(next)] : []) }
  const wrap = (children) => (
    <div className={`${styles.wrap} ${own.fill} ${inPanel ? styles.inPanel : ''}`} data-testid="terminal-table" data-table={id || 'new'}>{children}</div>
  )
  if (id && !stored) {
    if (lib.error) {
      return wrap(<PanelState kind="error" title="Your saved tables could not be read just now." testId="terminal-table-error"
        action={<button type="button" className={styles.chip} onClick={() => lib.refresh?.()}>Retry</button>}>That is not the same as the table being gone.</PanelState>)
    }
    if (!lib.loaded) return wrap(<PanelSkeleton label="Opening your table" testId="terminal-table-loading" />)
    return wrap(<PanelState kind="empty" role="status" title={`There is no saved table ${id} in your account.`} testId="terminal-table-gone"
      action={<button type="button" className={styles.chip} onClick={() => open(null)}>Start a new table</button>}>It may have been deleted, or it belongs to someone else.</PanelState>)
  }
  return wrap(
    <TableEditor key={id || `new${handed}`} handed={!id && handed > 0} onPutBack={() => { putBackDraft(); setHanded(0) }} id={id} savedRec={rec} saved={lib.saved} stored={stored} onOpen={open} remove={lib.remove}
      reload={async (table, newId) => { setWrote({ id: newId, table }); await lib.refresh?.() }} />,
  )
}

export { TABLE_CODE }
