// app/src/components/chart/IndicatorAlertPopover.jsx
//
// ─── THIS POPOVER NO LONGER NAMES AN INDICATOR ──────────────────────────────
//
// It used to hand-write INDICATORS (8 entries), OSCILLATOR_CONDITIONS,
// CONDITIONS (a per-indicator map), THRESHOLD_CONDITIONS and INDICATOR_LABELS.
// All five were a TWIN of `api/services/indicator_alert_evaluator.INDICATOR_FUNCS`
// — the dict that decides what can actually be EVALUATED — and the twin had
// already drifted: nothing validates `indicator` at any of the create path's
// three layers, so a `vwap` alert can be STORED and can never FIRE, and no
// surface reported it.
//
// The module that evaluates is now the module that names, and this asks it:
// `GET /api/indicator-alerts/catalog`.
//
// ⛔ THERE IS NO FALLBACK LIST, AND THAT IS THE WHOLE SAFETY ARGUMENT. A
// hardcoded eight kept "just in case the fetch fails" would restore the twin AND
// hide it, because a fallback is only ever seen when the fetch fails — i.e.
// exactly when nobody is looking. So: while the catalog is loading this offers
// NOTHING and cannot be submitted; if it cannot be fetched it SAYS SO. Both
// directions are asserted in `IndicatorAlertPopover.test.jsx`, plus a source
// probe, because the absence of a literal is not behaviourally observable.
//
// Pattern mirrors ComparisonPicker.jsx (top:40px, right:8px, position absolute inside the chart wrapper).
import { withoutGuardIds } from './engine/ast/guardIdText'
import { useState, useMemo, useRef, useEffect, useCallback } from 'react'
import styles from './IndicatorAlertPopover.module.css'
import {
  useIndicatorAlerts,
  useIndicatorAlertCatalog,
  createIndicatorAlert,
  deleteIndicatorAlert,
  toggleIndicatorAlert,
  fetchCurrentValue,
} from '../../hooks/useIndicatorAlerts'
import { formatET } from '../../utils/timeAgo'
import AlertStateLine from './alertState'
import { instancesForAddress, isMemberMade, chartSettingsForAlert, pricesNotSet, choicesOf } from './engine/alertSets'
import { getDefinition } from './engine/nativeRegistry'
import { calcTimeframeOf } from './engine/instanceTimeframe'
import {
  policiesFor, DEFAULT_POLICY, compileTriggerPolicy, policyOf, policyLabel,
  takesTriggerPolicy, signalAlertGate, outputTypeForAddress,
} from './engine/triggerPolicy'
import { NATIVE_TFS, tfLabel, isNativeTf } from './timeframes'
import { startingAlertTf, chartTfNote, alertSetLine, inputWord, ALERTS_RUN_LINE, settingName } from './alertFormWords'
import UIcon from '../ui/UIcon'
import { menusOfPage } from './menusOf'
import { tabStays, focusBack } from './dialogKeys'
import { stillWatchingWords } from './alertStillWatching'
import { plotsOf } from '../../lib/indicatorAlertLabels'

// Timeframes are NOT an indicator list — they are the bar sizes the evaluator
// reads from `bars_sqlite`. But they are not a list to write down HERE either.
//
// ⛔ THIS USED TO HAND-WRITE FIVE — 5/15/30/60/D — while the chart drew eight,
// so a user on a WEEKLY chart could not set an alert on what they were looking
// at, and neither could one on a 1-minute chart. A hand-typed eighth list would
// have been a fourth place the timeframe vocabulary can drift, so both the codes
// and their labels come from `timeframes.js`, the module the chart's own
// timeframe bar and menu read.
//
// ⚠️ ONLY THE NATIVE CODES. `TF_MENU` also offers CUSTOM codes (2m, 45m, 3D…)
// which exist only as a CLIENT-SIDE RESAMPLE of a native base — `/api/bars`
// never serves them and `bars_sqlite` never stores them, so the evaluator would
// read an empty column forever. `_TF_SECONDS` in `api/routers/indicator_alerts.py`
// is the alert path's own enumeration and carries exactly these eight; the test
// asserts the two are the same SET rather than trusting this comment.
const TFS = NATIVE_TFS.map((value) => ({ value, label: tfLabel(value) }))

// ─── PICKING A PLOT (B5) ────────────────────────────────────────────────────
//
// "Alert me on Ichimoku" names FIVE different series; adx and donchian name
// three, macd three, bb three, stoch two. So an alert stores a PLOT ADDRESS
// (`ichimoku.tenkan`, `adx.plusDI`) and the served entry carries the plots it
// can be addressed by.
//
// ⛔ THE ADDRESS TO SUBMIT IS ALWAYS `plot.value`, NEVER `entry.indicator`. For
// `adx`, `donchian` and `ichimoku` the entry id is a GROUP NAME with no value
// function behind it — submitting it would store an alert the evaluator cannot
// evaluate, which is the precise defect this whole task exists to close.
//
// Normalising here (rather than branching at four call sites) also keeps the
// component working against an entry that carries no `plots` at all: the served
// shape is backward-compatible on purpose, and so is this.
// (`plotsOf` lives in lib/indicatorAlertLabels.js since Alerts v2: the Alerts widget names these alerts too.)

/** A level in plain digits: four decimals, more on a coin worth less than a cent (0.000003612, never 0 and never 3.6e-6).
 *  `digits`: how many digits such a small number keeps. */
function plainNumber(v, digits = 4) {
  const n = Number(v)
  const small = n !== 0 && Math.abs(n) < 0.01 ? digits - 1 - Math.floor(Math.log10(Math.abs(n))) : 0
  const text = n.toFixed(Math.min(20, Math.max(4, small)))
  return text.replace(/\.?0+$/, '').replace(/^-0$/, '0')
}

function fmtTriggeredAt(epochSec) {
  if (!epochSec) return null
  return formatET(epochSec * 1000)
}

// ─── THE LIFECYCLE STATES A USER HAS TO BE TOLD ABOUT ───────────────────────
//
// ⭐ `sweep_silent_alerts` DIAGNOSES an alert that has gone quiet and writes
// `state='needs_attention'` with a `state_detail` sentence naming the cause.
// This surface was the first reader of that pair (`afbf0470`).
//
// 🔴 THE READING NOW LIVES IN `./alertState`, BECAUSE THERE IS A SECOND
// SURFACE. The alert manager on `/settings` shows every symbol's alerts, and it
// is where a member actually DISCOVERS that one of theirs can never fire — a
// second component deciding for itself what counts as a fault, and writing its
// own fallback sentence, is a twin whose drift would be SILENCE. One module
// owns `ATTENTION_STATES` and the line; both surfaces mount it. See that file
// for why only the two fault states qualify (`rearm` and `snooze` both write a
// `state_detail` under a HEALTHY state).

