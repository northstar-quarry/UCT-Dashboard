/**
 * Account settings: one account's size, what a log form fills in, its risk rules, and its setups and tags.
 *
 * Three groups behind a list at the left; the window keeps its size from one to the next. Save settings keeps everything but the
 * checklist of Log trade, a preference that is kept as soon as it is chosen. What the server would refuse is said under its own
 * field, and Save opens the group it is in (accounts/settingsForm.js).
 *
 * ⛔ With no single account chosen there is nothing to show: what is read then belongs to no account of the member's. The window
 * says why, and lets them choose one.
 */
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import ChoiceMenu from '../../../components/chart/ChoiceMenu'
import UIcon from '../../../components/ui/UIcon'
import usePreferences from '../../../hooks/usePreferences'
import { useIsPhone } from '../../../hooks/useBreakpoint'
import useJ2Accounts from '../hooks/useJ2Accounts'
import useJ2SelectedAccount from '../hooks/useJ2SelectedAccount'
import { colorHex } from '../lib/accountColors'
import { regimeWord } from '../lib/blocks/regimeWords'
import { journalStylesEnabled } from '../lib/journalStylesFlag'
import tagWords from '../lib/tagWords'
import NoTradeWindowsEditor from './NoTradeWindowsEditor'
import TagChipPicker from './TagChipPicker'
import {
  MAX_CHECKS, REGIMES, addCheck, addEmotion, addMistake, addSetup, formFrom, payloadFrom, problemsIn, removeCheck, removeSetup, timesWrong,
} from './accounts/settingsForm'
import { CancelButton, ChoiceField, FormField, FormRow, FormWindow, MainButton, NumberBox, NumberField, PlainButton } from './formParts'
import f from './formParts.module.css'
import s from './PortfolioSettingsModal.module.css'

// The usual lists to start from; psychology/RapidTagFlow.jsx offers the same: change both.
const STANDARD_MISTAKES = [
  'overtrading', 'FOMO', 'chasing', 'early_exit', 'late_entry',
  'no_stop', 'oversized', 'countertrend', 'revenge', 'ignored_thesis',
  'added_to_loser', 'cut_winner', 'broke_loss_rule', 'broke_size_rule',
  'broke_checklist', 'boredom', 'hesitation',
]
const STANDARD_EMOTIONS = [
  'confident', 'anxious', 'greedy', 'fearful', 'calm', 'frustrated',
  'euphoric', 'bored', 'disciplined', 'impulsive', 'patient', 'rushed',
  'focused', 'distracted', 'revenge-driven',
]

const TRADES = [{ value: 'both', label: 'Shares and options' }, { value: 'shares', label: 'Shares only' }, { value: 'options', label: 'Options only' }]
const STOPS = [
  { value: 'custom', label: 'None' },
  { value: 'bar_low_high', label: 'Low or high of the bar' },
  { value: 'fixed_dollar_risk', label: 'A fixed dollar risk' },
  { value: 'fixed_percent_distance', label: 'A fixed distance in %' },
]
const STOP_HINTS = {
  custom: 'You enter the stop yourself.',
  bar_low_high: 'Under the low, or over the high for a short.',
  fixed_dollar_risk: 'Where the whole position would lose this much.',
  fixed_percent_distance: 'This far from the entry price.',
}
const CLOSINGS = [{ value: 'FIFO', label: 'Oldest shares first (FIFO)' }, { value: 'LIFO', label: 'Newest shares first (LIFO)' }]
const UNITS = [{ value: '$', label: '$' }, { value: '%', label: '%' }]
const CHECKLIST = [{ value: 'off', label: 'Off' }, { value: 'on', label: 'Show it' }, { value: 'on-warn', label: 'Show it, and warn until every item is ticked' }]
const REGIME_TONES = { green: 'var(--set-good)', amber: 'var(--set-warn)', orange: 'var(--set-orange)', red: 'var(--set-bad)' }

const GROUPS = [['basics', 'Basics'], ['risk', 'Risk rules'], ['setups', 'Setups and tags']]

