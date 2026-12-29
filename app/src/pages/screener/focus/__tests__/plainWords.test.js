import { expect, test } from 'vitest'
import { plainMeta } from '../plainWords'

test('plainMeta relabels only the columns it has a plain name for', () => {
  const meta = { categories: [{ key: 'technical' }], filters: [
    { key: 'adr_pct', label: 'ADR %', presets: [{ label: 'Over 4%' }] },
    { key: 'rs_rank', label: 'RS Rank', presets: [] },
  ] }
  const out = plainMeta(meta)
  expect(out.filters.map(f => f.label)).toEqual(['Avg daily range', 'RS Rank'])
  expect(out.filters[0].presets).toBe(meta.filters[0].presets)
  expect(out.filters[1]).toBe(meta.filters[1])
  expect(out.categories).toBe(meta.categories)
  expect(meta.filters[0].label).toBe('ADR %')           // the server's meta is not mutated
})
test('plainMeta hands back the same object when nothing moves, and passes a missing meta through', () => {
  const meta = { filters: [{ key: 'rs_rank', label: 'RS Rank' }] }
  expect(plainMeta(meta)).toBe(meta)
  expect(plainMeta(null)).toBe(null)
  expect(plainMeta(undefined)).toBe(undefined)
})

// Volume vs usual BY NOW (live `rvol_live`): the chart pane prefers it to the completed-session ratio.
test('the volume fact prefers the live by-now reading and falls back to the session ratio', async () => {
  const { volumeFact, plainColumnLabel } = await import('../plainWords')
  expect(volumeFact({ rvol_live: 2.34, vol_ratio: 0.8 })).toBe('Volume 2.3× usual by now')
  expect(volumeFact({ rvol_live: null, vol_ratio: 2.3 })).toBe('Volume 2.3× avg')
  expect(volumeFact({ vol_ratio: 2.3 })).toBe('Volume 2.3× avg')
  expect(volumeFact({})).toBe(null)
  expect(plainColumnLabel('rvol_live')).toBe('Volume vs usual by now')
})

// The live tier sets the high flags from the INTRADAY high while distances read the close.
test('the high flags say the stock HIT the high, not that it closed there', async () => {
  const { plainColumnLabel } = await import('../plainWords')
  expect(plainColumnLabel('new_52w_high')).toBe('Hit a 52-week high')
  expect(plainColumnLabel('new_ath')).toBe('Hit an all-time high')
})
test('sentenceCase lowers capitalised words after the first and keeps codes', async () => {
  const { sentenceCase } = await import('../plainWords')
  expect(sentenceCase('Flat Base')).toBe('Flat base')
  expect(sentenceCase('Cup with Handle')).toBe('Cup with handle')
  expect(sentenceCase('Buyable Gap-Up')).toBe('Buyable gap-up')
  expect(sentenceCase('Early entry inside a cup (3-C)')).toBe('Early entry inside a cup (3-C)')
  expect(sentenceCase('EMA Crossback')).toBe('EMA crossback')
})
test('structureSentence reads naturally for states, plurals and textbook names', async () => {
  const { structureSentence } = await import('../plainWords')
  expect(structureSentence('Declining Structure')).toBe('In a downtrend: lower highs and lows')
  expect(structureSentence('Undefined Structure')).toBe('No clear trend in its swings')
  expect(structureSentence('Three Weeks Tight')).toBe('Has three tight weekly closes')
  expect(structureSentence('Square Box')).toBe('Has a short boxy base')
  expect(structureSentence('Inside Day')).toBe('Has an Inside Day')
  for (const s of ['Advancing Structure', 'Declining Structure', 'Contracting Range', 'Expanding Range', 'Undefined Structure']) {
    expect(structureSentence(s)).not.toMatch(/^Has an? /)
  }
})

