import { useEffect, useId, useMemo, useRef, useState } from 'react'
import UIcon from '../../../../../components/ui/UIcon'
import { importDayRules, starters as readStarters } from '../../../lib/toolsCrud'
import { localTimeBeside } from '../../../lib/blocks/toolDays'
import ToolEditor from './ToolEditor'
import {
  CHECK, COPY, DONE_SHARES, ITEMS_MAX, SCHEDULES, SUGGEST_RULES, WEEKDAYS, blankItem, blankRoutine, checkRoutine,
  errProps, fiveMinutes, routineBody, routineDraft, ruleOf, scheduleWords, starterDraft, suggestWords, timeLabel,
} from './toolEditorLib'
import { ErrorLine, Setting } from './fields'
import MoreMenu from '../library/MoreMenu'
import p from '../library/parts.module.css'
import styles from './routines.module.css'

/**
 * The routine editor (spec 6.1, Task 9.16): ONE window with the name, the items (add, reorder, rename, remove, at most
 * 25; an item's own "…" holds "Counts when it didn't happen" and "Suggest from my trades"), "Start from" one of the
 * ready-made routines (new routines only), "Import my day rules", when it runs, how much counts as done, strict mode,
 * and one reminder, OFF by default, through the alert bell only.
 *
 * Opened by `openRoutineEditor` (its own root). `routineId` edits a routine; none makes a new one, from `starter`
 * (a ready-made routine's key) when given. `zone` and `now` are test seams for the reminder's "your time" line (default:
 * the browser's zone and clock), so a test never reads the wall clock.
 */
export const ROUTINE_SPEC = Object.freeze({
  kind: 'routine',
  titles: { new: COPY.newRoutine, edit: COPY.editRoutine, view: 'Routine' },
  archivedText: COPY.archivedRoutine,
  blank: blankRoutine,
  fromTool: routineDraft,
  body: (d) => routineBody(d),
  check: checkRoutine,
})

export default function RoutineEditorSheet({ routineId = null, starter = null, zone, now, ...rest }) {
  return (
    <ToolEditor spec={ROUTINE_SPEC} toolId={routineId} {...rest}
      renderForm={(form) => <RoutineForm {...form} starter={starter} zone={zone} now={now} />}
      renderSummary={(tool) => <RoutineSummary tool={tool} />} />
  )
}

function RoutineSummary({ tool }) {
  const items = Array.isArray(tool.items) ? tool.items : []
  const share = DONE_SHARES.find(([v]) => v === tool.settings?.done_share)?.[1] || DONE_SHARES[0][1]
  return (
    <div className={p.facts}>
      <p className={p.sectionTitle}>{tool.name}</p>
      <ul className={styles.summaryList}>
        {items.map((it) => <li key={it.id || it.text}>{it.text}</li>)}
      </ul>
      <p className={p.note}>{`${scheduleWords(tool)} · Counts as done with ${share.toLowerCase()}`}</p>
    </div>
  )
}

/** The day rules after what is there: blank items go, a label already present (any case) is skipped, and nothing
 *  goes past 25 items. `added` and `over` (labels that did not fit) are for the sentence. */
function mergeLabels(items, labels) {
  const kept = items.filter((it) => it.text.trim())
  const have = new Set(kept.map((it) => it.text.trim().toLowerCase()))
  const next = [...kept]
  let added = 0
  let over = 0
  for (const l of labels) {
    const k = l.trim().toLowerCase()
    if (have.has(k)) continue
    have.add(k)
    if (next.length >= ITEMS_MAX) { over += 1; continue }
    next.push(blankItem(l.trim()))
    added += 1
  }
  return { items: next.length ? next : [blankItem()], added, over }
}

