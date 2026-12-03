// app/src/components/chart/builder/studio/goals.js
//
// ─── ⭐ THE START SCREEN: WHAT DO YOU WANT TO CATCH? (ruling B, 2026-12-01) ───────────────────
//
// A trader who does not know indicator names starts from a GOAL in their own words. Each tile opens a
// short guided step: two or three ways of saying that goal, each one tap from being built on the
// member's chart. ⛔ No indicator-name jargon in any title, line or idea: an idea is a sentence a
// trader would say, and it is sent to the assistant exactly as written.

export const GOALS = Object.freeze([
  { id: 'breakouts', title: 'Spot breakouts', line: 'Price clearing a high, ideally on volume',
    ideas: ['Show me when it breaks out on big volume', 'Mark the first close above the highest high of the last 7 weeks', 'Arrow when price closes at a new 50-day high'] },
  { id: 'undercut', title: 'Undercut & rally', line: 'A shakeout below a low that is bought back',
    ideas: ['Undercut and rally of the prior low', 'Mark days that dip below the 21-day average and close back above it', 'Arrow when it undercuts last week’s low and closes green'] },
  { id: 'trend', title: 'Trend strength', line: 'Is the move healthy or tiring?',
    ideas: ['Arrow on the first day the 10, 21 and 50-day averages line up', 'Show when price is above a rising 50-day average', 'Color the bars green while the 21-day average is rising'] },
  { id: 'spy', title: 'Compare to SPY', line: 'Stronger or weaker than the market',
    ideas: ['Is this stock stronger than SPY right now?', 'Draw this stock divided by SPY and mark new highs of that line', 'Mark days it is up while SPY is down'] },
  { id: 'stops', title: 'Stops & exits', line: 'Where to get out, drawn on the chart',
    ideas: ['Draw a stop that trails 2 ATR under price', 'Mark the first close below the 21-day average', 'Line at the lowest low of the last 10 days'] },
  { id: 'earnings', title: 'Earnings moves', line: 'Gaps and reactions around reports',
    ideas: ['Mark gaps up of more than 5% on heavy volume', 'Shade the days around earnings', 'Arrow when it gaps up and closes near the high'] },
  { id: 'volume', title: 'Volume surges', line: 'Days the big money shows up',
    ideas: ['Volume above 2 times its 50-day average', 'Mark the highest volume day of the last year', 'Color volume bars blue when volume is above 1.5 times average'] },
  { id: 'trades', title: 'My trades', line: 'Your own entries and exits on the chart',
    ideas: ['Mark my entries and exits on this chart', 'Draw my stop levels from my trades'] },
])

/** Plain example ideas shown under the tiles, one tap each. */
export const EXAMPLE_IDEAS = Object.freeze([
  'Show me when it breaks out on big volume',
  'Mark pullbacks to the 21-day average that hold',
  'Is this stock stronger than the market right now?',
])

/** The steps the thinking line walks through while a turn is in flight (rule: a progress feel, never a seconds counter). */
export const THINKING_STEPS = Object.freeze([
  'Reading your idea',
  'Matching it to the chart’s data',
  'Building the rule',
  'Checking it on your chart',
  'Drawing it',
])
/** When each step after the first starts (ms after the request left). The last one holds until the answer comes. */
export const THINKING_AT_MS = Object.freeze([0, 1800, 4500, 9000, 14000])
