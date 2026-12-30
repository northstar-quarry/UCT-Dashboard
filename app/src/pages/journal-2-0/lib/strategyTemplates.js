/**
 * Strategy templates: the legs each strategy of the option form is made of, with the right side and
 * contract type; strike, expiration and entry price are for the member to fill in.
 *
 * The 14+ templates below mirror VALID_STRATEGY_TYPES in options.py.
 * Keep in sync.
 *
 * Each template:
 *  - `type` (matches backend VALID_STRATEGY_TYPES)
 *  - `label` (display)
 *  - `direction` (default — user can override)
 *  - `legs` (template scaffolds — `strike`/`expiration`/`qty`/`entry_price`
 *    start as '' for the user to fill in)
 *  - `hint` (which strike goes where, or what it can lose: one line over the legs)
 */

const mk = (side, contractType, overrides = {}) => ({
  side,
  contractType,
  strike: '',
  expiration: '',
  qty: 1,
  entryPrice: '',
  ...overrides,
})

export const STRATEGY_TEMPLATES = {
  // ── Single-leg ─────────────────────────────────────────────────────────
  long_call: {
    type: 'long_call',
    label: 'Long call',
    direction: 'bullish',
    category: 'Single-leg',
    hint: 'The most it can lose is what you pay.',
    legs: [mk('buy', 'call')],
  },
  long_put: {
    type: 'long_put',
    label: 'Long put',
    direction: 'bearish',
    category: 'Single-leg',
    hint: 'The most it can lose is what you pay.',
    legs: [mk('buy', 'put')],
  },
  short_call: {
    type: 'short_call',
    label: 'Short call',
    direction: 'bearish',
    category: 'Single-leg',
    hint: 'Its loss has no limit.',
    legs: [mk('sell', 'call')],
  },
  short_put: {
    type: 'short_put',
    label: 'Short put',
    direction: 'bullish',
    category: 'Single-leg',
    hint: 'If it is assigned, you buy the shares at the strike.',
    legs: [mk('sell', 'put')],
  },

  // ── Two-leg verticals ──────────────────────────────────────────────────
  vertical_debit_call: {
    type: 'vertical_debit_call',
    label: 'Call debit spread (bull call)',
    direction: 'bullish',
    category: 'Vertical',
    hint: 'Buy the lower strike, sell the higher one.',
    legs: [mk('buy', 'call'), mk('sell', 'call')],
  },
  vertical_credit_call: {
    type: 'vertical_credit_call',
    label: 'Call credit spread (bear call)',
    direction: 'bearish',
    category: 'Vertical',
    hint: 'Sell the lower strike, buy the higher one.',
    legs: [mk('sell', 'call'), mk('buy', 'call')],
  },
  vertical_debit_put: {
    type: 'vertical_debit_put',
    label: 'Put debit spread (bear put)',
    direction: 'bearish',
    category: 'Vertical',
    hint: 'Buy the higher strike, sell the lower one.',
    legs: [mk('buy', 'put'), mk('sell', 'put')],
  },
  vertical_credit_put: {
    type: 'vertical_credit_put',
    label: 'Put credit spread (bull put)',
    direction: 'bullish',
    category: 'Vertical',
    hint: 'Sell the higher strike, buy the lower one.',
    legs: [mk('sell', 'put'), mk('buy', 'put')],
  },

  // ── Two-leg volatility / time ──────────────────────────────────────────
  straddle: {
    type: 'straddle',
    label: 'Long straddle',
    direction: 'neutral',
    category: 'Volatility',
    hint: 'A call and a put at the same strike.',
    legs: [mk('buy', 'call'), mk('buy', 'put')],
  },
  strangle: {
    type: 'strangle',
    label: 'Long strangle',
    direction: 'neutral',
    category: 'Volatility',
    hint: 'A call above the price and a put below it.',
    legs: [mk('buy', 'call'), mk('buy', 'put')],
  },
  calendar: {
    type: 'calendar',
    label: 'Calendar spread',
    direction: 'neutral',
    category: 'Time',
    hint: 'One strike: sell the near month, buy the later one.',
    legs: [
      mk('sell', 'call'),   // near-month
      mk('buy', 'call'),    // back-month (same strike, later exp)
    ],
  },
  diagonal: {
    type: 'diagonal',
    label: 'Diagonal spread',
    direction: 'bullish',
    category: 'Time',
    hint: 'Two strikes: sell the near month, buy the later one.',
    legs: [
      mk('sell', 'call'),
      mk('buy', 'call'),
    ],
  },

  // ── Four-leg ───────────────────────────────────────────────────────────
  iron_condor: {
    type: 'iron_condor',
    label: 'Iron condor',
    direction: 'neutral',
    category: 'Four-leg',
    hint: 'Sell a put spread below the price and a call spread above it.',
    legs: [
      mk('sell', 'put'),    // short lower put
      mk('buy', 'put'),     // long further-OTM put
      mk('sell', 'call'),   // short upper call
      mk('buy', 'call'),    // long further-OTM call
    ],
  },
  iron_butterfly: {
    type: 'iron_butterfly',
    label: 'Iron butterfly',
    direction: 'neutral',
    category: 'Four-leg',
    hint: 'Sell a put and a call at one strike, buy one of each further out.',
    legs: [
      mk('sell', 'put'),   // short ATM put
      mk('buy', 'put'),    // long lower put
      mk('sell', 'call'),  // short ATM call
      mk('buy', 'call'),   // long higher call
    ],
  },
  call_butterfly: {
    type: 'call_butterfly',
    label: 'Call butterfly',
    direction: 'neutral',
    category: 'Four-leg',
    hint: 'Buy one, sell two at the middle strike, buy one higher.',
    legs: [
      mk('buy', 'call'),
      mk('sell', 'call', { qty: 2 }),
      mk('buy', 'call'),
    ],
  },
  put_butterfly: {
    type: 'put_butterfly',
    label: 'Put butterfly',
    direction: 'neutral',
    category: 'Four-leg',
    hint: 'Buy one, sell two at the middle strike, buy one lower.',
    legs: [
      mk('buy', 'put'),
      mk('sell', 'put', { qty: 2 }),
      mk('buy', 'put'),
    ],
  },

  custom: {
    type: 'custom',
    label: 'Custom',
    direction: 'neutral',
    category: 'Other',
    hint: 'Any legs you like. Its max risk and its R are not worked out.',
    legs: [mk('buy', 'call')],
  },
}

/** Array form, preserving category order for menu rendering. */
export const STRATEGY_TEMPLATE_LIST = [
  'long_call', 'long_put', 'short_call', 'short_put',
  'vertical_debit_call', 'vertical_credit_call',
  'vertical_debit_put', 'vertical_credit_put',
  'straddle', 'strangle',
  'calendar', 'diagonal',
  'iron_condor', 'iron_butterfly',
  'call_butterfly', 'put_butterfly',
  'custom',
].map(k => STRATEGY_TEMPLATES[k])

/** Grouped by category for the picker menu. */
export const STRATEGY_TEMPLATES_BY_CATEGORY = STRATEGY_TEMPLATE_LIST.reduce(
  (acc, tpl) => {
    if (!acc[tpl.category]) acc[tpl.category] = []
    acc[tpl.category].push(tpl)
    return acc
  },
  {},
)