/**
 * @param {object} [initial] `{instanceId, plotKey}` — the legend chip this
 *   popover was opened from (chart-UX-walls Task 4). ONE prop, and it is the
 *   whole difference between "Add alert on MACD" opening a MACD form and opening
 *   whatever the catalog happens to list first. Absent ⇒ byte-identical
 *   behaviour to before it existed.
 * @param {string|null} [chartId] ⭐ PHASE C TASK 12 — the surface's own stable
 *   chart id (a `/charts` widget slot, a Multi-Chart grid cell). It is what
 *   makes the listing request carry `?scope=`, and what a "this chart only"
 *   alert is scoped TO. Absent ⇒ the unscoped listing and no scope control,
 *   which is exactly what every mount site had before a producer existed.
 */
export default function IndicatorAlertPopover({
  sym, onClose, chartInstances = [], initial = null, chartId = null, chartTf = null,
  // Alerts v2 (owner 12-28): set inside the Create alert window, in its look; the window has its own title and close.
  embedded = false,
  // In the Create alert window: what sits beside its button (the window's Close), so the button row matches the others.
  embeddedFoot = null,
  // (2026-12-30) its place on the screen, when its chart is too small to hold it (smallChartPlaces.alertFormBox).
  place = null,
  // the element its bell is in, where focus goes when what opened it is gone (default: the element it is mounted in)
  home = null,
}) {
  const ownSym = sym ? String(sym).toUpperCase() : ''
  // ⭐ THE CHART ID REACHES THE REQUEST. `useIndicatorAlerts` turns it into
  // `GET /api/indicator-alerts?scope=<chartId>` — the parameter the backend has
  // implemented since Task 12 and that no client had ever sent.
  const { alerts } = useIndicatorAlerts(chartId)
  const {
    catalog,
    // 🔴 WHY A SAVED FORMULA IS NOT IN THE DROPDOWN ABOVE. See the section at
    // the bottom of this component for what is and is not done with it.
    refusals: servedRefusals,
    isLoading: catalogLoading,
    error: catalogError,
  } = useIndicatorAlertCatalog()
  // ⚠️ NORMALISED ONCE, HERE. The hook contracts to answer an array on every
  // branch; a surface that read `refusals.length` off whatever it was handed
  // would crash the whole popover on a hook (or a test double) that predates the
  // key, and losing the alert form is a far worse failure than losing an
  // explanation.
  const refusals = Array.isArray(servedRefusals) ? servedRefusals : []

  const [indicator, setIndicator] = useState('')
  const [plot, setPlot] = useState('')
  const [condition, setCondition] = useState('')
  const [threshold, setThreshold] = useState('')
  // ⭐ P1 SIGNAL — WHEN A YES/NO OUTPUT ALERTS (is true / becomes true / becomes
  // false). Used instead of `condition` + `threshold` for a CONDITION/EVENTS
  // output; see `signalType` below.
  const [pickedPolicy, setPolicy] = useState(DEFAULT_POLICY)
  // ⭐ SPEC §8 — WHICH INSTANCE. `{period: 7}` vs `{period: 14}` is what makes
  // "RSI(7) crossed 70" a different alert from "RSI(14)". Until this existed
  // the popover sent NO params at all, so every alert a user could create was
  // on the default instance and the spec's two sentences were unrepresentable.
  // The shape comes from the served plot's `inputs`, never from a list here.
  const [params, setParams] = useState({})
  // ⭐ SPEC §8, THE OTHER HALF — WHICH CHART INSTANCE. Task 10 shipped the
  // column and the deletion guard with no producer; this is it. The list comes
  // from the chart that mounted this popover, the match is derived
  // (`instancesForAddress`), and an address that names no definition yields
  // NOTHING rather than a plausible wrong id.
  const [instanceId, setInstanceId] = useState('')
  // ⭐ PHASE C TASK 12 — WHICH CHART. Unchecked is GLOBAL, and that default is
  // the migration: every alert that exists carries `scope = NULL`, which the
  // server reads as "on every chart", so an unchecked box creates exactly the
  // row this popover has always created. Only offered when the mount site
  // actually supplies a chart id — a "this chart only" box on a surface with no
  // chart identity would scope an alert to nothing.
  const [chartOnly, setChartOnly] = useState(false)
  // ⭐⭐ (2026-12-21) THE FORM STARTS ON THE CHART'S OWN TIMEFRAME (`chartTf`). It started on Daily whatever the chart
  // showed, so a member on a 5-minute chart who pressed "Add Alert" armed a Daily alert without being told. A chart
  // timeframe alerts cannot be checked on (a custom one: 2m, 45m...) starts on Daily as before and SAYS SO.
  const [tf, setTf] = useState(() => startingAlertTf(chartTf, isNativeTf))
  // ⭐ WHAT WAS JUST SET, said in place: the alert, the symbol and the timeframe. A new row lower down was the only sign.
  const [confirmed, setConfirmed] = useState(null)
  const [submitting, setSubmitting] = useState(false)
  // ⭐ WHY THE LAST ATTEMPT WAS REFUSED — the server's own sentence, held so it
  // can be rendered. The create path writes three of them (the price-alias
  // routing message, "not an indicator this chart can evaluate", and
  // `refusal_for`'s "this could never fire" gates) and until this existed every
  // one of them was discarded by `createIndicatorAlert` and the user saw the
  // button flicker.
  const [submitError, setSubmitError] = useState(null)
  const firstFieldRef = useRef(null)
  // (2026-12-21) A DIALOG IN MORE THAN NAME (`dialogKeys.js`): Tab stays inside it, Escape closes it, and when it
  // closes focus goes back to what opened it (the bell, a legend chip, the save receipt), or to the bell when that
  // is gone (a menu row that has closed).
  const rootRef = useRef(null)
  const [opener] = useState(() => (typeof document !== 'undefined' && document.activeElement !== document.body ? document.activeElement : null))

  useEffect(() => {
    // (2026-12-30) while the indicator list is loading the first field is disabled and takes no focus: the form itself takes it,
    // so Escape and Tab are the form's from the start, and hands it to the field below
    const first = firstFieldRef.current
    if (first && !first.disabled) first.focus()
    else if (!embedded) rootRef.current?.focus({ preventScroll: true })
    const host = home?.current || (rootRef.current ? rootRef.current.parentElement : null)
    return () => { setTimeout(() => focusBack(opener, () => (host ? host.querySelector('button') : null)), 0) }
  }, [opener, home, embedded])
  useEffect(() => {
    if (!catalogLoading && rootRef.current && document.activeElement === rootRef.current) firstFieldRef.current?.focus()
  }, [catalogLoading])

  const byIndicator = useMemo(
    () => new Map(catalog.map((e) => [e.indicator, e])),
    [catalog],
  )

  /** Every ADDRESS the catalog can produce → its plot descriptor.
   *
   *  Keyed on the address, not on `entry.indicator`, because that is what a
   *  stored alert holds. Keying on the entry id would report every grouped
   *  alert (`adx.plusDI`, `ichimoku.tenkan`) as un-evaluatable. */
  const byAddress = useMemo(() => {
    const m = new Map()
    for (const e of catalog) for (const p of plotsOf(e)) m.set(p.value, p)
    return m
  }, [catalog])

  /** The instances THIS chart draws for the selected address, derived — see
   *  `alertSets.instancesForAddress`. `[]` for an address that names no
   *  definition (`price_vs_ma`, `close`), which is the honest answer. */
  const addressInstances = useMemo(
    () => instancesForAddress(chartInstances, plot),
    [chartInstances, plot],
  )

  // ⛔ THE SELECTION MUST STAY LEGAL, AND A DEFAULT IS ONLY OFFERED WHEN THERE
  // IS NOTHING TO CHOOSE. One instance means the answer is not ambiguous, so it
  // is adopted; two or more means the user has to say which RSI they mean, and
  // guessing would attach the alert to an instance nobody picked. Zero clears
  // it, so switching to `close` cannot carry the previous plot's instance id.
  useEffect(() => {
    setInstanceId((prev) => {
      if (addressInstances.length === 1) return addressInstances[0].instanceId
      if (prev && addressInstances.some((i) => i.instanceId === prev)) return prev
      return ''
    })
  }, [addressInstances])

  // ⭐⭐ (2026-12-30) A MEMBER'S OWN INDICATOR IS WATCHED AT THE SETTINGS THIS CHART DRAWS IT WITH (`chartSettingsForAlert`):
  // the boxes start at them, and the ones with no box (a date, a symbol, a choice, a placed price) go with the alert
  const chosen = addressInstances.find((i) => i.instanceId === instanceId) || null
  const chosenDef = chosen ? getDefinition(chosen.defId) : null
  const chartSettings = useMemo(() => chartSettingsForAlert(chosenDef, chosen), [chosenDef, chosen])

  // …and on the bars it is calculated on: a weekly average drawn on a daily chart is judged on weekly bars, not on another line
  const calcTf = calcTimeframeOf(chosen)
  useEffect(() => { if (calcTf) setTf(calcTf) }, [calcTf, instanceId])

  const entry = byIndicator.get(indicator) || null
  const plotOptions = useMemo(() => plotsOf(entry), [entry])
  const plotEntry = plotOptions.find((p) => p.value === plot) || null
  const conditionOptions = plotEntry ? plotEntry.conditions || [] : []

  /** Adopt a served PLOT: its first condition and its declared default
   *  threshold. Both come from the CATALOG, not from a per-indicator `if` ladder
   *  in this file — that ladder was a sixth hand-written list. */
  const selectPlot = useCallback((p) => {
    if (!p) return
    setPlot(p.value)
    setCondition(p.conditions?.[0]?.value || '')
    setParams({ ...(p.inputs || {}) })
    setThreshold(
      p.default_threshold === null || p.default_threshold === undefined
        ? ''
        : String(p.default_threshold),
    )
  }, [])

  /** Adopt a served entry, then its FIRST plot. `plots[0]` is the legacy address
   *  for every indicator that had one, so an existing user's dropdown opens on
   *  exactly the alert the bare id has always meant. */
  const selectEntry = useCallback((e) => {
    if (!e) return
    setIndicator(e.indicator)
    selectPlot(plotsOf(e)[0])
  }, [selectPlot])

  /** The served ADDRESS this popover was opened ON, when it was opened from a
   *  legend chip (`initial = {instanceId, plotKey}`), else ''.
   *
   *  ⛔ DERIVED THROUGH `instancesForAddress`, NOT THROUGH A SECOND BRIDGE. The
   *  caller knows a definition (`williamsR`) and this file knows an address
   *  (`williams_r`); `alertSets` measured the naive `address === defId` map as a
   *  LIE for exactly that pair and solved it in ONE direction only. So the search
   *  runs that shipped, tested bridge FORWARDS over every served address and asks
   *  which one owns the instance the chip named — no new mapping, and an address
   *  that names no definition (`close`, `price_vs_ma`) simply never matches.
   *
   *  The chip's PLOT breaks the tie: a MACD signal chip opens on `macd.signal`
   *  rather than on `macd`, because `ichimoku` alone names five different series
   *  and picking the first would be a guess with a tick beside it. */
  const initialAddress = useMemo(() => {
    const wantInstance = initial && initial.instanceId
    if (!wantInstance || !catalog.length) return ''
    const owning = [...byAddress.keys()].filter((addr) =>
      instancesForAddress(chartInstances, addr).some((i) => i.instanceId === wantInstance))
    if (!owning.length) return ''
    const suffix = initial.plotKey ? `.${initial.plotKey}` : null
    return (suffix && owning.find((a) => a.endsWith(suffix))) || owning[0]
  }, [initial, catalog, byAddress, chartInstances])

  // Seed (and re-seed) from whatever the server actually offers. While the
  // catalog is empty — loading, or failed — `indicator` stays '' and the form
  // has nothing to submit, which is the intended state, not a bug to paper over.
  //
  // ⭐ …AND FROM THE CHIP THAT OPENED IT, WHEN THERE WAS ONE (chart-UX-walls
  // Task 4). "Add alert…" on the MACD chip opening an RSI form is the row that
  // looks live and is not; `initialAddress` is resolved through the catalog, so a
  // chip whose definition the evaluator cannot evaluate falls back to
  // `catalog[0]` exactly as before rather than seeding something unsubmittable.
  useEffect(() => {
    if (!catalog.length) return
    if (byIndicator.has(indicator)) return
    if (initialAddress) {
      const entry = catalog.find((e) => plotsOf(e).some((p) => p.value === initialAddress))
      const plot = entry && plotsOf(entry).find((p) => p.value === initialAddress)
      if (entry && plot) {
        setIndicator(entry.indicator)
        selectPlot(plot)
        if (initial && initial.instanceId) setInstanceId(initial.instanceId)
        return
      }
    }
    selectEntry(catalog[0])
  }, [catalog, byIndicator, indicator, selectEntry, selectPlot, initialAddress, initial])

  // ⭐⭐ P1 SIGNAL — IS THE SELECTED OUTPUT A YES/NO? The type comes from the ONE
  // authority (`outputTypeOf`) over the INSTALLED definition when the browser
  // has it, else from the server's own derivation served on the catalog plot
  // (`output_type`) — never from a label, an intent or a guess. A yes/no gets
  // trigger-policy choices INSTEAD of a numeric threshold: the old prefill read
  // the current value (1) into the box, and `cross_above 1` on a 0/1 column can
  // never fire. A numeric SERIES keeps the numeric conditions, untouched.
  const installedOutput = useMemo(() => outputTypeForAddress(getDefinition, plot), [plot])
  // ⭐ (2026-12-12) the browser types a FORMULA's outputs from their trees; a JavaScript or Pine script's marker, arrow
  // or shaded bar is typed by the server from what the chart draws (`alert_user_series.drawn_signal`, served as
  // `output_type: 'events'`), which the browser's `outputTypeOf` cannot see (it reads every script plot as a number)
  const typedFromTree = !!installedOutput && installedOutput.def?.compute?.kind === 'ast'
  const servedType = plotEntry?.output_type ?? null
  const signalType = typedFromTree || (installedOutput && !servedType) ? installedOutput.type : servedType
  const isSignal = takesTriggerPolicy(signalType)
  const policies = policiesFor(plot)
  const policy = policies.some((p) => p.value === pickedPolicy) ? pickedPolicy : policies[0].value
  // ⭐ (2026-12-12) the levels the indicator draws as guides (70 / 30), offered beside the box as one-tap levels
  const guideLevels = Array.isArray(plotEntry?.levels) ? plotEntry.levels : []
  // The shared gate's browser preflight (lanes `alert`, then `signal`) before
  // arming. A refusal is shown with the gate's own sentence and blocks submit;
  // `supported` is never final — the server decides at arm.
  const preflight = useMemo(
    () => (isSignal && typedFromTree
      ? signalAlertGate(installedOutput.def, installedOutput.key, { tf })
      : null),
    [isSignal, installedOutput, tf],
  )
  const preflightRefused = !!preflight && preflight.status === 'refused'
  const conditionEntry = conditionOptions.find((c) => c.value === condition) || null
  const needsThreshold = !isSignal && !!conditionEntry?.needs_threshold
  const catalogReady = !catalogLoading && !catalogError && catalog.length > 0
  const inputKeys = useMemo(
    () => Object.keys(plotEntry?.inputs || {}),
    [plotEntry],
  )
  const fromChart = isMemberMade(chosenDef)
  const specOf = (key) => (fromChart ? (chosenDef.inputs || []).find((s) => s && s.key === key) : null)
  const seedKey = `${plot}|${fromChart ? chosen.instanceId : ''}`
  useEffect(() => {
    if (!fromChart || !plotEntry) return
    setParams(Object.fromEntries(Object.entries(plotEntry.inputs || {}).map(([k, v]) => {
      const spec = specOf(k)
      // a choice is served as its place in the list; the row keeps the words
      return [k, chartSettings[k] ?? (choicesOf(spec) ? spec.default : v)]
    })))
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once for each plot and copy: a box the member changed is theirs
  }, [seedKey, plotEntry])
  const sent = useMemo(() => ({ ...chartSettings, ...params }), [chartSettings, params])
  const unshown = fromChart ? (chosenDef.inputs || [])
    .filter((s) => s && s.key in chartSettings && !inputKeys.includes(s.key) && s.type !== 'color')
    .map((s) => `${s.label || s.key}: ${typeof chartSettings[s.key] === 'boolean' ? (chartSettings[s.key] ? 'on' : 'off') : chartSettings[s.key]}`) : []
  const notSet = fromChart ? pricesNotSet(chosenDef, chosen) : []
  // ⭐ 2026-10-01 — opened from a legend chip / pane menu: did that instance have
  // an alert address at all, and if it did, does this form carry parameters?
  const unsupportedInitial = !!(initial && initial.instanceId) && catalogReady && !initialAddress
  const fromInstance = !!(initial && initial.instanceId) && !!initialAddress
    && plot === initialAddress && inputKeys.length > 0 && !fromChart

  // ⭐ (2026-12-29) WHAT THE SERVER SAID WHEN IT WAS ASKED FOR THIS PLOT'S NUMBER AND REFUSED. The picker offers every
  // indicator that passes the catalog's four gates; building the plot's value can still refuse (a JavaScript program
  // that reads 60-minute bars: "An alert on it would arm and never fire"). Until this existed the form showed an empty
  // level box and a button that could not be pressed, and said nothing; the sentence arrived only after the member
  // typed a level and pressed. It is the create path's own refusal, so the button stays off while it stands.
  // ⛔ Shown only for the ask it answers: another indicator, timeframe, symbol or setting is another question.
  const askKey = `${ownSym}|${tf}|${plot}|${JSON.stringify(sent)}`
  const [askRefusal, setAskRefusal] = useState(null)
  const askRefused = askRefusal && askRefusal.key === askKey ? askRefusal.said : null

  // ⭐ SPEC §8: "threshold prefilled from current value".
  //
  // ⛔ ONLY WHERE THE CATALOG DECLARES NO DEFAULT, AND THAT LINE IS THE WHOLE
  // DESIGN. The declared defaults are CONVENTIONAL LEVELS — RSI 70, ADX 25,
  // Stochastic 80 — and replacing "70" with "RSI is 43.2 right now" would
  // remove the meaning from the box. Every address WITHOUT one is price-scale
  // (vwap, atr, the bands, every Ichimoku line, `close`), where no default is
  // possible without knowing the symbol, and those are exactly the ones that
  // render an empty box today. So the prefill fills the empty boxes and touches
  // nothing else.
  //
  // ⚠️ It also never overwrites what the user has typed: the effect only writes
  // when the field is still empty at the moment the value lands.
  useEffect(() => {
    if (!plot || !ownSym || !needsThreshold) return
    if (plotEntry?.default_threshold !== null
        && plotEntry?.default_threshold !== undefined) return
    let live = true
    fetchCurrentValue({ sym: ownSym, tf, indicator: plot, params: sent }, {
      // ⭐ (2026-12-29) the server refused the ask: the sentence the create path would answer, kept with the ask it is
      // about (`askKey`), so a refusal of one indicator is never shown under another
      onRefused: (said) => { if (live) setAskRefusal({ key: askKey, said }) },
    }).then((v) => {
      if (!live || v === null) return
      setThreshold((current) => (current === ''
        ? plainNumber(v)
        : current))
    })
    return () => { live = false }
  }, [plot, plotEntry, ownSym, tf, needsThreshold, sent, askKey])

  /** A stored alert's display label, from the served catalog. An alert naming
   *  something the evaluator cannot evaluate gets its raw id back AND is flagged
   *  below — that class of row exists (see the module header) and used to render
   *  indistinguishably from a live one. */
  const labelForAlert = useCallback(
    (a) => byAddress.get(a.indicator)?.label || a.indicator,
    [byAddress],
  )
  const conditionLabelForAlert = useCallback(
    (a) =>
      byAddress.get(a.indicator)?.conditions?.find((c) => c.value === a.condition)?.label ||
      a.condition,
    [byAddress],
  )

  // Alerts filtered to this symbol; most-recently created first.
  const symAlerts = useMemo(() => {
    return alerts
      .filter((a) => String(a.sym || '').toUpperCase() === ownSym)
      .sort((a, b) => (b.created_at || 0) - (a.created_at || 0))
  }, [alerts, ownSym])

  async function handleAdd(e) {
    e?.preventDefault?.()
    if (!ownSym || submitting) return
    // ⛔ `plot`, NEVER `indicator`. See `plotsOf` — for a grouped indicator the
    // entry id has no value function behind it.
    if (!plot) return
    const payload = {
      sym: ownSym,
      indicator: plot,
      condition,
      tf,
    }
    // The INSTANCE this alert names. Sent verbatim so the stored row records
    // which one it was armed on, rather than inheriting whatever the compute
    // default happens to be on the day it fires.
    if (inputKeys.length || Object.keys(sent).length) payload.params = sent
    // ⭐ (2026-12-12) the numbers this chart changed inside the formula: the alert is judged on the line the chart draws
    const changed = (addressInstances.find((i) => i.instanceId === instanceId) || {}).numbers
    if (changed && Object.keys(changed).length) payload.params = { ...(payload.params || {}), ...changed }
    // ⚠️ ONLY WHEN THERE IS ONE TO NAME. An absent `instance_id` is what every
    // legacy row has and it is never reported as orphaned, so an unnamed alert
    // behaves exactly as it did before this producer existed. `params_json` is
    // still the truth the evaluator reads — the id says which instance it was
    // armed FROM, so that deleting that instance can be reported.
    if (instanceId) payload.instance_id = instanceId
    // ⚠️ ONLY WHEN THE USER ASKED FOR IT. An omitted `scope` is GLOBAL on the
    // server (`_clean_scope` stores NULL), so the unchecked path is the shape
    // every existing row has and the shape every previous client sent.
    if (chartOnly && chartId) payload.scope = chartId
    if (isSignal) {
      // The policy, and the rule it compiles to; the server recompiles and
      // refuses a mismatch, so this is a statement, not an authority.
      if (preflightRefused) return
      const compiled = compileTriggerPolicy(policy)
      payload.trigger_policy = policy
      payload.condition = compiled.condition
      payload.threshold = compiled.threshold
    } else if (needsThreshold) {
      const num = parseFloat(threshold)
      if (!Number.isFinite(num)) return
      payload.threshold = num
    }
    setSubmitting(true)
    setConfirmed(null)
    // the words of the alert as the form shows them now, kept for the confirmation (the form may change before the answer)
    const what = {
      name: labelForAlert({ indicator: plot }),
      // a script's messages are already named by the output
        condition: isSignal ? (policies.length > 1 ? policyLabel(policy) : '') : conditionLabelForAlert({ indicator: plot, condition }),
      threshold: !isSignal && needsThreshold ? payload.threshold : null,
      sym: ownSym, tf: tfLabel(tf),
    }
    try {
      const res = await createIndicatorAlert(payload)
      if (res.ok) setConfirmed(alertSetLine(what))
      // ⛔ WHAT THE SERVER SAID, NOT A RESTATEMENT OF IT. Paraphrasing a refusal
      // here would be a second source of truth for one decision, and the two rot
      // apart the first time a gate is reworded. `createIndicatorAlert` is
      // contracted never to answer null, so `.ok` is read unconditionally.
      setSubmitError(res.ok ? null : res.error)
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div ref={rootRef} tabIndex={embedded ? undefined : -1} style={place ? { ...place, position: 'fixed', right: 'auto', zIndex: 8500 } : undefined} className={embedded ? `${styles.popover} ${styles.embedded}` : styles.popover} data-menus={embedded ? undefined : menusOfPage()} role={embedded ? 'group' : 'dialog'} aria-label={ownSym ? `Indicator alerts for ${ownSym}` : 'Indicator alerts'}
      data-guide="chart.alertsPopover" data-testid="indicator-alert-dialog"
      onKeyDown={(e) => {
        // Escape is this form's, not the chart's behind it (an open pick list takes its own Escape before the page sees it)
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose?.(); return }
        tabStays(e, rootRef.current)
      }}>
      {!embedded && <div className={styles.header}>
        <span className={styles.title}>
          Indicator alerts
          {ownSym && <span className={styles.sym}>{ownSym}</span>}
        </span>
        <button type="button" className={styles.close} onClick={onClose} aria-label="Close">
          <UIcon name="x" size={12} strokeWidth={2} gold={false} />
        </button>
      </div>}

      <form className={styles.form} onSubmit={handleAdd}>
        {catalogError && (
          <div className={styles.catalogError} role="alert">
            Alert types are unavailable right now — try again in a moment.
          </div>
        )}

        {/* ⭐ 2026-10-01 — TRUTHFUL, NOT SILENT. Opened from a chart-only study's
            chip (SuperTrend, Keltner, Dollar Volume, a Moving Average …) there is
            no alert address to open ON, and the form used to fall straight to the
            first indicator in the catalogue — "Add alert on SuperTrend" opening an
            RSI form with nothing said. The fallback is kept (the member may still
            want an alert); the form now says what it is doing. */}
        {unsupportedInitial && (
          <div className={styles.note} role="note" data-testid="alert-unsupported">
            Alerts aren't available for this indicator yet. Choose an indicator below to set an alert on it.
          </div>
        )}

        <div className={styles.row}>
          <span className={styles.label} id="ia-indicator-label">Indicator</span>
          <select
            ref={firstFieldRef}
            className={styles.select}
            aria-label="Indicator"
            value={indicator}
            disabled={!catalogReady}
            onChange={(e) => selectEntry(byIndicator.get(e.target.value))}
          >
            {catalog.map((i) => (
              <option key={i.indicator} value={i.indicator}>
                {i.label}
              </option>
            ))}
          </select>
        </div>

        {/* Only when there is a choice to make. A single-plot indicator showing
            a one-option "Plot" dropdown is noise, and every pre-B5 indicator
            except macd/bb/stoch has exactly one. */}
        {plotOptions.length > 1 && (
          <div className={styles.row}>
            <span className={styles.label}>Plot</span>
            <select
              className={styles.select}
              aria-label="Plot"
              value={plot}
              disabled={!catalogReady}
              onChange={(e) =>
                selectPlot(plotOptions.find((p) => p.value === e.target.value))
              }
            >
              {plotOptions.map((p) => (
                <option key={p.value} value={p.value}>
                  {p.label}
                </option>
              ))}
            </select>
          </div>
        )}

        {/* The instance's knobs. Rendered from the SERVED plot's `inputs`, so
            this cannot offer a parameter the compute ignores and cannot miss
            one it gained — the two failure modes a hand-written map has. */}
        {/* (2026-12-29) and NAMED as the member's settings panel names it: the served `input_labels` (a member's own
            indicator: "Length", "Fast length"); a setting with no served name says its key, as every builtin does. */}
        {inputKeys.map((key) => {
          const said = settingName(plotEntry, key)
          return (
          <div className={styles.row} key={key}>
            <span className={styles.label}>{said === key ? inputWord(key) : said}</span>
            {/* ⭐ 2026-11-04 — a knob the served plot declares a CLOSED
                vocabulary for (`input_options`, e.g. `ma_cross`'s ma_type:
                ema | sma) is a choice, not a free-text box. Absent everywhere
                else, so every existing knob renders exactly as before. */}
            {Array.isArray(plotEntry.input_options?.[key]) || choicesOf(specOf(key)) ? (
              <select
                className={styles.select}
                aria-label={`${said} input`}
                value={params[key] ?? ''}
                disabled={!catalogReady}
                onChange={(e) => {
                  const raw = e.target.value
                  setParams((prev) => ({ ...prev, [key]: raw }))
                }}
              >
                {(plotEntry.input_options?.[key] || choicesOf(specOf(key))).map((opt) => (
                  <option key={opt} value={opt}>{fromChart ? String(opt) : String(opt).toUpperCase()}</option>
                ))}
              </select>
            ) : (
            <input
              className={styles.input}
              type={typeof plotEntry.inputs[key] === 'number' ? 'number' : 'text'}
              step="any"
              aria-label={`${said} input`}
              value={params[key] ?? ''}
              disabled={!catalogReady}
              onChange={(e) => {
                const raw = e.target.value
                setParams((prev) => ({
                  ...prev,
                  [key]: typeof plotEntry.inputs[key] === 'number'
                    ? (raw === '' ? '' : Number(raw))
                    : raw,
                }))
              }}
            />
            )}
          </div>
          )
        })}

        {/* ⭐ 2026-10-01 — THE PARAMETERS ABOVE ARE THE ALERT'S OWN. They are seeded
            from the served catalogue's defaults, never copied from the chart
            instance the alert was armed from, so e.g. a chart's slow 14/3/3
            Stochastic arms a 14/3 FAST alert unless the member edits it here.
            Saying so is the truthful minimum until alert parity lands. */}
        {fromInstance && (
          <div className={styles.note} role="note" data-testid="alert-params-separate">
            These alert settings are separate from the chart indicator's settings.
          </div>
        )}

        {fromChart && (inputKeys.length > 0 || unshown.length > 0) && (
          <div className={styles.note} role="note" data-testid="alert-params-from-chart">
            {`Starts from this chart's settings${unshown.length ? `, with ${unshown.join(', ')}` : ''}. Changing them on the chart later does not change this alert.`}
          </div>
        )}
        {notSet.length > 0 && (
          <div className={styles.note} role="note" data-testid="alert-price-not-set">
            {`${notSet.join(', ')} ${notSet.length === 1 ? 'is' : 'are'} not set on this chart. This alert will run without ${notSet.length === 1 ? 'it' : 'them'}: set ${notSet.length === 1 ? 'it' : 'them'} first, then add the alert.`}
          </div>
        )}

        {/* ⭐ WHICH INSTANCE. Rendered ONLY when this chart draws more than one
            of the selected indicator — "RSI(7) crossed 70" and "RSI(14) crossed
            70" are different alerts (spec §8) and only the user knows which one
            they are looking at. One instance is adopted silently; none leaves
            the field absent, which is what every alert created before this
            producer existed carries. */}
        {addressInstances.length > 1 && (
          <div className={styles.row}>
            <span className={styles.label}>Instance</span>
            <select
              className={styles.select}
              aria-label="Instance"
              value={instanceId}
              onChange={(e) => setInstanceId(e.target.value)}
            >
              {addressInstances.map((i) => (
                <option key={i.instanceId} value={i.instanceId}>
                  {Object.keys(i.inputs || {}).length
                    ? Object.entries(i.inputs).map(([k, v]) => `${k} ${v}`).join(' · ')
                    : 'defaults'}
                </option>
              ))}
            </select>
          </div>
        )}

        {isSignal ? (
          <div className={styles.row}>
            <span className={styles.label}>Alert when</span>
            <select
              className={styles.select}
              aria-label="Trigger policy"
              value={policy}
              disabled={!catalogReady}
              onChange={(e) => setPolicy(e.target.value)}
            >
              {policies.map((p) => (
                <option key={p.value} value={p.value}>
                  {p.label}
                </option>
              ))}
            </select>
          </div>
        ) : (
          <div className={styles.row}>
            <span className={styles.label}>Condition</span>
            <select
              className={styles.select}
              aria-label="Condition"
              value={condition}
              disabled={!catalogReady}
              onChange={(e) => setCondition(e.target.value)}
            >
              {conditionOptions.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
          </div>
        )}

        {/* The shared gate's refusal, in its own words (guard as data). */}
        {preflightRefused && (
          <div className={styles.catalogError} role="alert"
            data-testid="alert-signal-refused" data-guard={preflight.guard || undefined}>
            {withoutGuardIds(preflight.reason)}
          </div>
        )}

        {/* ⭐ (2026-12-29) the server's refusal of this plot, in its own words (whole, with its `[gate:]`), before a
            level is typed: the create path would answer the same sentence. */}
        {askRefused && (
          <div className={styles.catalogError} role="alert" data-testid="alert-ask-refused">
            {askRefused}
          </div>
        )}

        {needsThreshold && (
          <div className={styles.row}>
            <span className={styles.label}>Threshold</span>
            <input
              className={styles.input}
              type="number"
              step="any"
              aria-label="Threshold"
              value={threshold}
              onChange={(e) => setThreshold(e.target.value)}
              placeholder="e.g. 70"
            />
          </div>
        )}
        {needsThreshold && guideLevels.length > 0 && (
          <div className={styles.row} data-testid="alert-guide-levels">
            <span className={styles.label}>Its levels</span>
            <span className={styles.levelChips}>
              {guideLevels.map((lv) => (
                <button key={lv} type="button" className={styles.levelChip}
                  aria-pressed={String(lv) === threshold} onClick={() => setThreshold(String(lv))}>
                  {lv}
                </button>
              ))}
            </span>
          </div>
        )}

        <div className={styles.row}>
          <span className={styles.label}>Timeframe</span>
          <select
            className={styles.select}
            aria-label="Timeframe"
            value={tf}
            onChange={(e) => setTf(e.target.value)}
          >
            {TFS.map((t) => (
              <option key={t.value} value={t.value}>
                {t.label}
              </option>
            ))}
          </select>
        </div>
        {calcTf ? (
          <p className={styles.runsNote} data-testid="alert-calc-tf-note">
            {tf === calcTf ? `This indicator is calculated on ${tfLabel(calcTf)} bars here, so the alert is too.`
              : `This indicator is calculated on ${tfLabel(calcTf)} bars here: on ${tfLabel(tf)} the alert watches a different line.`}
          </p>
        ) : chartTfNote(chartTf, isNativeTf, tfLabel) && (
          <p className={styles.runsNote} data-testid="alert-chart-tf-note">{chartTfNote(chartTf, isNativeTf, tfLabel)}</p>
        )}

        {/* ⭐ WHICH CHART THIS ALERT BELONGS TO (spec §5 / Task 12). Rendered
            only where a chart id exists, unchecked by default, so a surface
            that supplies none — and a user who leaves it alone — creates the
            GLOBAL alert this popover has always created. */}
        {chartId && (
          <label className={styles.scopeRow}>
            <input
              type="checkbox"
              checked={chartOnly}
              aria-label="Only on this chart"
              onChange={(e) => setChartOnly(e.target.checked)}
            />
            <span>Only on this chart</span>
          </label>
        )}

        {/* ⭐ WHY THE LAST ATTEMPT WAS REFUSED, immediately above the button
            that was pressed. Rendered verbatim — the create path's 400s explain
            themselves ("a live price alert belongs to the watchlist alert
            lane", "VWAP is only defined on an intraday timeframe… arm it on one
            of 1, 15, 30, 5, 60") and a paraphrase would be a second, rotting
            copy of the same refusal. */}
        {submitError && (
          <div className={styles.catalogError} role="alert">
            {submitError}
          </div>
        )}

        <div className={embedded ? styles.embeddedFoot : undefined} style={embedded ? undefined : { display: 'contents' }}>
        {embedded && embeddedFoot}
        <button
          type="submit"
          data-guide="chart.alertAdd"
          className={styles.addBtn}
          disabled={!ownSym || submitting || !catalogReady || !plot || (needsThreshold && !threshold)
            || preflightRefused || !!askRefused}
        >
          {embedded ? (submitting ? 'Setting…' : 'Create alert') : (submitting ? 'Adding…' : 'Add Alert')}
        </button>
        </div>
        {confirmed && (
          <div className={styles.confirmed} role="status" data-testid="alert-set-confirmation">{confirmed}</div>
        )}
        {/* ⭐ ONE PLAIN SENTENCE ABOUT WHEN AN ALERT IS CHECKED (`alertFormWords.ALERTS_RUN_LINE`): what the server does,
            no more (`api/services/indicator_alert_evaluator.py`, `watchlist_alert_service.deliver_alert_payload`). */}
        <p className={styles.runsNote} data-testid="alert-runs-note">{ALERTS_RUN_LINE}</p>
      </form>

      {/* ═══ SAVED, AND NOT OFFERED — WITH THE REASON ═══════════════════════
          🔴 `user_catalog` runs the admission gates over every stored formula
          and `continue`s past what a gate refuses. Correct per its own contract
          — *"the dropdown cannot offer an alert that cannot fire"* — and
          completely silent: a member typed a formula, the STORE accepted it,
          `GET /api/user-definitions` lists it, the indicator library shows it,
          and the Indicator dropdown directly above simply did not have it.

          This is the same section `IndicatorLibraryDialog` renders one surface
          over (`918e3c8a`), on the alert half, and it sits immediately under the
          dropdown it explains.

          ⛔ NOT AN OPTION, AND NOT A ROW IN THE LISTBOX. There is no installed
          definition behind these, so there is no address to submit: an entry
          among the offerings would be a control that arms nothing. Not
          `role="alert"` either — nothing just happened; this is standing state
          about the member's own saved work. */}
      {refusals.length > 0 && (
        <div className={styles.refused} data-testid="alert-catalog-refusals">
          <div className={styles.listHeader}>
            Saved formulas not offered ({refusals.length})
          </div>
          {/* The one sentence this surface writes for itself, and it says WHAT
              happened, never WHY — the why is the gate's, printed untouched
              below it. Same split the library dialog draws. */}
          <p className={styles.refusedLede}>
            These saved formulas cannot be alerted on. The reason below comes
            from the check that refused each one.
          </p>
          <ul className={styles.refusedList}>
            {refusals.map((row) => (
              <li
                key={row.id}
                className={styles.refusedRow}
                data-testid="alert-catalog-refusal"
                data-def-id={row.id}
                // ⚠️ THE DOOR'S NAME AS DATA, NOT AS A SECOND PRINTED
                // ATTRIBUTION. `gate` is already inside the sentence below
                // (`[gate:<name>]`); rendering it again as a chip would print
                // the same fact twice in two spellings, which is how a second
                // vocabulary starts. `null` when the service could not attribute
                // the refusal, and an absent attribute is the honest shape for
                // that — never a guessed door.
                data-gate={row.gate || undefined}
              >
                <span className={styles.refusedName}>{row.label || row.id}</span>
                {/* ⛔⛔ THE GATE'S OWN SENTENCE, WHOLE AND UNEDITED — INCLUDING
                    ITS `[gate:<name>]` SUFFIX, WHICH IS SIGNAL AND NOT NOISE.
                    A member reads this to learn why their formula is not offered,
                    and the suffix is the only thing that names WHICH check
                    refused it: `REFUSAL_FRAGMENTS`' pairwise disjointness is a
                    SAFETY property asserted server-side (two gates once shared a
                    phrase and a `raises(match=…)` still passed with the safety
                    DELETED), and the attribution is what makes a support report
                    actionable rather than a paraphrase of a paraphrase. The
                    backend's own mutation B6 killed "the `[gate:]` attribution is
                    stripped"; stripping it HERE would rebuild exactly that defect
                    one layer up, where no backend test can see it.

                    ⛔ AND EVERY MESSAGE, NOT THE FIRST. `messages` is a LIST
                    because a formula can fail more than one door; the gates
                    short-circuit today, and a surface that renders `[0]` would
                    hide the second reason silently the day they stop. */}
                {(row.messages || []).map((message, i) => (
                  <span
                    key={i}
                    className={styles.refusedWhy}
                    data-testid="alert-catalog-refusal-reason"
                  >{message}</span>
                ))}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className={styles.listHeader}>
        Active alerts {ownSym ? `for ${ownSym}` : ''} ({symAlerts.length})
      </div>

      <div className={styles.list}>
        {symAlerts.length === 0 ? (
          <div className={styles.empty}>
            {ownSym ? 'No alerts on this symbol yet.' : 'Select a symbol to manage alerts.'}
          </div>
        ) : (
          symAlerts.map((a) => {
            const trigAt = fmtTriggeredAt(a.triggered_at)
            // ⭐ SPEC §8: the ROW NAMES THE INSTANCE. `instance_label` is
            // computed server-side from this row's own `params_json` by the
            // module that evaluates it, so the name a user reads and the number
            // that fired come from the same field. The catalog label remains
            // the fallback for a row served before this shipped.
            const indLbl = a.instance_label || labelForAlert(a)
            // ⭐ P1 — a yes/no output's alert reads as its policy ("Becomes
            // true"), never as "Crosses above @ 0.5": the decoder is not a level.
            const rowPolicy = takesTriggerPolicy(byAddress.get(a.indicator)?.output_type)
              ? policyOf(a.condition, a.threshold) : null
            const condLbl = rowPolicy ? (policiesFor(a.indicator).find((p) => p.value === rowPolicy)?.label ?? policyLabel(rowPolicy)) : conditionLabelForAlert(a)
            const thrTxt = !rowPolicy && a.threshold !== null && a.threshold !== undefined
              ? ` @ ${Math.abs(a.threshold) < 1e-6 ? plainNumber(a.threshold, 8) : a.threshold}` : ''
            // ⭐ THE ROW NOTHING USED TO REPORT. A stored alert naming something
            // the evaluator has no value function for is accepted by the API and
            // silently never fires. Only assertable once the catalog has
            // ACTUALLY arrived — while it is loading every row would look dead.
            const cannotFire = catalogReady && !byAddress.has(a.indicator)
            return (
              <div
                key={a.id}
                className={`${styles.alertRow} ${!a.active ? styles.inactive : ''} ${
                  trigAt ? styles.triggered : ''
                }`}
              >
                <div className={styles.alertMain}>
                  <div className={styles.alertText}>
                    {indLbl} {condLbl}
                    {thrTxt} · {a.tf}
                  </div>
                  <div className={styles.alertSub}>
                    {cannotFire && (
                      <span className={styles.cannotFire} data-guide="alert.cannotFire">
                        Cannot fire — this alert type is no longer evaluated
                      </span>
                    )}
                    {/* ⭐ SPEC §6/§8, THE DELETION GUARD FROM THE OTHER SIDE.
                        The indicator this alert was armed from is gone from the
                        chart. The alert is NOT dead — it keeps evaluating from
                        the inputs it recorded — and saying so is the whole
                        point: an orphaned binding used to be invisible. */}
                    {/* ⭐ (2026-12-22) ...and it is not styled as the red line above, nor is it the guide's
                        "why an alert can't fire" target: this alert fires (`alertStillWatching.js`). */}
                    {a.instance_missing && (
                      <span className={styles.stillWatching} data-testid="alert-still-watching">
                        {stillWatchingWords(indLbl)}
                      </span>
                    )}
                    {/* ⭐ THE SERVER'S OWN DIAGNOSIS, VERBATIM — through the ONE
                        module that decides what a fault state is. Rendering
                        `null` for a healthy row is the component's own contract,
                        so it is mounted unconditionally and the state test lives
                        in exactly one place for both surfaces. */}
                    <AlertStateLine alert={a} className={styles.needsAttention} />
                    {trigAt && (
                      <>
                        <span className={styles.trigCheck}><UIcon name="check" size={13} gold={false} /></span>
                        <span>Triggered {trigAt}</span>
                      </>
                    )}
                    {!trigAt && a.last_value !== null && a.last_value !== undefined && (
                      <span>last: {Number(a.last_value).toFixed(2)}</span>
                    )}
                    {a.trigger_count > 0 && <span>· {a.trigger_count}×</span>}
                  </div>
                </div>
                <button
                  type="button"
                  className={`${styles.toggle} ${a.active ? styles.on : ''}`}
                  data-guide="alert.toggle"
                  onClick={() => toggleIndicatorAlert(a.id)}
                  title={a.active ? 'Disable' : 'Enable'}
                >
                  {a.active ? 'ON' : 'OFF'}
                </button>
                <button
                  type="button"
                  className={styles.remove}
                  onClick={() => deleteIndicatorAlert(a.id)}
                  title="Delete alert"
                  aria-label="Delete alert"
                >
                  <UIcon name="x" size={11} strokeWidth={2} gold={false} />
                </button>
              </div>
            )
          })
        )}
      </div>
    </div>
  )
}