function RoutineForm({ draft, setDraft, error, mode, say, rebase, starter, zone, now }) {
  const id = useId()
  const isNew = mode === 'new'

  // ── the ready-made routines (new routines only) ─────────────────────────────────────────────
  const [starters, setStarters] = useState(null)
  const blankKey = useMemo(() => JSON.stringify(routineBody(blankRoutine())), [])
  const [applied, setApplied] = useState({ key: null, body: null })   // the ready-made routine the form started from
  useEffect(() => {
    if (!isNew) return undefined
    let alive = true
    readStarters().then((got) => {
      if (!alive) return
      if (!got.ok) {
        if (starter) say("The ready-made routine couldn't load. You can start from a blank one.")
        return
      }
      setStarters(got.data)
      const asked = starter ? got.data.find((s) => s.key === starter) : null
      if (asked) {
        const d = starterDraft(blankRoutine(), asked)
        setApplied({ key: asked.key, body: JSON.stringify(routineBody(d)) })
        rebase(d)
      }
    })
    return () => { alive = false }
  }, [])                                                       // eslint-disable-line react-hooks/exhaustive-deps
  const bodyKey = JSON.stringify(routineBody(draft))
  const pristine = bodyKey === blankKey || bodyKey === applied.body
  const startFrom = (key) => {
    const s = starters.find((x) => x.key === key)
    if (!s) { setApplied({ key: null, body: null }); setDraft(blankRoutine()); return }
    const d = starterDraft(draft, s)
    setApplied({ key: s.key, body: JSON.stringify(routineBody(d)) })
    setDraft(d)
  }

  // ── items ──────────────────────────────────────────────────────────────────────────────────
  const formRef = useRef(null)
  const draftRef = useRef(draft)
  draftRef.current = draft
  const focusAfter = useRef(null)
  useEffect(() => {
    const want = focusAfter.current
    if (!want) return
    focusAfter.current = null
    formRef.current?.querySelector(want)?.focus?.()
  })
  const items = draft.items
  const full = items.length >= ITEMS_MAX
  const setItem = (key, patch) => setDraft((d) => ({ ...d, items: d.items.map((it) => (it.key === key ? { ...it, ...patch } : it)) }))
  const add = () => {
    if (full) return
    const it = blankItem()
    setDraft((d) => (d.items.length >= ITEMS_MAX ? d : { ...d, items: [...d.items, it] }))
    focusAfter.current = `[data-item-key="${it.key}"] input`
  }
  /** Enter in an item: on to the next one, or a new one after the last. */
  const onItemKey = (e, i) => {
    if (e.key !== 'Enter' || e.nativeEvent?.isComposing) return
    e.preventDefault()
    if (i === items.length - 1) { if (items[i].text.trim()) add(); return }
    formRef.current?.querySelector(`[data-item-key="${items[i + 1].key}"] input`)?.focus()
  }
  const move = (i, by) => {
    const j = i + by
    if (j < 0 || j >= items.length) return
    const key = items[i].key
    setDraft((d) => {
      const next = [...d.items]
      ;[next[i], next[j]] = [next[j], next[i]]
      return { ...d, items: next }
    })
    focusAfter.current = `[data-item-key="${key}"] [data-move="${by < 0 ? 'up' : 'down'}"]`
  }
  const remove = (i) => {
    const after = items[i + 1] || items[i - 1]
    setDraft((d) => {
      const next = d.items.filter((_, k) => k !== i)
      return { ...d, items: next.length ? next : [blankItem()] }
    })
    focusAfter.current = after ? `[data-item-key="${after.key}"] input` : '[data-item-key] input'
  }

  // ── Import my day rules ─────────────────────────────────────────────────────────────────────
  const [importing, setImporting] = useState(false)
  const importingRef = useRef(false)
  const importRules = async () => {
    if (importingRef.current) return
    importingRef.current = true
    setImporting(true)
    const got = await importDayRules()
    importingRef.current = false
    setImporting(false)
    if (!got.ok) { say(got.message); return }
    const labels = got.data.filter((l) => typeof l === 'string' && l.trim())
    if (!labels.length) { say(COPY.importNone); return }
    const { added, over } = mergeLabels(draftRef.current.items, labels)
    if (!added) { say(over ? CHECK.tooMany : 'Your day rules are already in this routine.'); return }
    setDraft((d) => ({ ...d, items: mergeLabels(d.items, labels).items }))
    const said = `Added ${added} rule${added === 1 ? '' : 's'} from your day checklists.`
    say(over ? `${said} ${CHECK.tooMany}` : said)
  }

  // ── the rest ────────────────────────────────────────────────────────────────────────────────
  const errName = error('name')
  const errItems = error('items')
  const errReminder = error('reminder')
  const toggleDay = (v) => setDraft((d) => ({ ...d, days: d.days.includes(v) ? d.days.filter((x) => x !== v) : [...d.days, v].sort() }))
  const itemMenu = (it, n, i) => {
    const rule = ruleOf(it.suggest?.rule)
    const suggest = (r) => setItem(it.key, { suggest: r ? (r.n ? { rule: r.rule, n: r.n.def } : { rule: r.rule }) : null })
    return (
      <MoreMenu name={`item ${n}`} items={[
        { key: 'negative', label: "Counts when it didn't happen", checked: it.negative, toggle: true, run: () => setItem(it.key, { negative: !it.negative }) },
        { key: 'suggest', label: 'Suggest from my trades', children: [
          { key: 'off', label: 'Off', checked: !rule, run: () => suggest(null) },
          ...SUGGEST_RULES.map((r) => ({ key: r.rule, label: r.label, checked: rule?.rule === r.rule, run: () => suggest(r) })),
        ] },
        { key: 'remove', label: 'Remove', run: () => remove(i) },
      ]} />
    )
  }

  return (
    <div className={styles.form} ref={formRef}>
      {isNew && starters && starters.length > 0 && pristine && (
        <Setting name="Start from" value={bodyKey === applied.body ? applied.key : ''} onChange={startFrom}
          options={[['', 'A blank routine'], ...starters.map((s) => [s.key, s.name])]} />
      )}

      <div className={p.field} data-field-box="">
        <label htmlFor={`${id}-name`}>Name</label>
        <input id={`${id}-name`} className={p.input} value={draft.name} data-field="name" autoComplete="off"
          onChange={(e) => { const name = e.target.value; setDraft((d) => ({ ...d, name })) }} {...errProps(errName)} />
        <ErrorLine e={errName} />
      </div>

      <fieldset className={styles.part} data-field-box="">
        <legend className={p.sectionTitle}>Items</legend>
        <ol className={styles.items}>
          {items.map((it, i) => {
            const n = i + 1
            const rule = ruleOf(it.suggest?.rule)
            return (
              <li key={it.key} data-item-key={it.key}>
                <div className={styles.itemLine}>
                  <input className={p.input} aria-label={`Item ${n}`} value={it.text} autoComplete="off"
                    data-field={i === 0 ? 'items' : undefined} {...errProps(errItems)} onKeyDown={(e) => onItemKey(e, i)}
                    onChange={(e) => setItem(it.key, { text: e.target.value })} />
                  {items.length > 1 && (
                    <span className={styles.moves}>
                      <button type="button" className={`${p.btn} ${p.icon}`} data-move="up" aria-label={`Move item ${n} up`}
                        title="Move up" aria-disabled={i === 0 || undefined} onClick={() => move(i, -1)}>
                        <UIcon name="chevronUp" size={16} gold={false} />
                      </button>
                      <button type="button" className={`${p.btn} ${p.icon}`} data-move="down" aria-label={`Move item ${n} down`}
                        title="Move down" aria-disabled={i === items.length - 1 || undefined} onClick={() => move(i, 1)}>
                        <UIcon name="chevronDown" size={16} gold={false} />
                      </button>
                    </span>
                  )}
                  {itemMenu(it, n, i)}
                </div>
                {(it.negative || rule) && (
                  <div className={styles.under}>
                    {it.negative && <p className={p.note}>Counts when it didn't happen.</p>}
                    {rule && <p className={p.note}>{`From your trades it suggests a tick when: ${suggestWords(it.suggest)}. You still tick it.`}</p>}
                    {rule?.n && (
                      <Setting name={rule.n.label} value={it.suggest.n ?? rule.n.def}
                        onChange={(v) => setItem(it.key, { suggest: { rule: rule.rule, n: Number(v) } })}
                        options={[...new Set([...rule.n.choices, it.suggest.n ?? rule.n.def])].sort((a, b) => a - b).map((v) => [v, String(v)])} />
                    )}
                  </div>
                )}
              </li>
            )
          })}
        </ol>
        <ErrorLine e={errItems} />
        <div className={p.actions}>
          <button type="button" className={p.btn} data-add="" onClick={add} aria-disabled={full || undefined}
            aria-describedby={full ? `${id}-full` : undefined}>Add an item</button>
          <button type="button" className={`${p.btn} ${p.ghost}`} onClick={importRules} aria-disabled={importing || undefined}
            aria-busy={importing || undefined}>Import my day rules</button>
        </div>
        {full && <p className={p.note} id={`${id}-full`}>{CHECK.tooMany}</p>}
      </fieldset>

      <div className={p.settings}>
        <Setting name="When it runs" field="schedule" value={draft.schedule} options={SCHEDULES} error={error('schedule')}
          onChange={(schedule) => setDraft((d) => ({ ...d, schedule }))}>
          {draft.schedule === 'weekdays' && (
            <div className={styles.days} role="group" aria-label="Weekdays">
              {WEEKDAYS.map(([v, label]) => (
                <label key={v} className={p.tick}>
                  <input type="checkbox" checked={draft.days.includes(v)} onChange={() => toggleDay(v)} />{label}
                </label>
              ))}
            </div>
          )}
        </Setting>
        <Setting name="Counts as done with" field="doneShare" value={draft.doneShare} options={DONE_SHARES} error={error('doneShare')}
          onChange={(v) => setDraft((d) => ({ ...d, doneShare: Number(v) }))} />
      </div>

      <div>
        <label className={p.tick}>
          <input type="checkbox" checked={draft.strict} onChange={() => setDraft((d) => ({ ...d, strict: !d.strict }))} />
          Count skipped days as not done
        </label>
        <div data-field-box="">
          <label className={p.tick}>
            <input type="checkbox" checked={draft.reminderOn} data-field="reminder" {...errProps(errReminder)}
              onChange={() => setDraft((d) => ({ ...d, reminderOn: !d.reminderOn }))} />
            Remind me
          </label>
          {draft.reminderOn && (
            <>
              <div className={p.setting}>
                <label className={p.settingName} htmlFor={`${id}-time`}>Reminder time (ET)</label>
                <input id={`${id}-time`} type="time" step={300} className={`${p.input} ${styles.time}`} value={draft.reminderTime}
                  aria-describedby={`${id}-local ${id}-bell`}
                  onChange={(e) => { const v = e.target.value; if (v) setDraft((d) => ({ ...d, reminderTime: v })) }}
                  onBlur={() => setDraft((d) => ({ ...d, reminderTime: fiveMinutes(d.reminderTime) }))} />
              </div>
              <p className={p.note} id={`${id}-local`}>{localTimeBeside(timeLabel(draft.reminderTime), now instanceof Date ? now : new Date(), zone)}</p>
              <p className={p.note} id={`${id}-bell`}>{COPY.remindLine}</p>
            </>
          )}
          <ErrorLine e={errReminder} />
        </div>
      </div>
    </div>
  )
}