// Why no single account is chosen (hooks/useJ2Settings.js noAccountReason), said as it is.
const NO_ACCOUNT_LINES = {
  all: 'All accounts is selected. Settings belong to one account: choose which.',
  pending: 'Your accounts are still loading. Settings can be saved once one account is selected.',
  'accounts-error': "Your accounts couldn't load, so these settings can't be saved right now.",
  'no-accounts': "You don't have a Journal account yet, so these settings can't be saved.",
}
const NO_ACCOUNT_FALLBACK = 'Select a single account at the top of the page to edit its settings.'

/** For words that may come up under the edge of the pane. */
const intoView = (el) => el?.scrollIntoView?.({ block: 'nearest' })

/** What stands under a field: a few quiet words, or what is wrong with what was entered. */
function under(id, hint, wrong) {
  if (wrong) return <span id={id} className={s.wrong}>{wrong}</span>
  return hint ? <span id={id}>{hint}</span> : null
}

/** A number of the form, by its name in it. */
function NumberSetting({ of, name, label, hint = null, privately = false, ...box }) {
  const id = useId()
  const wrong = of.wrong(name)
  return (
    <NumberField
      label={label} hint={under(id, privately && hint ? <span data-private>{hint}</span> : hint, wrong)} wrong={!!wrong} aria-describedby={wrong || hint ? id : undefined}
      value={of.form[name]} onChange={(v) => of.set({ [name]: v })} onBlur={() => of.leave(name)} {...box}
    />
  )
}

/** A number and what it is counted in, dollars or percent. */
function NumberWithUnit({ of, name, unit, label, hint = null }) {
  const id = useId()
  const wrong = of.wrong(name)
  return (
    <FormField label={label} group hint={under(id, hint, wrong)}>
      <div className={s.withUnit}>
        <NumberBox aria-label={label} aria-describedby={wrong || hint ? id : undefined} wrong={!!wrong} value={of.form[name]} onChange={(v) => of.set({ [name]: v })} onBlur={() => of.leave(name)} />
        <ChoiceMenu ariaLabel={`${label}, counted in`} value={of.form[unit]} options={UNITS} onChange={(v) => of.set({ [unit]: v })} btnClassName={f.choice} />
      </div>
    </FormField>
  )
}

function Part({ title, hint = null, children }) {
  return (
    <section className={s.part}>
      {title && <h3>{title}</h3>}
      {hint && <p className={s.partHint}>{hint}</p>}
      {children}
    </section>
  )
}

/** A box to write one more of a list in. Enter adds it. */
function AddRow({ of, name, add, label, placeholder, disabled = false, children = null }) {
  const word = of.form[name]
  return (
    <div className={s.addRow}>
      <input
        type="text" className={f.input} aria-label={label} placeholder={placeholder} value={word} disabled={disabled} autoComplete="off"
        onChange={(e) => of.set({ [name]: e.target.value })}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); of.set(add) } }}
      />
      <button type="button" className={s.soft} aria-label={label.replace(/^New/, 'Add')} disabled={disabled || !word.trim()} onClick={() => of.set(add)}>Add</button>
      {children}
    </div>
  )
}

/** The member's own words, each with a cross. The keyboard stays with the list when one goes. */
function Tags({ label, tags, onRemove }) {
  const box = useRef(null)
  if (!tags.length) return null
  return (
    <ul ref={box} className={s.tags} aria-label={label} tabIndex={-1}>
      {tags.map((t) => (
        <li key={t} className={s.tag}>
          {tagWords(t)}
          <button type="button" aria-label={`Remove ${tagWords(t)}`} onClick={() => { box.current?.focus({ preventScroll: true }); onRemove(t) }}><UIcon name="x" size={11} gold={false} /></button>
        </li>
      ))}
    </ul>
  )
}

