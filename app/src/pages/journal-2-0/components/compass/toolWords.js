/** The tools of Compass in words, each with its picture, and the ones that change something. */

const ICONS = {
  list_recent_trades: 'search', get_trade_by_id: 'journal', get_aggregates: 'breadth', get_open_positions: 'equity', portfolio_heat: 'equity',
  get_trader_profile: 'user', get_recent_recaps: 'document', get_account_settings: 'gear', search_my_notes: 'document',
  get_setup_stats: 'patterns', setup_winrate: 'patterns', find_historical_analogs: 'patterns', find_patterns_on_ticker: 'patterns', scan_active_patterns: 'patterns', list_pattern_types: 'patterns',
  find_arcs: 'refresh', analyze_sequence: 'refresh', analyze_time_of_day: 'clock', analyze_day_of_week: 'calendar', analyze_hold_duration: 'clock',
  analyze_sizing_curve: 'ruler', size_a_trade: 'ruler', analyze_correlation: 'equity', compare_setups: 'scale', check_profile_divergence: 'scale', grade_ticker: 'scale', grade_watchlist: 'scale',
  pre_trade_verdict: 'shield', check_active_interventions: 'bell', get_quote: 'chart', get_movers: 'markets', get_regime: 'markets', get_breadth: 'breadth', get_earnings_intel: 'earnings', get_earnings_this_week: 'earnings',
  ask_the_brain: 'library', lookup_playbook: 'book', record_onboarding_answer: 'edit', get_onboarding_progress: 'compass', list_pending_profile_suggestions: 'user',
  tag_trade: 'tag', record_trade_lesson: 'edit', set_weekly_focus: 'compass', mute_setup: 'volumeOff', unmute_setup: 'volume', set_a_plus_setups: 'star',
  update_discipline_setting: 'shield', propose_account_settings: 'gear', schedule_paper_only_day: 'calendar', update_trader_profile: 'user', complete_onboarding: 'user', resolve_profile_suggestion: 'user',
}
export const toolIcon = (name) => (Object.hasOwn(ICONS, name) ? ICONS[name] : 'search')

/** What it looked at, where the name of the tool does not say it: `get_setup_stats` is "Setup stats" by itself. */
const LOOKED_AT = {
  get_aggregates: 'Your totals', get_trade_by_id: 'One trade', get_trader_profile: 'What it knows about you', portfolio_heat: 'Your open risk', search_my_notes: 'Your notes', search_conversation: 'Earlier messages',
  setup_winrate: 'Setup win rate', find_historical_analogs: 'Trades like it', find_patterns_on_ticker: 'Patterns on a chart', scan_active_patterns: 'Patterns today', lookup_playbook: 'UCT playbook', ask_the_brain: 'UCT research',
  find_arcs: 'Good and bad runs', analyze_sequence: 'After a win or a loss', analyze_day_of_week: 'Days of the week', analyze_hold_duration: 'Days held', analyze_sizing_curve: 'Risk per trade', analyze_correlation: 'Open positions',
  size_a_trade: 'Position size', compare_setups: 'Two setups', check_profile_divergence: 'Your habits and your profile', grade_ticker: 'Grade of a stock', grade_watchlist: 'Grades of a watchlist', pre_trade_verdict: 'Pre-trade check',
  check_active_interventions: 'Warnings now', list_pending_profile_suggestions: 'What it wants to ask you', get_quote: 'Price', get_regime: 'Exposure backdrop', get_earnings_intel: 'Earnings',
  record_onboarding_answer: 'Your answer', get_onboarding_progress: 'Where the interview stands',
}
/** What a tool changes. Each of these asks before it does (`requires_confirm` in the server's coach_chat_tools.py). */
export const CHANGES = {
  tag_trade: 'Tags of a trade', record_trade_lesson: 'Notes of a trade', set_weekly_focus: 'Your focus for the week', mute_setup: 'Muted setups', unmute_setup: 'Muted setups', set_a_plus_setups: 'A+ setups',
  update_discipline_setting: 'Account settings', propose_account_settings: 'Account settings', schedule_paper_only_day: 'Paper-only days',
  update_trader_profile: 'What it knows about you', complete_onboarding: 'What it knows about you', resolve_profile_suggestion: 'What it wants to ask you',
}

export default function toolWords(name) {
  for (const words of [CHANGES, LOOKED_AT]) if (Object.hasOwn(words, name)) return words[name]
  const s = String(name || '').replace(/^(get|list|check|analyze|find|lookup|search)_/, '').replace(/_/g, ' ').trim()
  return s.charAt(0).toUpperCase() + s.slice(1)
}

/** What became of a change: 'yes', 'no', or null while it is still asked, and where it was never asked because it could not be done. */
export function changed(call, result) {
  if (call.status === 'confirmed') return result ? (result.ok === false ? 'no' : 'yes') : null
  return result?.cancelled ? 'no' : null
}
