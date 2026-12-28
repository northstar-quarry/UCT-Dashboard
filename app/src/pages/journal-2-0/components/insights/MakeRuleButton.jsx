/**
 * "Make it a rule", beside a mistake: a small window with the rule already worded, to be changed and saved. A rule is a
 * reminder and a line of the checklist; it changes nothing about how trades are logged. What it came from is kept with it
 * ("Chasing: 17 trades, -$1,250.00 in all").
 *
 * Rules belong to one account: without one, or with the `makeRule` switch off, nothing is drawn and nothing is asked of the
 * server. A mistake that is a rule already says so.
 */
import { useState } from 'react'
import PrivateDollars from '../../../../components/a11y/PrivateDollars'
import { useFeatureFlag } from '../../featureFlags'
import useJournalRules from '../../hooks/useJournalRules'
import { fmtSignedDollar } from '../../lib/calendar'
import tagWords from '../../lib/tagWords'
import Toast from '../Toast'
import { plural } from '../analytics/partWords'
import p from '../analytics/parts.module.css'
import RuleWindow from './RuleWindow'

// A first wording for each of the Journal's own mistakes.
const RULE_LABELS = {
  no_stop: 'Always log a stop before entry',
  revenge: 'No re-entry within 30 min of a loss',
  oversized: 'Never exceed my max size',
  overtrading: 'Cap my daily trade count',
  chasing: 'No chasing extended entries',
  fomo: 'No FOMO entries',
  late_entry: 'No late entries: take the trigger or pass',
  early_exit: 'Hold winners to my planned target',
  cut_winner: 'Let winners run to target',
  added_to_loser: 'Never add to a loser',
  countertrend: 'No countertrend trades',
  ignored_thesis: 'Honor my written thesis',
  broke_loss_rule: 'Respect my daily loss limit',
  broke_size_rule: 'Respect my max position size',
  broke_checklist: 'Complete my checklist before entry',
  boredom: 'No boredom trades',
  hesitation: 'Take the setup the moment it triggers',
}
const firstWording = (mistake) => RULE_LABELS[mistake] || RULE_LABELS[String(mistake).toLowerCase()] || `Avoid: ${tagWords(mistake).toLowerCase()}`

export default function MakeRuleButton({ mistake, count, total, accountId, onCreated }) {
  const on = useFeatureFlag('makeRule')
  const { rules, create } = useJournalRules(on && accountId ? accountId : null)
  const [open, setOpen] = useState(false)
  const [said, setSaid] = useState(null)
  if (!on || !accountId) return null
  if (rules.some((r) => r.sourceType === 'psychology' && r.sourceId === mistake)) return <span className={p.few}>In my rules</span>

  const evidence = `${tagWords(mistake)}: ${plural(count, 'trade')}, ${/* privacy: drawn through PrivateDollars */ fmtSignedDollar(total || 0)} in all`
  const save = async (label) => {
    if (!(await create({ label, evidence, sourceType: 'psychology', sourceId: mistake }))) return false
    setOpen(false)
    setSaid('Rule saved.')
    onCreated?.()
    return true
  }
  return (
    <>
      <button type="button" className={`${p.quiet} ${p.onRow}`} aria-label={`Make a rule from ${tagWords(mistake)}`} onClick={() => setOpen(true)}>Make it a rule</button>
      {open && (
        <RuleWindow
          first={firstWording(mistake)} from={<PrivateDollars text={evidence} />} save={save} onClose={() => setOpen(false)}
          failedText="The rule could not be saved. Your words are still here: try again."
        />
      )}
      <Toast message={said} onDismiss={() => setSaid(null)} />
    </>
  )
}