/* ── The three groups ── */
function Basics({ of, settings }) {
  const { form, set } = of
  const usd = (n) => `$${/* privacy: drawn in data-private (privately) */ Number(n).toLocaleString('en-US')}`
  const kept = settings?.accountSizeIsDefault === true ? settings?.defaultAccountSize ?? settings?.accountSize : settings?.accountSize
  const size = kept != null && /* privacy: drawn in data-private (privately) */ usd(kept)
  const sizeHint = form.accountSize.trim() ? null : settings?.accountSizeIsDefault === true ? `Not set: ${size} is used until you fill it in.` : size && `Left empty, it stays ${size}.`
  const breakeven = Number(form.breakevenValue)
  const wasNear = settings?.breakevenRange
  const nearChanged = breakeven !== Number(wasNear?.value ?? 0) || (breakeven > 0 && form.breakevenUnit !== (wasNear?.unit ?? '$'))
  const near = form.breakevenUnit === '$' ? `$${/* privacy: a setting, not a result */ form.breakevenValue}` : `${form.breakevenValue}%`
  return (
    <>
      <Part>
        <FormRow long>
          <NumberSetting of={{ ...of, set: (patch) => set({ ...patch, sizeTouched: true }) }} name="accountSize" label="Account size" money privately
            placeholder={settings?.accountSizeIsDefault === true ? 'Not set' : undefined} hint={sizeHint || 'Position sizes and risk are worked out from it.'} />
          <ChoiceField label="This account trades" value={form.tradingMode} options={TRADES} onChange={(v) => set({ tradingMode: v })} hint="What you leave out is hidden from your lists, never deleted. It still counts in your results." />
        </FormRow>
      </Part>
      <Part title="When you log a position">
        <FormRow long>
          <NumberSetting of={of} name="defaultSizePct" label="Position size (% of account)" placeholder="e.g. 5" hint="Fills in the number of shares." />
          <NumberSetting of={of} name="defaultRMultipleTarget" label="Target (R)" placeholder="e.g. 2" hint="Shown as a price under the stop." />
        </FormRow>
        <FormRow long>
          <ChoiceField label="Stop" value={form.stopMode} options={STOPS} onChange={(v) => set({ stopMode: v })} hint={STOP_HINTS[form.stopMode]} />
          {form.stopMode === 'bar_low_high' && <NumberWithUnit of={of} name="stopBuffer" unit="stopBufferUnit" label="Room beyond the bar" />}
          {form.stopMode === 'fixed_dollar_risk' && <NumberSetting of={of} name="stopAmount" label="Risk" money />}
          {form.stopMode === 'fixed_percent_distance' && <NumberSetting of={of} name="stopPercent" label="Distance (%)" />}
        </FormRow>
      </Part>
      <Part title="When you close one">
        <FormRow long>
          <ChoiceField label="A sale closes" value={form.positionClosing} options={CLOSINGS} onChange={(v) => set({ positionClosing: v })} hint="If you bought one symbol more than once." />
          <NumberWithUnit of={of} name="breakevenValue" unit="breakevenUnit" label="Counts as breakeven"
            hint={(breakeven > 0 ? `Within ${near} either way: neither a win nor a loss.` : 'Off: every trade is a win or a loss.') + (nearChanged ? ' Trades already closed keep their result.' : '')} />
        </FormRow>
      </Part>
      <Part title="Coach and community">
        <label className={f.tick}>
          <input type="checkbox" checked={form.compassEnabled} onChange={(e) => set({ compassEnabled: e.target.checked })} />
          <span className={f.tickWords}>Compass, the trading coach<small>Writes a review of this account each week. What it wrote stays when you turn it off.</small></span>
        </label>
        <label className={f.tick}>
          <input type="checkbox" checked={form.shareJournalData} onChange={(e) => set({ shareJournalData: e.target.checked })} />
          <span className={f.tickWords}>Share this account’s trades with the community<small>Others see its closed trades, its open positions and your notes on them, under your name. Never your account size, numbers of shares or dollars.</small></span>
        </label>
      </Part>
    </>
  )
}

