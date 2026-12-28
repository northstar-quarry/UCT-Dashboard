// What the account settings window holds while it is open: the saved settings as the text of its fields, what is wrong with them,
// and the settings to save. The limits are the server's (api/services/journal_two/settings.py): what it would refuse is said here
// first, in words, under the field.
import { uid } from '../../../../utils/uid'

export const REGIMES = ['green', 'amber', 'orange', 'red']
export const MAX_CHECKS = 25

const text = (v) => (v == null ? '' : String(v))
const list = (v) => (Array.isArray(v) ? v : [])
const empty = (v) => String(v).trim() === ''
const number = (v) => (empty(v) ? null : Number(v))

export function formFrom(settings) {
  const stop = settings?.defaultStop || {}
  const ruled = settings?.setupRules
  return {
    // A size the member never set is shown as not set, never as theirs.
    accountSize: settings?.accountSizeIsDefault === true ? '' : text(settings?.accountSize),
    sizeTouched: false,
    tradingMode: settings?.tradingMode ?? 'both',
    defaultSizePct: text(settings?.defaultSizePct),
    defaultRMultipleTarget: text(settings?.defaultRMultipleTarget),
    stopMode: stop.mode ?? 'custom',
    stopBuffer: stop.mode === 'bar_low_high' ? text(stop.buffer) : '0',
    stopBufferUnit: stop.mode === 'bar_low_high' ? stop.bufferUnit : '$',
    stopAmount: stop.mode === 'fixed_dollar_risk' ? text(stop.amount) : '250',
    stopPercent: stop.mode === 'fixed_percent_distance' ? text(stop.percent) : '7',
    positionClosing: settings?.positionClosing ?? 'FIFO',
    breakevenUnit: settings?.breakevenRange?.unit ?? '$',
    breakevenValue: text(settings?.breakevenRange?.value ?? 0),
    compassEnabled: settings?.compassEnabled !== false,
    shareJournalData: !!settings?.shareJournalData,

    maxRiskPerTradePct: text(settings?.maxRiskPerTradePct),
    dailyLossLimitPct: text(settings?.dailyLossLimitPct),
    coolingOffMinutesAfterLoss: text(settings?.coolingOffMinutesAfterLoss),
    noTradeWindowsET: list(settings?.noTradeWindowsET),
    aPlusSetups: list(settings?.aPlusSetups),
    aPlusRiskMultiplier: text(settings?.aPlusRiskMultiplier),
    ...Object.fromEntries(REGIMES.map((key) => [key, text(settings?.regimeSizeMultipliers?.[key])])),
    lossStreakThreshold: text(settings?.lossStreakThreshold),
    winStreakThreshold: text(settings?.winStreakThreshold),
    staleHoldDaysThreshold: text(settings?.staleHoldDaysThreshold),

    setups: list(settings?.setups),
    setupRules: ruled && typeof ruled === 'object' && !Array.isArray(ruled) ? { ...ruled } : {},
    mistakeTags: list(settings?.mistakeTags),
    emotionTags: list(settings?.emotionTags),
    // Typed and not added yet, one for each list.
    openSetup: null,
    newSetup: '',
    newCheck: '',
    newMistake: '',
    newEmotion: '',
  }
}

/* ── The lists ── */
const added = (tags, word) => (empty(word) || tags.includes(word.trim()) ? tags : [...tags, word.trim()])
export const addSetup = (form) => ({ ...form, setups: added(form.setups, form.newSetup), newSetup: '' })
export const addMistake = (form) => ({ ...form, mistakeTags: added(form.mistakeTags, form.newMistake), newMistake: '' })
export const addEmotion = (form) => ({ ...form, emotionTags: added(form.emotionTags, form.newEmotion), newEmotion: '' })
export function addCheck(form) {
  const checks = form.setupRules[form.openSetup] || []
  if (!form.openSetup || empty(form.newCheck) || checks.length >= MAX_CHECKS) return form
  return { ...form, setupRules: { ...form.setupRules, [form.openSetup]: [...checks, { id: uid(), label: form.newCheck.trim() }] }, newCheck: '' }
}
export function removeCheck(form, setup, id) {
  const { [setup]: checks = [], ...others } = form.setupRules
  const left = checks.filter((c) => c.id !== id)
  return { ...form, setupRules: left.length ? { ...form.setupRules, [setup]: left } : others }
}
/** A setup goes with its checklist and its A+ mark. */
export function removeSetup(form, setup) {
  const { [setup]: _checks, ...others } = form.setupRules
  return {
    ...form,
    setups: form.setups.filter((s) => s !== setup),
    aPlusSetups: form.aPlusSetups.filter((s) => s !== setup),
    setupRules: others,
    openSetup: form.openSetup === setup ? null : form.openSetup,
  }
}

/* ── What is wrong ── */
const isOff = (v, ok) => empty(v) || (Number.isFinite(Number(v)) && ok(Number(v)))
const percent = (v) => (isOff(v, (n) => n > 0 && n < 100) ? '' : 'Enter a number above 0 and below 100.')
const whole = (v) => (isOff(v, (n) => n > 0 && Number.isInteger(n)) ? '' : 'Enter a whole number, 1 or more.')
const fromZero = (v) => (!empty(v) && Number(v) >= 0 ? '' : 'Enter 0 or more.')
const timed = (row) => !!(row.start && row.end)
const blank = (row) => !row.start && !row.end && empty(row.label || '')

