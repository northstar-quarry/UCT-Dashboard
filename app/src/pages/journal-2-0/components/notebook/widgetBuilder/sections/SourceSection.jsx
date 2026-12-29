import ChoiceMenu from '../../../../../../components/chart/ChoiceMenu'
import Section, { OpenBtn, PickerHead, PickRow } from './Section'
import { allAccountsOnly, sourceOf } from '../builderCatalog'
import p from '../../library/parts.module.css'
import styles from '../WidgetBuilderSheet.module.css'

/** The choice that means every account; a ChoiceMenu value is never empty. */
const EVERY = 'all'

/**
 * "What to look at": which rows the widget counts, with the chosen one's line under it, and "Accounts": all of them
 * (the default) or one, shown on the widget. A routine or tracker source covers every account (plan.S_TOOL_ACCOUNTS),
 * so there it is not shown at all (wave 9).
 */
export default function SourceSection({ cat, plan, accounts, onOpen, onAccounts }) {
  const src = sourceOf(cat, plan)
  const chosen = plan.accounts && typeof plan.accounts === 'object' ? plan.accounts.id : ''
  return (
    <Section id="source" title="What to look at" hint={src?.description} end={(
      <OpenBtn aria-label={`What to look at: ${src?.label || plan.source}. Change`} onClick={(e) => onOpen(e.currentTarget)}>
        {src?.label || plan.source}
      </OpenBtn>
    )}>
      {!allAccountsOnly(cat, plan.source) && (
        <div className={p.setting}>
          <span className={p.settingName}>Accounts</span>
          <ChoiceMenu ariaLabel="Accounts" value={chosen || EVERY}
            onChange={(v) => onAccounts(v === EVERY ? 'all' : { id: v })}
            options={[
              { value: EVERY, label: 'All my accounts' },
              ...[...accounts.entries()].map(([id, label]) => ({ value: id, label })),
              ...(chosen && !accounts.has(chosen) ? [{ value: chosen, label: 'An account no longer in your Journal' }] : []),
            ]} />
        </div>
      )}
    </Section>
  )
}

/** The list of what a widget can look at, each with its one line (spec 5.2). Another choice starts the filters, the
 *  split and the order over, so the page says so when there is something to lose; Undo brings them back. */
export function SourcePicker({ cat, plan, onPick, onBack }) {
  const loses = plan.filters.length > 0 || !!plan.split || (plan.formulas || []).length > 0
  return (
    <div className={styles.page}>
      <PickerHead title="What to look at" onBack={onBack} />
      {loses && <p className={p.note}>Another choice starts the filters, the split and your own fields over.</p>}
      <ul className={p.list} aria-label="What to look at">
        {[...cat.sources.values()].map((s) => (
          <li key={s.key}>
            <PickRow on={s.key === plan.source} label={s.label} hint={s.description} onClick={() => onPick(s.key)} />
          </li>
        ))}
      </ul>
    </div>
  )
}