// UCT Relative Strength (Phase 2a, 2a-08): every RS column has a plain name, and a fact reads as
// one sentence a member would say — "RS rating 94 of 99, up 6 in a week".
// UCT RS Phase 3 (unit 3-11): the three columns have plain names; only the quadrant says "weekly",
// because only the quadrant is read on weekly bars. The Clenow score is a fraction, never a percent.
test('the Phase 3 RS columns have plain names and the Clenow fact prints the fraction', async () => {
  const { plainColumnLabel, plainFact } = await import('../plainWords')
  expect(plainColumnLabel('rrg_quadrant')).toBe('Rotation vs SPY (weekly)')
  expect(plainColumnLabel('clenow_score')).toBe('Clenow trend score (90 days)')
  expect(plainColumnLabel('vars_state')).toBe('Volatility-adjusted RS vs SPY')
  expect(plainColumnLabel('clenow_score')).not.toMatch(/weekly/i)
  expect(plainColumnLabel('vars_state')).not.toMatch(/weekly/i)
  expect(plainFact('clenow_score', 0.8512)).toBe('Clenow trend score 0.85 over 90 sessions')
  expect(plainFact('clenow_score', -0.1234)).toBe('Clenow trend score -0.12 over 90 sessions')
  expect(plainFact('clenow_score', null)).toBe(null)
  expect(plainFact('rrg_quadrant', 'Leading')).toBe(null)    // a text column has no numeric fact
})

test('the RS columns have plain names and their facts read as one sentence each', async () => {
  const { plainColumnLabel, plainFact, rsRatingFact, rsLineFact, focusChipLabel } = await import('../plainWords')
  const cols = ['rs_new_high', 'rs_nh_before_price', 'rs_nh_red_day', 'rs_nh_bars_ago', 'green_on_red_20',
    'rs_line_above_ma', 'rs_cross_up_bars_ago', 'mansfield', 'mansfield_cross_bars_ago', 'rs_benchmark_agree',
    'rs_rating_ibd', 'rs_rating_chg_5', 'rs_rating_chg_20', 'rs_rating_1m', 'rs_rating_3m', 'rs_rating_6m', 'rs_rating_9m', 'rs_rating_12m']
  for (const c of cols) expect(plainColumnLabel(c), c).toBeTruthy()
  for (const c of cols) expect(plainColumnLabel(c), c).not.toMatch(/weekly/i)
  expect(plainFact('rs_nh_before_price', 1)).toBe('RS line at a 52-week high while price is not')
  expect(plainFact('rs_nh_before_price', 0)).toBe(null)      // the pane says what IS
  expect(plainFact('rs_nh_before_price', null)).toBe(null)
  expect(plainFact('rs_nh_bars_ago', 0)).toBe('RS line at a 52-week high today')
  expect(plainFact('rs_nh_bars_ago', 1)).toBe('RS high 1 session ago')
  expect(plainFact('rs_nh_bars_ago', 12)).toBe('RS high 12 sessions ago')
  expect(plainFact('green_on_red_20', 4)).toBe('Up on 4 down days in the last 20 sessions')
  expect(plainFact('mansfield', 3.214)).toBe('Mansfield RS +3.21% vs its 200-day avg')
  expect(plainFact('mansfield', -0.5)).toBe('Mansfield RS -0.50% vs its 200-day avg')
  expect(plainFact('rs_rating_ibd', 94)).toBe('RS rating 94 of 99')
  expect(rsRatingFact({ rs_rating_ibd: 94, rs_rating_chg_5: 6 })).toBe('RS rating 94 of 99, up 6 in a week')
  expect(rsRatingFact({ rs_rating_ibd: 94, rs_rating_chg_5: -2 })).toBe('RS rating 94 of 99, down 2 in a week')
  expect(rsRatingFact({ rs_rating_ibd: 94, rs_rating_chg_5: 0 })).toBe('RS rating 94 of 99, unchanged in a week')
  expect(rsRatingFact({ rs_rating_ibd: 94 })).toBe('RS rating 94 of 99')
  expect(rsRatingFact({ rs_rating_ibd: null, rs_rating_chg_5: 6 })).toBe(null)   // no rating, no sentence
  // one RS-line fact: the most specific flag that fired, else the phase
  expect(rsLineFact({ rs_nh_before_price: 1, rs_nh_red_day: 1, rs_new_high: 1, rs_line_above_ma: 1 })).toBe('RS line at a 52-week high while price is not')
  expect(rsLineFact({ rs_nh_before_price: 0, rs_nh_red_day: 1, rs_new_high: 1, rs_line_above_ma: 1 })).toBe('RS line at a 52-week high on a red day')
  expect(rsLineFact({ rs_nh_before_price: 0, rs_nh_red_day: 0, rs_new_high: 1, rs_line_above_ma: 1 })).toBe('RS line at a 52-week high')
  expect(rsLineFact({ rs_nh_before_price: 0, rs_nh_red_day: 0, rs_new_high: 0, rs_line_above_ma: 0 })).toBe('RS line below its 21-day avg')
  expect(rsLineFact({})).toBe(null)
  // the chip reads the plain name with the operator lowered, the family word kept
  expect(focusChipLabel({ key: 'rs_rating_ibd', label: 'RS Rating (IBD-style)', presets: [] }, { op: 'gte', min: 90 })).toBe('RS rating (IBD-style): ≥ 90')
})

