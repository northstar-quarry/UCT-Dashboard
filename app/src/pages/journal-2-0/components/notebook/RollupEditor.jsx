import {
  ROLLUP_AGGREGATES, ROLLUP_SOURCES, TRADE_FIELDS, TRADE_RESULTS, describeRollup, rollupReady,
} from '../../lib/formula/computed'
import { isOfferable } from '../../lib/kindOfNoteOffer'
import ChoiceMenu from '../../../../components/chart/ChoiceMenu'
import styles from './FormulaEditor.module.css'
import rows from './PropertiesSection.module.css'

/** One question of the rollup: its name on the left, the answer's menu beside it. "Choose…" stands there until one is chosen. */
function Pick({ name, value, onChange, options, none = null }) {
  return (
    <div className={rows.row}>
      <span className={rows.label}>{name}</span>
      <span className={rows.control}>
        {none || (
          <ChoiceMenu ariaLabel={name} value={value || ''} onChange={onChange}
            options={value ? options : [{ value: '', label: 'Choose…', disabled: true }, ...options]} />
        )}
      </span>
    </div>
  )
}

/**
 * Wave 11 (lane 11B): setting up a rollup — WHICH rows (linked notes, a saved
 * view's notes, or this note's trades), WHAT to read from each, and HOW to
 * summarize them. The sentence at the bottom says, in words, what the rollup
 * will work out.
 *
 * Controlled: `value` is the config object, `onChange` gets the next one.
 */
export default function RollupEditor({ value, onChange, defs, savedViews = [], selfId = null }) {
  const cfg = value || {}
  const set = (patch) => onChange({ ...cfg, ...patch })
  const isTrades = cfg.source === 'trades'
  const wantsValue = cfg.aggregate && cfg.aggregate !== 'count'
  // Kind of note is not OFFERED here while journal styles are off, unless this rollup already names it.
  const readable = (defs || []).filter((d) => d.id !== selfId && d.source !== 'financial_derived'
    && isOfferable(d, cfg.propertyId) && (
    d.type === 'number' || d.type === 'formula' || (cfg.aggregate === 'win_rate' && d.type === 'select')))
  const prop = (defs || []).find((d) => d.id === cfg.propertyId)
  const needsOption = cfg.aggregate === 'win_rate' && (isTrades ? cfg.tradeField === 'result' : prop?.type === 'select')
  const tradeFields = TRADE_FIELDS.filter((f) => f.value !== 'result' || cfg.aggregate === 'win_rate')

  return (
    <div className={styles.wrap}>
      <div>
        <Pick name="Summarize" value={cfg.source} options={ROLLUP_SOURCES}
          onChange={(v) => set({ source: v, propertyId: undefined, tradeField: undefined, optionId: undefined })} />
        {cfg.source === 'saved_view' && (
          <Pick name="Saved view" value={cfg.savedViewId} options={savedViews.map((v) => ({ value: v.id, label: v.name }))}
            onChange={(v) => set({ savedViewId: v })}
            none={savedViews.length ? null : <span className={rows.text}>You have no saved views yet. Save one from the list of your notes first.</span>} />
        )}
        <Pick name="Calculate" value={cfg.aggregate} options={ROLLUP_AGGREGATES}
          onChange={(v) => set({ aggregate: v, optionId: undefined })} />
        {wantsValue && isTrades && (
          <Pick name="Of the trade's" value={cfg.tradeField} options={tradeFields}
            onChange={(v) => set({ tradeField: v, optionId: v === 'result' ? 'Win' : undefined })} />
        )}
        {wantsValue && !isTrades && cfg.source && (
          <Pick name="Of the property" value={cfg.propertyId} options={readable.map((d) => ({ value: d.id, label: d.name }))}
            onChange={(v) => set({ propertyId: v, optionId: undefined })}
            none={readable.length ? null : <span className={rows.text}>Add a number or formula property first.</span>} />
        )}
        {needsOption && (
          <Pick name="Counts as a win" value={cfg.optionId} onChange={(v) => set({ optionId: v })}
            options={isTrades
              ? TRADE_RESULTS.map((x) => ({ value: x, label: x === 'BE' ? 'Break even' : x }))
              : (prop?.options || []).map((o) => ({ value: o.id, label: o.label }))} />
        )}
      </div>
      {cfg.aggregate === 'win_rate' && !needsOption && (
        <p className={styles.help}>Win rate is the share of rows whose value is above 0.</p>
      )}
      <div className={styles.status} role="status" aria-live="polite">
        {rollupReady(cfg) ? describeRollup(cfg, defs, savedViews) : 'Choose what to summarize and how.'}
      </div>
    </div>
  )
}

// `rollupReady` lives in lib/formula/computed.js (go-live wave 1, fix round 2), so the properties panel can disable
// Save without fetching this editor's chunk; re-exported here for its existing readers.
export { rollupReady } from '../../lib/formula/computed'
