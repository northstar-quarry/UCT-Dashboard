/**
 * Compact tool-call chip. Click to expand args + result JSON.
 *
 * Props:
 *   toolCall: { id, name, args, status }
 *   toolResult?: { tool_call_id, result }
 *   summary?: string   // optional 1-line summary for display
 */
import { useState } from 'react'
import UIcon from '../../../components/ui/UIcon'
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
const TOOL_WORDS = { get_aggregates: 'Your totals', get_trade_by_id: 'One trade', set_a_plus_setups: 'Set A+ setups', setup_winrate: 'Setup win rate' }
function toolWords(name) {
  const s = String(name || '').replace(/^(get|list|check|analyze|find|lookup|search)_/, '').replace(/_/g, ' ').trim()
  return Object.hasOwn(TOOL_WORDS, name) ? TOOL_WORDS[name] : s.charAt(0).toUpperCase() + s.slice(1)
}

export default function ChatToolChip({ toolCall, toolResult, summary }) {
  const [open, setOpen] = useState(false)
  const icon = TOOL_ICONS[toolCall.name] || 'wrench'
  const label = summary || toolWords(toolCall.name)
  return (
    <div style={{ display: 'inline-block', margin: '4px 4px 4px 0' }}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className={styles.act}
        aria-expanded={open}
      >
        <UIcon name={icon} size={12} gold={false} />{label}
      </button>
      {open && (
        <pre style={{
          marginTop: 4, padding: 8, fontSize: 10, lineHeight: 1.4,
          background: 'rgba(0,0,0,0.4)', border: '1px solid var(--border)',
          borderRadius: 6, maxWidth: 600, overflow: 'auto',
        }}>
          {JSON.stringify({ args: toolCall.args, result: toolResult?.result }, null, 2)}
        </pre>
      )}
    </div>
  )
}