test('the shared volume rule is said as one, and a set with anything more in it is only "Custom criteria"', async () => {
  const { logicWords } = await import('../plainWords')
  const volume = { any: [{ key: 'rvol_live', op: 'gte', min: 1.5 }, { all: [{ none: [{ key: 'rvol_live', op: 'gte', min: 0 }] }, { key: 'vol_ratio', op: 'gte', min: 1.5 }] }] }
  expect(logicWords(volume)).toBe('Volume 1.5×+ its usual')
  expect(logicWords({ any: [...volume.any, { key: 'gap_pct', op: 'gte', min: 5 }] })).toBe('Custom criteria')
  expect(logicWords({ any: [volume.any[0]] })).toBe('Custom criteria')
})

test('a distance from a line and the weekly rules read as a trader says them, and any other rule keeps its chip', async () => {
  const { focusChipLabel, wholeWords } = await import('../plainWords')
  const { checkLabel, whyItsHere } = await import('../whyItsHere')
  const says = (key, spec) => focusChipLabel({ key, label: key, unit: '%', presets: [] }, spec)
  expect(says('pct_vs_40wk', { op: 'gt', min: 0 })).toBe('Above the 40-week line')
  expect(says('pct_vs_10wk', { op: 'between', min: 0, max: 2 })).toBe('Up to 2% above the 10-week line')
  expect(says('pct_vs_sma50', { op: 'between', min: -3, max: 0 })).toBe('Up to 3% below the 50-day avg')
  expect(says('pct_vs_sma200', { op: 'lt', max: 0 })).toBe('Below the 200-day avg')
  expect(says('weeks_up', { op: 'gte', min: 1 })).toBe('Closed up last week')
  expect(says('weeks_up', { op: 'gte', min: 3 })).toBe('Closed up 3+ weeks in a row')
  expect(says('on_lists', { op: 'gte', min: 4 })).toBe('On 4 or more ready-made lists')
  expect(says('on_lists', { op: 'gte', min: 1 })).toBe('On a ready-made list')
  expect(says('weekly_vol_ratio', { op: 'gte', min: 1.5 })).toBe('Weekly volume 1.5×+ its 10-week average')
  expect(says('weekly_close_pos', { op: 'gte', min: 70 })).toBe("Closed in the top 30% of the week's range")
  // A rule the sentences do not fit is said by its chip, never by a sentence that means something else.
  for (const [k, spec] of [['pct_vs_40wk', { op: 'gt', min: 5 }], ['pct_vs_10wk', { op: 'between', min: 1, max: 2 }], ['pct_vs_10wk', { op: 'lte', max: 5 }],
    ['weeks_up', { op: 'lte', max: 1 }], ['weeks_up', { op: 'gte', min: 0 }], ['on_lists', { op: 'lte', max: 2 }], ['on_lists', { op: 'gte', min: 0 }], ['chg_pct_1d', { op: 'gte', min: -2 }], ['chg_pct_1d', { op: 'lt', max: 5 }], ['group_chg_1d', { op: 'gte', min: 0 }], ['vs_group_1d', { op: 'lt', max: 1 }], ['group_name', { op: 'in', values: ['A', 'B'] }], ['group_place_1d', { op: 'gte', min: 3 }], ['group_up_pct', { op: 'gte', min: 0 }], ['weekly_close_pos', { op: 'gte', min: 100 }], ['weekly_close_pos', { op: 'between', min: 70, max: 90 }], ['rs_rank', { op: 'gte', min: 80 }]]) {
    expect(wholeWords(k, spec), `${k} ${JSON.stringify(spec)}`).toBeNull()
  }
  expect(says('pct_vs_40wk', { op: 'gt', min: 5 })).toContain('vs 40-week line')
  for (const [k, spec, words] of [
    ['pct_vs_ema20', { op: 'between', min: -3, max: 1 }, '3% below to 1% above the 20-day exp. avg'],
    ['base_pivot_dist_pct', { op: 'between', min: -5, max: 0 }, 'Up to 5% below the buy point'],
    ['dist_52w_high_pct', { op: 'gte', min: -10 }, 'Within 10% of the 52-week high'],
    ['dist_20d_high_pct', { op: 'gte', min: -3 }, 'Within 3% of the 20-day high'],
    ['dist_52w_low_pct', { op: 'gte', min: 30 }, '30%+ above the 52-week low'],
    ['eps_yoy_last', { op: 'gte', min: 25 }, 'EPS up 25%+ in the last report'],
    ['eps_yoy_low_3', { op: 'gte', min: 25 }, 'EPS up 25%+ in each of the last 3 reports'],
    ['sales_yoy_last', { op: 'gte', min: 20 }, 'Sales up 20%+ in the last report'],
    ['eps_accel_reports', { op: 'gte', min: 2 }, 'EPS growth rising 2+ reports in a row'],
    ['dollar_vol_30d', { op: 'gte', min: 20000000 }, 'Trades $20M+ a day'],
    ['chg_pct_1d', { op: 'gte', min: 4 }, 'Up 4%+ today'], ['chg_pct_1d', { op: 'lte', max: -4 }, 'Down 4%+ today'],
    ['group_name', { op: 'in', values: ['Quantum Computing'] }, 'Its group is Quantum Computing'],
    ['group_place_1d', { op: 'lte', max: 5 }, 'In one of the 5 groups rising most today'], ['group_place_1d', { op: 'lte', max: 1 }, 'In the group rising most today'],
    ['group_chg_1d', { op: 'gte', min: 2 }, 'Its group is up 2%+ today'], ['group_chg_1d', { op: 'lt', max: 1 }, 'Its group is up less than 1% today'],
    ['group_chg_1d', { op: 'lte', max: -1 }, 'Its group is down 1%+ today'],
    ['vs_group_1d', { op: 'gte', min: 4 }, '4%+ ahead of its group today'], ['vs_group_1d', { op: 'lte', max: -2 }, '2%+ behind its group today'],
    ['group_up_pct', { op: 'gte', min: 75 }, '75%+ of its group is up today'], ['group_up_pct', { op: 'lte', max: 25 }, '25% or less of its group is up today'],
    ['market_cap', { op: 'gt', min: 250000000 }, 'Market cap over $250M'], ['pct_vs_ema21', { op: 'gt', min: 0 }, 'Above the 21-day exp. avg'],
    ['market_cap', { op: 'gte', min: 1e10 }, 'Market cap $10B+'],
    ['min_volume_3d_prior', { op: 'gt', min: 600000 }, 'Over 600K shares on each of the 3 days before'],
    ['close_cv_pct', { op: 'lte', max: 1.5 }, 'Closes vary 1.5% or less over 10 days'],
    ['gap_pct', { op: 'gte', min: 2 }, 'Gapped up 2%+'],
    ['report_reaction_pct', { op: 'gte', min: 10 }, 'Closed up 10%+ on its last report'], ['report_reaction_pct', { op: 'lte', max: -10 }, 'Closed down 10%+ on its last report'],
    ['last_report_move_pct', { op: 'gte', min: 10 }, 'Moved 10%+ on its last report'],
    ['chg_from_open_pct', { op: 'gt', min: 0 }, 'Up from the open'],
    ['days_to_earnings', { op: 'between', min: 0, max: 7 }, 'Earnings within 7 days'],
    ['security_type', { op: 'not_in', values: ['ETF'] }, 'Not an ETF'],
  ]) expect(says(k, spec)).toBe(words)
  // The other side of each keeps its chip: "down 25% or worse" is not "up", a list of two types is not one.
  for (const [k, spec] of [['dist_52w_high_pct', { op: 'gte', min: 0 }], ['dist_52w_high_pct', { op: 'lte', max: -10 }], ['dist_52w_low_pct', { op: 'lte', max: 5 }], ['eps_yoy_last', { op: 'gte', min: 0 }],
    ['eps_yoy_last', { op: 'lte', max: -25 }], ['eps_accel_reports', { op: 'gte', min: 1 }], ['dollar_vol_30d', { op: 'lte', max: 1e6 }], ['market_cap', { op: 'lte', max: 2e9 }], ['gap_pct', { op: 'lte', max: -2 }],
    ['days_to_earnings', { op: 'between', min: 3, max: 7 }], ['close_cv_pct', { op: 'gte', min: 4 }], ['close_cv_pct', { op: 'between', min: 1, max: 1.5 }], ['chg_from_open_pct', { op: 'gt', min: 2 }], ['chg_from_open_pct', { op: 'lt', max: -2 }], ['security_type', { op: 'not_in', values: ['ETF', 'ADR'] }], ['security_type', { op: 'in', values: ['ETF'] }]]) {
    expect(wholeWords(k, spec), `${k} ${JSON.stringify(spec)}`).toBeNull()
  }
  // a yes/no rule is its name, never "…: Yes"
  const yes = { key: 'above_50sma', label: 'Above SMA50', type: 'bool', presets: [{ label: 'Yes', op: 'eq', value: 1 }] }
  expect(focusChipLabel(yes, { op: 'eq', value: 1 })).toBe('Above 50-day avg')
  expect(focusChipLabel(yes, { op: 'eq', value: 0 })).toBe('Not above 50-day avg')
  // "Not" stands where it is said, and a name keeps its capital.
  for (const [label, no] of [['200-day avg rising', '200-day avg not rising'], ['RS line at a 52-week high before price', 'RS line not at a 52-week high before price'],
    ['RS line above its 21-day avg', 'RS line not above its 21-day avg'], ['Weekly RS high ahead of price', 'Weekly RS high not ahead of price'], ['Hit a 52-week high', 'Did not hit a 52-week high'],
    ['Russell 2000', 'Not Russell 2000'], ['Weinstein Stage 2', 'Not Weinstein Stage 2'], ['In UCT 20', 'Not in UCT 20'], ['On the UCT RS Leaders list', 'Not on the UCT RS Leaders list'],
    ['Tight range', 'Not tight range'], ['ETF', 'Not ETF'], ['Above rising 10 and 20-day exp. avgs', 'Not above rising 10 and 20-day exp. avgs']]) {
    expect(focusChipLabel({ key: 'some_rule', label, type: 'bool' }, { op: 'eq', value: 0 })).toBe(no)
    expect(focusChipLabel({ key: 'some_rule', label, type: 'bool' }, { op: 'eq', value: 1 })).toBe(label)
  }
  expect(checkLabel({ key: 'pct_vs_40wk', label: 'vs 40-week line', type: 'range', presets: [] }, { op: 'gt', min: 0 })).toBe('Above the 40-week line')
  const { items } = whyItsHere({ filters: { weekly_vol_ratio: { op: 'gte', min: 1.5 }, weeks_up: { op: 'gte', min: 1 } }, row: { weekly_vol_ratio: 2.01, weeks_up: 2 },
    metaFilters: [{ key: 'weeks_up', label: 'Up Weeks in a Row', type: 'range', presets: [] }, { key: 'weekly_vol_ratio', label: 'Weekly Volume vs 10 Weeks', type: 'range', unit: 'x', presets: [] }] })
  expect(items[0]).toMatchObject({ label: 'Weekly volume 1.5×+ its 10-week average', value: '2.01×' })
  expect(items[1]).toMatchObject({ label: 'Closed up last week', value: '2 weeks' })
})

