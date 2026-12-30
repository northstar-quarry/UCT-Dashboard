/**
 * "My Indicators" board widget (2026-12-28): the member's indicators as their own panel, outside a chart.
 *
 * For the board's symbol it lists the newest value of each indicator OUTPUT the member added: their own saved
 * indicators (a formula, a JavaScript program, a pasted Pine script) and UCT's. It follows the board's linked symbol
 * like every symbol widget, and its own symbol box changes that symbol.
 *
 * ⛔ ONE ENGINE: nothing here computes (`indicatorsWidgetModel.js`). Each row is the server's cell for an indicator
 * column key, the one the Screener's and the Watchlist's indicator columns show: the newest CLOSED daily bar, or a
 * refusal by name whose sentence is shown under the row.
 * ⛔ PRIVATE: it reads the member's own session; nothing is posted or shared anywhere.
 */
import { useContext, useMemo, useState } from 'react'
import { AuthContext } from '../../../context/AuthContext'
import { useWorkspace, useLinkedSym } from '../WorkspaceContext'
import SymbolSearch from '../../../components/chart/SymbolSearch'
import UIcon from '../../../components/ui/UIcon'
import useIndicatorColumns, { useIndicatorColumnCatalog, useIndicatorColumnsFollow, definitionsSignature } from '../../../hooks/useIndicatorColumns'
import { useUserDefinitions } from '../../../hooks/useUserDefinitions'
import BasicLookSettings from '../density/BasicLookSettings'
import { basicLookStyle } from '../density/basicLookStyle'
import useIndicatorTables, { useIndicatorTableCatalog, useIndicatorTablesFollow } from '../../../hooks/useIndicatorTables'
import { MAX_INDICATOR_ROWS, keysOf, withKey, withoutKey, rowsOf, asOfOf, addGroups, hasOwn } from './indicatorsWidgetModel'
import { MAX_INDICATOR_TABLES, tablesOf, withTable, withoutTable, tableOptions, tableView, tablesAsOf } from './indicatorTablesModel'
import IndicatorTablePanel from './IndicatorTablePanel'
import { defIdOfKey, paramsOf, withParams, pruned, columnsExtra, settableDefs, paramsText } from './indicatorsWidgetSettings'
import ScanSettingsForm from '../../screener/indicatorScan/ScanSettingsForm'
import styles from './IndicatorsWidget.module.css'

export const INDICATORS_WIDGET_WORDS = Object.freeze({
  add: 'Add an indicator…',
  full: `It holds ${MAX_INDICATOR_ROWS}. Remove one to add another.`,
  noSymbol: 'Pick a symbol to see your indicators on it.',
  empty: 'Nothing added yet. Choose an indicator below to see its newest value for this symbol.',
  none: 'You have no saved indicators yet. On a chart, open Indicators, then Create indicator; anything you save there can be added here. UCT’s indicators can be added now.',
  nothingToAdd: 'Every indicator you have is already here.',
  addTable: 'Add a table…',
  tablesFull: `It holds ${MAX_INDICATOR_TABLES} tables. Remove one to add another.`,
  noMoreTables: 'Every table you have is already here.',
  tableOf: 'table',
  noneToAdd: 'No indicators to add yet',
  closedBar: 'Newest daily close',
  asOf: 'Daily close of',
  settingsNote: 'For its values and its table in this widget only.',
  defaults: 'Use its own settings',
  done: 'Done',
})
const W = INDICATORS_WIDGET_WORDS