/** What is wrong with each no-trade time, by its place in the list. A row nothing was entered in is left out, not wrong. */
export const timesWrong = (rows) => rows.map((row) => {
  if (blank(row)) return ''
  if (!timed(row)) return 'Enter both times.'
  return row.start < row.end ? '' : 'The end must be later than the start.'
})

const CHECKS = [
  ['basics', 'accountSize', (v) => (isOff(v, (n) => n >= 1) ? '' : 'Enter an amount of $1 or more.')],
  ['basics', 'defaultSizePct', percent],
  ['basics', 'defaultRMultipleTarget', (v) => (isOff(v, (n) => n > 0 && n <= 20) ? '' : 'Enter a number above 0, up to 20.')],
  ['basics', 'stopBuffer', (v, form) => (form.stopMode === 'bar_low_high' ? fromZero(v) : '')],
  ['basics', 'stopAmount', (v, form) => (form.stopMode !== 'fixed_dollar_risk' || Number(v) > 0 ? '' : 'Enter an amount above $0.')],
  ['basics', 'stopPercent', (v, form) => (form.stopMode === 'fixed_percent_distance' ? percent(empty(v) ? '0' : v) : '')],
  ['basics', 'breakevenValue', (v) => (empty(v) ? '' : fromZero(v))],
  ['risk', 'maxRiskPerTradePct', percent],
  ['risk', 'dailyLossLimitPct', percent],
  ['risk', 'coolingOffMinutesAfterLoss', whole],
  ['risk', 'noTradeWindowsET', (rows) => timesWrong(rows).find(Boolean)],
  ['risk', 'aPlusRiskMultiplier', (v) => (isOff(v, (n) => n > 1 && n <= 10) ? '' : 'Enter a number above 1, up to 10.')],
  ...REGIMES.map((key) => ['risk', key, (v) => (isOff(v, (n) => n >= 0 && n <= 5) ? '' : 'Enter 0 to 5.')]),
  ['risk', 'lossStreakThreshold', whole],
  ['risk', 'winStreakThreshold', whole],
  ['risk', 'staleHoldDaysThreshold', whole],
]

/** { field: { group, words } } for every field the server would refuse, in the order of the window. */
export function problemsIn(form) {
  const found = {}
  for (const [group, name, check] of CHECKS) {
    const words = check(form[name], form)
    if (words) found[name] = { group, words }
  }
  return found
}

/* ── What is saved ── */
function stopFrom(form) {
  if (form.stopMode === 'bar_low_high') return { mode: 'bar_low_high', buffer: number(form.stopBuffer) ?? 0, bufferUnit: form.stopBufferUnit }
  if (form.stopMode === 'fixed_dollar_risk') return { mode: 'fixed_dollar_risk', amount: number(form.stopAmount) ?? 0 }
  if (form.stopMode === 'fixed_percent_distance') return { mode: 'fixed_percent_distance', percent: number(form.stopPercent) ?? 0 }
  return { mode: 'custom' }
}

export function payloadFrom(form, settings) {
  const sized = !empty(form.accountSize)
  const breakeven = number(form.breakevenValue) ?? 0
  return {
    // Left empty: the stored value goes back untouched (the server keeps it unset).
    accountSize: sized ? Number(form.accountSize) : Number(settings?.accountSize ?? settings?.defaultAccountSize),
    // Typing exactly the default still counts as the member's own size.
    accountSizeTouched: form.sizeTouched && sized,
    defaultStop: stopFrom(form),
    positionClosing: form.positionClosing,
    breakevenRange: { enabled: breakeven !== 0, unit: form.breakevenUnit, value: breakeven },
    setups: form.setups,
    setupRules: form.setupRules,
    shareJournalData: form.shareJournalData,
    tradingMode: form.tradingMode,
    defaultSizePct: number(form.defaultSizePct),
    defaultRMultipleTarget: number(form.defaultRMultipleTarget),
    maxRiskPerTradePct: number(form.maxRiskPerTradePct),
    dailyLossLimitPct: number(form.dailyLossLimitPct),
    coolingOffMinutesAfterLoss: number(form.coolingOffMinutesAfterLoss),
    noTradeWindowsET: form.noTradeWindowsET.filter((row) => !blank(row)),
    aPlusSetups: form.aPlusSetups,
    aPlusRiskMultiplier: number(form.aPlusRiskMultiplier),
    regimeSizeMultipliers: Object.fromEntries(REGIMES.filter((key) => !empty(form[key])).map((key) => [key, Number(form[key])])),
    mistakeTags: form.mistakeTags,
    emotionTags: form.emotionTags,
    lossStreakThreshold: number(form.lossStreakThreshold),
    winStreakThreshold: number(form.winStreakThreshold),
    staleHoldDaysThreshold: number(form.staleHoldDaysThreshold),
    compassEnabled: form.compassEnabled,
  }
}