test('a moving average is said in words everywhere, never "SMA200" or "E10↑"', async () => {
  const { COLUMN_DEFS } = await import('../../columnDefs')
  const { bareName, plainColumnLabel } = await import('../plainWords')
  const averages = Object.keys(COLUMN_DEFS).filter(k => /[se]ma\d|\dsma|ema_/.test(k))
  expect(averages.length).toBeGreaterThan(20)
  expect(averages.filter(k => !plainColumnLabel(k) || /[SE]MA|\b[SE]\d/.test(bareName(k))).map(k => `${k}: ${bareName(k)}`)).toEqual([])
})
test('the size of a report move and the reaction to it are two things by name', async () => {
  const { plainColumnLabel } = await import('../plainWords')
  expect(['last_report_move_pct', 'report_reaction_pct'].map(plainColumnLabel)).toEqual(['Size of its last report move', 'Reaction to its last report'])
})
test('a filter said plainly keeps the server\'s own name for the search', () => {
  const meta = { filters: [{ key: 'adr_pct', label: 'ADR %' }, { key: 'rs_rank', label: 'RS Rank' }] }
  expect(plainMeta(meta).filters.map(f => [f.label, f.also])).toEqual([['Avg daily range', 'ADR %'], ['RS Rank', undefined]])
})
