/**
 * The account's own rules, in Insights, Psychology: each with what it came from, and a way to dismiss it. A rule leaves the
 * checklist with it, so it asks first. Rules belong to one account: without one, or with the `makeRule` switch off, nothing
 * is drawn and nothing is asked of the server.
 */
import { useState } from 'react'
import PrivateDollars from '../../../../components/a11y/PrivateDollars'
import UIcon from '../../../../components/ui/UIcon'
import { useFeatureFlag } from '../../featureFlags'
import useJournalRules from '../../hooks/useJournalRules'
import ConfirmModal from '../ConfirmModal'
import LoadFailed, { SaveFailed } from '../LoadFailed'
import { Nothing, Part } from '../analytics/parts'
import p from '../analytics/parts.module.css'
import s from './MyRulesList.module.css'

export default function MyRulesList({ accountId, fromMistakes = false }) {
  const on = useFeatureFlag('makeRule')
  const { rules, isLoading, error, mutate, dismiss } = useJournalRules(on && accountId ? accountId : null)
  const [asking, setAsking] = useState(null)
  const [failed, setFailed] = useState(false)
  if (!on || !accountId || isLoading) return null

  const go = async () => {
    const rule = asking
    setAsking(null)
    setFailed((await dismiss(rule.id)) === undefined)
  }
  if (!rules.length && !error && !failed) {
    return fromMistakes ? <Part title="My rules"><Nothing>None yet. “Make it a rule”, beside a mistake, turns it into one.</Nothing></Part> : null
  }
  return (
    <Part title="My rules">
      {error && !rules.length && <LoadFailed what="your rules" error={error} onRetry={mutate} />}
      {failed && <SaveFailed message="That rule could not be dismissed. Try again." onDismiss={() => setFailed(false)} />}
      {rules.length > 0 && (
        <ul className={s.list} aria-label="My rules">
          {rules.map((rule) => (
            <li key={rule.id} className={s.item}>
              <span className={s.words}>
                <span className={s.label}>{rule.label}</span>
                {rule.evidence && <span className={s.evidence}><PrivateDollars text={rule.evidence} /></span>}
              </span>
              <button type="button" className={`${p.icon} ${s.away}`} aria-label={`Dismiss rule: ${rule.label}`} title="Dismiss" onClick={() => setAsking(rule)}>
                <UIcon name="x" size={14} gold={false} />
              </button>
            </li>
          ))}
        </ul>
      )}
      {asking && (
        <ConfirmModal
          title="Dismiss this rule?" confirmLabel="Dismiss the rule" onConfirm={go} onClose={() => setAsking(null)}
          body={`“${asking.label}” leaves your rules and your checklist.`}
        />
      )}
    </Part>
  )
}
