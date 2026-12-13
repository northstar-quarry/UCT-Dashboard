// app/src/pages/screener/indicatorScan/ConditionRow.jsx
//
// One condition of an indicator scan: an output, a rule, and the rule's own value. The rule's words are the
// server's rules (`indicator_scan.parse_test`); whatever the server refuses it names, and the builder shows it.
import {
  KIND_LEVEL, KIND_SIGNAL, KIND_CROSS, KIND_STATE, RULE_KINDS, LEVEL_CONDITIONS, SIGNAL_POLICIES, STATE_MODES,
  conditionProblem,
} from './scanConditions'
import styles from './IndicatorScan.module.css'
import Input from '../../../components/ui/Input'
import Select from '../../../components/ui/Select'

/**
 * @param {object} props
 * @param {object} props.cond the row (`scanConditions.newCondition`)
 * @param {number} props.index 0-based, for labels ("Condition 2")
 * @param {{key: string, label: string}[]} props.outputs the indicator's outputs
 * @param {Function} props.onChange `(nextRow) => void`
 * @param {Function} [props.onRemove] absent: the row cannot be removed (the only one)
 * @param {boolean} [props.showProblem] show the row's own problem (after a run was asked for)
 */
export default function ConditionRow({ cond, index, outputs, onChange, onRemove, showProblem }) {
  const n = index + 1
  const set = (patch) => onChange({ ...cond, ...patch })
  const problem = showProblem ? conditionProblem(cond) : null
  const problemId = problem ? `cond-${cond.id}-problem` : undefined
  const sel = (label, value, options, onSel, extra = {}) => (
    <label className={styles.field}>
      <span className={styles.fieldLabel}>{label}</span>
      <Select className={styles.select} aria-label={`Condition ${n} ${label.toLowerCase()}`} value={value}
        aria-describedby={problemId} onChange={(e) => onSel(e.target.value)} {...extra}>
        {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </Select>
    </label>
  )
  const outputOptions = outputs.map((o) => [o.key, o.label])
  return (
    <fieldset className={styles.condition} data-testid="scan-condition" data-condition-index={index}>
      <legend className={styles.conditionLegend}>Condition {n}</legend>
      <div className={styles.conditionFields}>
        {sel('Output', cond.output, outputOptions.length ? outputOptions : [['', 'No outputs']], (v) => set({ output: v }))}
        {sel('Rule', cond.kind, RULE_KINDS, (v) => set({ kind: v }))}
        {cond.kind === KIND_LEVEL && (
          <>
            {sel('Test', cond.condition, LEVEL_CONDITIONS, (v) => set({ condition: v }))}
            <label className={styles.field}>
              <span className={styles.fieldLabel}>Value</span>
              <Input type="number" inputMode="decimal" step="any" className={styles.number}
                aria-label={`Condition ${n} value`} aria-describedby={problemId} error={problem ? true : undefined}
                value={cond.threshold} onChange={(e) => set({ threshold: e.target.value })} />
            </label>
          </>
        )}
        {cond.kind === KIND_SIGNAL && sel('Test', cond.policy, SIGNAL_POLICIES, (v) => set({ policy: v }))}
        {cond.kind === KIND_CROSS && (
          <>
            {sel('Test', cond.condition, LEVEL_CONDITIONS, (v) => set({ condition: v }))}
            {sel('Other output', cond.other, [['', 'Choose…'], ...outputOptions.filter(([k]) => k !== cond.output)],
              (v) => set({ other: v }))}
          </>
        )}
        {cond.kind === KIND_STATE && (
          <>
            {sel('Test', cond.mode, STATE_MODES, (v) => set({ mode: v }))}
            <label className={styles.field}>
              <span className={styles.fieldLabel}>State</span>
              <Input type="number" step="1" className={styles.number} aria-label={`Condition ${n} state`}
                aria-describedby={problemId} error={problem ? true : undefined}
                value={cond.equals} onChange={(e) => set({ equals: e.target.value })} />
            </label>
          </>
        )}
        {onRemove && (
          <button type="button" className={styles.iconBtn} onClick={onRemove} aria-label={`Remove condition ${n}`}>
            Remove
          </button>
        )}
      </div>
      {problem && <p className={styles.problem} id={problemId} role="alert">{problem}</p>}
    </fieldset>
  )
}
