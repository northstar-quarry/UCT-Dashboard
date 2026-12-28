/**
 * What Compass looked at for an answer: the names of its tools in a line, and under them what the one that is open said
 * (compass/Found.jsx).
 *
 * Props:
 *   calls: [{ id, name, args, status }]
 *   results: { [tool_call_id]: { tool_call_id, result } }
 *   summaries: { [tool_call_id]: string }   // shown instead of the tool's name
 */
import { useId, useState } from 'react'
import UIcon from '../../../components/ui/UIcon'
import Found from './compass/Found'
import styles from './CoachWriting.module.css'

const TOOL_ICONS = {
  list_recent_trades: 'search', get_aggregates: 'breadth', get_open_positions: 'equity',
  get_trader_profile: 'user', get_recent_recaps: 'document', get_account_settings: 'gear',
  get_setup_stats: 'patterns', find_arcs: 'refresh',
  analyze_time_of_day: 'clock', analyze_day_of_week: 'calendar',
  analyze_hold_duration: 'clock', analyze_sequence: 'refresh',
  analyze_sizing_curve: 'ruler', analyze_correlation: 'link', compare_setups: 'scale',
  tag_trade: 'tag', set_weekly_focus: 'compass', mute_setup: 'volumeOff', unmute_setup: 'volume',
  set_a_plus_setups: 'star', update_discipline_setting: 'shield',
  schedule_paper_only_day: 'edit',
}

/** What Compass looked at, in words: `get_setup_stats` is "Setup stats". */
const TOOL_WORDS = {
  get_aggregates: 'Your totals', get_trade_by_id: 'One trade', get_trader_profile: 'What it knows about you', set_a_plus_setups: 'Set A+ setups',
  setup_winrate: 'Setup win rate', search_my_notes: 'Your notes', ask_the_brain: 'UCT research', size_a_trade: 'Position size', pre_trade_verdict: 'Pre-trade check',
  check_profile_divergence: 'Your habits and your profile', find_arcs: 'Good and bad runs', get_regime: 'Exposure backdrop',
  record_onboarding_answer: 'Your answer', get_onboarding_progress: 'Where the interview stands', complete_onboarding: 'End of the interview',
}
function toolWords(name) {
  const s = String(name || '').replace(/^(get|list|check|analyze|find|lookup|search)_/, '').replace(/_/g, ' ').trim()
  return Object.hasOwn(TOOL_WORDS, name) ? TOOL_WORDS[name] : s.charAt(0).toUpperCase() + s.slice(1)
}

export default function ChatToolChips({ calls, results = {}, summaries = {} }) {
  const [open, setOpen] = useState(null)
  const id = useId()
  const shown = calls.find((c) => c.id === open)
  const words = (c) => summaries[c.id] || toolWords(c.name)
  return (
    <div className={styles.looked}>
      <span>Looked at</span>
      {calls.map((c) => (
        <button key={c.id} type="button" className={styles.look} aria-expanded={open === c.id} aria-controls={open === c.id ? id : undefined} onClick={() => setOpen(open === c.id ? null : c.id)}>
          <UIcon name={TOOL_ICONS[c.name] || 'wrench'} size={12} gold={false} />{words(c)}
        </button>
      ))}
      {shown && <div id={id} className={styles.found} role="region" aria-label={words(shown)}><Found name={words(shown)} result={results[shown.id] ? results[shown.id].result ?? null : undefined} /></div>}
    </div>
  )
}