export default function IndicatorsWidget({ color, opts, onOptsChange }) {
  const user = useContext(AuthContext)?.user || null
  const { setGroupSym } = useWorkspace()
  const sym = useLinkedSym(color) || null
  const keys = useMemo(() => keysOf(opts), [opts])
  const catalog = useIndicatorColumnCatalog(!!user)
  // (2026-12-29) the member's settings for each indicator here (`indicatorsWidgetSettings.js`)
  const params = useMemo(() => paramsOf(opts), [opts])
  const columns = useIndicatorColumns(keys, sym ? [sym] : [], useMemo(() => columnsExtra(keys, params), [keys, params]))
  const [open, setOpen] = useState(null)   // the row or table whose settings are open
  // an indicator saved, changed or deleted while the widget is open: the picker and the values are read again
  const saved = useUserDefinitions().rows
  const defs = useMemo(() => settableDefs(saved), [saved])
  const signature = definitionsSignature(saved)
  useIndicatorColumnsFollow(signature)
  // (2026-12-28) the tables the member's JavaScript indicators draw (`indicatorTablesModel.js`)
  const tableIds = useMemo(() => tablesOf(opts), [opts])
  const tableCatalog = useIndicatorTableCatalog(!!user)
  const tableAnswers = useIndicatorTables(tableIds, sym, params)
  useIndicatorTablesFollow(signature)
  const tableViews = useMemo(() => tableIds.map((id) => tableView(id, tableAnswers ? tableAnswers[id] : undefined, tableCatalog, sym)),
    [tableIds, tableAnswers, tableCatalog, sym])
  const tableChoices = useMemo(() => tableOptions(tableCatalog, tableIds), [tableCatalog, tableIds])
  const rows = useMemo(() => rowsOf(keys, columns, catalog, sym), [keys, columns, catalog, sym])
  const groups = useMemo(() => addGroups(catalog, keys), [catalog, keys])
  const asOf = [asOfOf(rows), tablesAsOf(tableViews)].sort().pop()
  const canWrite = typeof onOptsChange === 'function'
  const full = keys.length >= MAX_INDICATOR_ROWS
  const add = (key) => { const next = withKey(opts, key); if (canWrite && next !== opts) onOptsChange(next) }
  const remove = (key) => { const next = withoutKey(opts, key); if (canWrite && next !== opts) onOptsChange(pruned(next)) }
  const addTable = (id) => { const next = withTable(opts, id); if (canWrite && next !== opts) onOptsChange(next) }
  const removeTable = (id) => { const next = withoutTable(opts, id); if (canWrite && next !== opts) onOptsChange(pruned(next)) }
  const tablesFull = tableIds.length >= MAX_INDICATOR_TABLES
  const label = (r) => (r.output ? `${r.name} ${r.output}` : r.name)
  const changed = (id) => { const t = paramsText(defs[id], params[id]); return t ? <span className={styles.output} data-testid="indicators-widget-params">{` · ${t}`}</span> : null }
  const gear = (at, id, what) => (canWrite && defs[id] ? (
    <button type="button" className={styles.remove} data-testid="indicators-widget-settings" aria-expanded={open === at}
      onClick={() => setOpen(open === at ? null : at)} title={`Settings of ${what}`} aria-label={`Settings of ${what}`}>
      <UIcon name="gear" size={12} gold={false} />
    </button>
  ) : <span />)
  const form = (at, id) => (open === at && canWrite && defs[id] ? (
    <div className={styles.form} data-testid="indicators-widget-form">
      <ScanSettingsForm def={defs[id]} values={params[id] || {}} onChange={(v) => onOptsChange(withParams(opts, id, v, defs[id]))} />
      <p className={styles.note}>{W.settingsNote}</p>
      <div className={styles.formButtons}>
        <button type="button" className={styles.formButton} data-testid="indicators-widget-defaults" disabled={!params[id]}
          onClick={() => onOptsChange(withParams(opts, id, {}, defs[id]))}>{W.defaults}</button>
        <button type="button" className={styles.formButton} data-testid="indicators-widget-done" onClick={() => setOpen(null)}>{W.done}</button>
      </div>
    </div>
  ) : null)

  return (
    <div className={styles.root} style={basicLookStyle(opts?.settings) || undefined} data-testid="indicators-widget">
      <BasicLookSettings widgetType="indicators" title="My Indicators settings" opts={opts} onOptsChange={onOptsChange} />
      {/* the frame's header already says "My Indicators": this row is the symbol and what the values are as of */}
      <div className={styles.bar} data-chrome="subrow">
        <SymbolSearch sym={sym} onSymbolChange={(s) => s && setGroupSym?.(color, String(s).toUpperCase())} />
        <span className={styles.spacer} />
        <span className={styles.asOf} data-testid="indicators-widget-asof">{asOf ? `${W.asOf} ${asOf}` : W.closedBar}</span>
      </div>

      <div className={styles.body}>
      {keys.length === 0 ? tableIds.length > 0 ? null : (
        <div className={styles.hint} data-testid="indicators-widget-empty">{hasOwn(catalog) || !catalog.length ? W.empty : W.none}</div>
      ) : (
        <ul className={styles.list} role="list" aria-label={sym ? `Your indicators on ${sym}` : 'Your indicators'} tabIndex={0}>
          {rows.map((r) => (
            <li key={r.key} className={styles.row} data-chrome-row="" data-testid="indicators-widget-row" data-key={r.key} data-state={r.state}>
              <span className={styles.name} title={label(r)}>
                {r.name}{r.output ? <span className={styles.output}>{` · ${r.output}`}</span> : null}{changed(defIdOfKey(r.key))}
              </span>
              {gear(r.key, defIdOfKey(r.key), r.name)}
              <span className={styles.value} data-testid="indicators-widget-value" title={r.on ? `On the ${r.on} close` : undefined}>{r.text}</span>
              {canWrite ? (
                <button type="button" className={styles.remove} data-testid="indicators-widget-remove"
                  onClick={() => remove(r.key)} title={`Remove ${label(r)}`} aria-label={`Remove ${label(r)}`}>
                  <UIcon name="x" size={11} gold={false} />
                </button>
              ) : <span />}
              {r.why && <span className={styles.why} data-testid="indicators-widget-why">{r.why}</span>}
              {form(r.key, defIdOfKey(r.key))}
            </li>
          ))}
          {!sym && <li className={styles.hint}>{W.noSymbol}</li>}
        </ul>
      )}
      {tableViews.map((t) => (
        <section key={t.defId} className={styles.tableBlock} data-testid="indicators-widget-table-block" data-def={t.defId} data-state={t.state}
          aria-label={`${t.name} ${W.tableOf}`}>
          <div className={styles.tableHead}>
            <span className={styles.name} title={t.name}>{t.name}<span className={styles.output}>{` · ${W.tableOf}`}</span>{changed(t.defId)}</span>
            {gear(t.defId, t.defId, t.name)}
            {canWrite ? (
              <button type="button" className={styles.remove} data-testid="indicators-widget-table-remove"
                onClick={() => removeTable(t.defId)} title={`Remove the table of ${t.name}`} aria-label={`Remove the table of ${t.name}`}>
                <UIcon name="x" size={11} gold={false} />
              </button>
            ) : <span />}
          </div>
          {form(t.defId, t.defId)}
          {t.state === 'ok'
            ? <IndicatorTablePanel records={t.tables} bars={t.bars} lookKey={JSON.stringify(opts?.settings || null)}
                className={styles.tableHost} emptyClassName={styles.tableWhy} />
            : <div className={styles.tableWhy} data-testid="indicators-widget-table-why">{t.why}</div>}
        </section>
      ))}
      </div>

      <div className={styles.footer} data-chrome="footer">
        {canWrite && (
          <select className={styles.add} data-testid="indicators-widget-add" aria-label="Add an indicator" value=""
            disabled={full || groups.length === 0}
            onChange={(e) => { if (e.target.value) add(e.target.value) }}>
            <option value="">{full ? W.full : groups.length === 0 ? (catalog.length ? W.nothingToAdd : W.noneToAdd) : W.add}</option>
            {groups.map((g) => (
              <optgroup key={g.label} label={g.label}>
                {g.options.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
              </optgroup>
            ))}
          </select>
        )}
        {canWrite && (tableChoices.length > 0 || tableIds.length > 0) && (
          <select className={styles.add} data-testid="indicators-widget-add-table" aria-label="Add a table" value=""
            disabled={tablesFull || tableChoices.length === 0}
            onChange={(e) => { if (e.target.value) addTable(e.target.value) }}>
            <option value="">{tablesFull ? W.tablesFull : tableChoices.length === 0 ? W.noMoreTables : W.addTable}</option>
            {tableChoices.map((o) => <option key={o.defId} value={o.defId}>{o.label}</option>)}
          </select>
        )}
      </div>
    </div>
  )
}