function RiskRules({ of }) {
  const { form, set } = of
  const cap = Number(form.maxRiskPerTradePct)
  const times = Number(form.aPlusRiskMultiplier)
  const aPlusHint = !(cap > 0) ? 'Works together with a max risk per trade.'
    : times > 1 ? `Up to ${Number((cap * times).toFixed(2))}% of your account.` : 'Empty: the same max risk as any other.'
  return (
    <>
      <Part>
        <p className={s.partHint}>A rule is off while its field is empty.</p>
        <FormRow long>
          <NumberSetting of={of} name="maxRiskPerTradePct" label="Max risk per trade (% of account)" placeholder="e.g. 1" hint="Over it, a trade needs your Override." />
          <NumberSetting of={of} name="dailyLossLimitPct" label="Daily loss limit (% of account)" placeholder="e.g. 2" hint="Past it, new trades are locked for the day." />
        </FormRow>
        <FormRow long>
          <NumberSetting of={of} name="coolingOffMinutesAfterLoss" label="Pause after a loss (minutes)" placeholder="e.g. 15" hint="New trades are locked for this long." />
        </FormRow>
      </Part>
      <Part title="No-trade times" hint="New trades are locked in these hours. Eastern time.">
        <NoTradeWindowsEditor value={form.noTradeWindowsET} onChange={(rows) => set({ noTradeWindowsET: rows })} problems={of.times} />
      </Part>
      <Part title="A+ setups" hint="Setups that may risk more than your max risk per trade.">
        {form.setups.length || form.aPlusSetups.length
          ? <TagChipPicker label="A+ setups" available={form.setups} selected={form.aPlusSetups} onChange={(tags) => set({ aPlusSetups: tags })} />
          : <p className={f.facts}>You have no setups yet. Add them under Setups and tags.</p>}
        <FormRow long>
          <NumberSetting of={of} name="aPlusRiskMultiplier" label="Times your max risk" placeholder="e.g. 1.5" hint={aPlusHint} />
        </FormRow>
      </Part>
      <Part title="Position size in each market regime" hint="Your position size is multiplied by this. 0 fills in no size, empty changes nothing.">
        <div className={s.four}>
          {REGIMES.map((key) => (
            <NumberSetting key={key} of={of} name={key} placeholder={key === 'green' ? '1' : key === 'amber' ? '0.75' : key === 'orange' ? '0.5' : '0'}
              label={<span className={s.regime}><i style={{ background: REGIME_TONES[key] }} aria-hidden="true" />{regimeWord(key) || 'Unknown'}</span>} />
          ))}
        </div>
      </Part>
      <Part title="Reminders" hint="Shown over your open positions after this many. Empty means 3, 5 and 30.">
        <div className={s.three}>
          <NumberSetting of={of} name="lossStreakThreshold" label="Losses in a row today" placeholder="3" />
          <NumberSetting of={of} name="winStreakThreshold" label="Wins in a row" placeholder="5" />
          <NumberSetting of={of} name="staleHoldDaysThreshold" label="Days a position is held" placeholder="30" />
        </div>
      </Part>
    </>
  )
}

function SetupsAndTags({ of, checklist }) {
  const { form, set } = of
  const usual = (tags, name) => {
    const missing = tags.filter((t) => !form[name].includes(t))
    if (!missing.length) return null
    const noun = name === 'mistakeTags' ? 'mistakes' : 'emotions'
    return <button type="button" className={s.quiet} aria-label={`Add the usual ${tags.length} ${noun}`} onClick={() => set((was) => ({ ...was, [name]: [...was[name], ...missing] }))}>Add the usual {tags.length}</button>
  }
  return (
    <>
      <Part title="Trade setups" hint="Open one to write the checklist for its trades.">
        {form.setups.length > 0 && (
          <ul className={s.rows} aria-label="Trade setups">
            {form.setups.map((name) => {
              const open = form.openSetup === name
              const checks = form.setupRules[name] || []
              const full = checks.length >= MAX_CHECKS
              return (
                <li key={name}>
                  <div className={s.row}>
                    <button type="button" className={s.setup} aria-expanded={open} onClick={() => set({ openSetup: open ? null : name, newCheck: '' })}>
                      <UIcon name={open ? 'chevronDown' : 'chevronRight'} size={13} gold={false} />
                      <span>{name}</span>
                      <small>{checks.length ? `Checklist of ${checks.length}` : 'No checklist'}</small>
                    </button>
                    <button type="button" className={f.tool} aria-label={`Remove ${name}`} title="Remove" onClick={() => set((was) => removeSetup(was, name))}><UIcon name="x" size={14} gold={false} /></button>
                  </div>
                  {open && (
                    <div className={s.checks}>
                      {checks.length > 0 && (
                        <ul>
                          {checks.map((c) => (
                            <li key={c.id} className={s.row}>
                              <span>{c.label}</span>
                              <button type="button" className={f.tool} aria-label={`Remove “${c.label}”`} title="Remove" onClick={() => set((was) => removeCheck(was, name, c.id))}><UIcon name="x" size={14} gold={false} /></button>
                            </li>
                          ))}
                        </ul>
                      )}
                      {full
                        ? <p className={f.facts}>A checklist holds {MAX_CHECKS} items.</p>
                        : <AddRow of={of} name="newCheck" add={addCheck} label={`New item for the ${name} checklist`} placeholder="e.g. Above the prior day’s high" />}
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        )}
        <AddRow of={of} name="newSetup" add={addSetup} label="New setup" placeholder={form.setups.length ? 'New setup' : 'e.g. Breakout'} />
        {checklist && (
          <div className={s.checklist}>
            <ChoiceField label="Checklist in Log trade" value={checklist.value} options={CHECKLIST} onChange={checklist.choose}
              hint={checklist.failed ? null : 'Saved as soon as you choose it. It never stops you from logging.'} />
            {checklist.failed && <p ref={intoView} className={s.wrong} role="alert">Couldn&apos;t save this choice. Try again.</p>}
          </div>
        )}
      </Part>
      <Part title="Mistakes" hint="To tag a closed trade with what went wrong.">
        <Tags label="Mistakes" tags={form.mistakeTags} onRemove={(t) => set((was) => ({ ...was, mistakeTags: was.mistakeTags.filter((x) => x !== t) }))} />
        <AddRow of={of} name="newMistake" add={addMistake} label="New mistake" placeholder="New mistake">{usual(STANDARD_MISTAKES, 'mistakeTags')}</AddRow>
      </Part>
      <Part title="Emotions" hint="To tag a closed trade with how you felt.">
        <Tags label="Emotions" tags={form.emotionTags} onRemove={(t) => set((was) => ({ ...was, emotionTags: was.emotionTags.filter((x) => x !== t) }))} />
        <AddRow of={of} name="newEmotion" add={addEmotion} label="New emotion" placeholder="New emotion">{usual(STANDARD_EMOTIONS, 'emotionTags')}</AddRow>
      </Part>
    </>
  )
}

/* ── The windows ── */
function NoAccount({ reason, onClose }) {
  const { accounts, setAccount } = useJ2SelectedAccount()
  const { refresh } = useJ2Accounts()
  return (
    <FormWindow title="Account settings" onClose={onClose} foot={<><CancelButton onClick={onClose}>Close</CancelButton><MainButton disabled>Save settings</MainButton></>}>
      <p role="status" className={f.facts}>{reason && Object.hasOwn(NO_ACCOUNT_LINES, reason) ? NO_ACCOUNT_LINES[reason] : NO_ACCOUNT_FALLBACK}</p>
      {reason === 'all' && accounts.length > 0 && (
        <ul className={s.rows}>
          {accounts.map((a) => (
            <li key={a.id}>
              <button type="button" className={s.account} onClick={() => setAccount(a.id)}>
                <i style={{ background: colorHex(a.color) }} aria-hidden="true" /><span>{a.name}</span><UIcon name="chevronRight" size={13} gold={false} />
              </button>
            </li>
          ))}
        </ul>
      )}
      {reason === 'accounts-error' && <div><PlainButton onClick={() => refresh()}>Try again</PlainButton></div>}
    </FormWindow>
  )
}

function Settings({ settings, onSave, onClose, accountName }) {
  const [form, setForm] = useState(() => formFrom(settings))
  const [changed, setChanged] = useState(false)
  const [group, setGroup] = useState('basics')
  const [left, setLeft] = useState({})      // the fields the member has been in: what is wrong with one is said after it, not while it is typed
  const [tried, setTried] = useState(false) // Save was pressed: everything that is wrong is said
  const [seek, setSeek] = useState(0)
  const [saving, setSaving] = useState(false)
  const [problem, setProblem] = useState('')
  const pane = useRef(null)
  const paneId = useId()
  const phone = useIsPhone()

  const stylesOn = journalStylesEnabled()
  const { prefs, setPref } = usePreferences(stylesOn)
  const [choiceFailed, setChoiceFailed] = useState(false)
  const choose = useCallback(async (value) => {
    setChoiceFailed(false)
    if (await setPref('notebook_log_trade_checklist', value) === false) setChoiceFailed(true)
  }, [setPref])
  const kept = prefs?.notebook_log_trade_checklist
  const checklist = stylesOn ? { value: ['on', 'on-warn'].includes(kept) ? kept : 'off', choose, failed: choiceFailed } : null

  const found = problemsIn(form)
  const of = {
    form,
    set: (patch) => { setForm((was) => (typeof patch === 'function' ? patch(was) : { ...was, ...patch })); setChanged(true); setProblem('') },
    leave: (name) => setLeft((was) => (was[name] ? was : { ...was, [name]: true })),
    wrong: (name) => ((tried || left[name]) && found[name]?.words) || '',
    times: timesWrong(form.noTradeWindowsET).map((words, i) => {
      const row = form.noTradeWindowsET[i]
      return tried || (row.start && row.end) ? words : ''
    }),
  }

  // Save was pressed with something wrong: its group is open by now, and the keyboard goes to it.
  useEffect(() => { if (seek) pane.current?.querySelector('[aria-invalid="true"]')?.focus() }, [seek])

  const save = async () => {
    // What was typed for a list and not added yet belongs to it.
    const full = [addCheck, addSetup, addMistake, addEmotion].reduce((was, add) => add(was), form)
    setForm(full)
    setProblem('')
    const first = Object.values(problemsIn(full))[0]
    if (first) { setTried(true); setGroup(first.group); setSeek((n) => n + 1); return }
    setSaving(true)
    try {
      await onSave(payloadFrom(full, settings))
      onClose?.()
    } catch (e) {
      console.error('[J2 Settings] save failed:', e)
      setProblem("Couldn't save your settings. Nothing was changed. Try again.")
    } finally {
      setSaving(false)
    }
  }

  const onKey = (e) => {
    const at = GROUPS.findIndex(([id]) => id === group)
    const to = { ArrowDown: at + 1, ArrowRight: at + 1, ArrowUp: at - 1, ArrowLeft: at - 1, Home: 0, End: GROUPS.length - 1 }[e.key]
    if (to === undefined) return
    e.preventDefault()
    const next = (to + GROUPS.length) % GROUPS.length
    setGroup(GROUPS[next][0])
    e.currentTarget.children[next]?.focus()
  }
  const Group = { basics: Basics, risk: RiskRules, setups: SetupsAndTags }[group]

  return (
    <FormWindow
      title="Account settings" note={accountName} onClose={onClose} width={720} bodyClassName={s.sheet} dismissOnBackdrop={!changed} problem={problem}
      foot={<><CancelButton onClick={onClose} disabled={saving} /><MainButton onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Save settings'}</MainButton></>}
    >
      <div className={s.frame}>
        <div className={s.groups} role="tablist" aria-label="Account settings" aria-orientation={phone ? 'horizontal' : 'vertical'} onKeyDown={onKey}>
          {GROUPS.map(([id, name]) => (
            <button key={id} type="button" role="tab" id={`${paneId}-${id}`} aria-selected={id === group} aria-controls={paneId} tabIndex={id === group ? 0 : -1} onClick={() => setGroup(id)}>{name}</button>
          ))}
        </div>
        <div key={group} ref={pane} id={paneId} className={s.pane} role="tabpanel" aria-labelledby={`${paneId}-${group}`}>
          <Group of={of} settings={settings} checklist={checklist} />
        </div>
      </div>
    </FormWindow>
  )
}

/** `noSpecificAccount` and `noAccountReason` are useJ2Settings' own: no single account is chosen, and why. */
export default function PortfolioSettingsModal({ settings, onSave, onClose, accountName, noSpecificAccount, noAccountReason }) {
  if (noSpecificAccount) return <NoAccount reason={noAccountReason} onClose={onClose} />
  return <Settings settings={settings} onSave={onSave} onClose={onClose} accountName={accountName} />
}
