/**
 * An account's goals: what it is to make in a day, a week, a month or a year, and how far it is. A goal that is set has a
 * row; until there is one, a sentence and the way to set it. `children` are further rows of the same list (Milestones).
 * Without an `account` (All accounts) the goals of each account that has some stand under its name: they are never added up, one
 * account's month is not on its way to another's goal.
 */
import { useContext, useId, useRef, useState } from 'react'
import useSWR, { useSWRConfig } from 'swr'
import ChoiceMenu from '../../../../components/chart/ChoiceMenu'
import Input from '../../../../components/ui/Input'
import UIcon from '../../../../components/ui/UIcon'
import useJ2Accounts from '../../hooks/useJ2Accounts'
import { fmtSignedDollar } from '../../lib/calendar'
import { BoardPartContext } from '../../lib/tabHotkey'
import RemovedLine from '../calendar/RemovedLine'
import LoadFailed from '../LoadFailed'
import GoalRow from './GoalRow'
import p from '../pageParts.module.css'
import r from './GoalRow.module.css'
import s from './GoalProgress.module.css'

const PERIODS = [
  { key: 'daily', now: 'Today', per: 'A day' },
  { key: 'weekly', now: 'This week', per: 'A week' },
  { key: 'monthly', now: 'This month', per: 'A month' },
  { key: 'yearly', now: 'This year', per: 'A year' },
]

const isSetIn = (account, key) => Number(account.goals?.[key]) > 0
const hasGoals = (account) => PERIODS.some((d) => isSetIn(account, d.key))

const fetcher = (url) =>
  fetch(url, { credentials: 'include' }).then((res) => {
    if (!res.ok) throw new Error(`${res.status}`)
    return res.json()
  })

export default function GoalProgress({ account, progress = null, bare = false, children = null }) {
  const onBoard = useContext(BoardPartContext)
  const body = account ? <Goals key={account.id} account={account} progress={progress}>{children}</Goals> : <EveryAccount />
  if (bare || onBoard) return body
  return <section className={p.card} aria-label="Goals"><h3 className={p.title}>Goals</h3>{body}</section>
}

function EveryAccount() {
  const { accounts, isLoading, failed, error, refresh } = useJ2Accounts()
  if (failed) return <LoadFailed compact what="your goals" error={error} onRetry={refresh} />
  if (isLoading) return null
  if (accounts.length === 1) return <Goals account={accounts[0]} />
  return (
    <div className={s.goals}>
      <div className={r.every}>{accounts.map((a) => <Goals key={a.id} account={a} named />)}</div>
      {!accounts.some(hasGoals) && <p className={p.quiet}>No goals yet. Choose a single account to set one.</p>}
    </div>
  )
}

/** `named`: one of several accounts, under its name; nothing at all while it has no goal. */
function Goals({ account, progress = null, named = false, children = null }) {
  const { mutate } = useSWRConfig()
  // Today hands over the progress it already read with the coach's overview; anywhere else it is asked for here.
  const url = progress || (named && !hasGoals(account)) ? null : `/api/j2/accounts/${account.id}/goal-progress`
  const { data, error, mutate: again } = useSWR(url, fetcher, { refreshInterval: 30_000, revalidateOnFocus: false })
  const periods = (progress || data)?.periods
  const goals = account.goals || {}
  const isSet = (d) => isSetIn(account, d.key)
  const open = PERIODS.filter((d) => !isSet(d))

  const [form, setForm] = useState(null)         // { key, words, isNew }
  const [busy, setBusy] = useState(false)
  const [wrong, setWrong] = useState('')
  const [removed, setRemoved] = useState(null)   // { key, target, per }
  const box = useRef(null)
  const wrongId = useId()

  const edit = (next) => { setForm(next); setWrong(''); setRemoved(null) }
  // The focus goes back to what opened the form, once the row or the button is there again.
  const close = () => {
    const back = form.isNew ? '[data-add]' : `[data-edit="${form.key}"]`
    setForm(null)
    setWrong('')
    requestAnimationFrame(() => box.current?.querySelector(back)?.focus())
  }

  // The server takes the whole list: a goal that is left out is gone.
  const put = async (next, failed) => {
    setBusy(true)
    setWrong('')
    let ok = false
    try {
      const res = await fetch(`/api/j2/accounts/${account.id}/goals`, {
        method: 'PUT', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(next),
      })
      ok = res.ok
    } catch { /* said below */ }
    if (ok) await Promise.allSettled([mutate('/api/j2/accounts'), url && again()])
    else setWrong(failed)
    setBusy(false)
    return ok
  }
  const without = (key) => Object.fromEntries(PERIODS.filter((d) => d.key !== key && isSet(d)).map((d) => [d.key, Number(goals[d.key])]))

  const save = async (e) => {
    e.preventDefault()
    const target = Number(form.words.replace(/[$,\s]/g, ''))
    if (!(target > 0)) { setWrong('Write an amount above $0.'); return }
    if (await put({ ...without(form.key), [form.key]: target }, 'Couldn’t save this goal. Try again.')) close()
  }
  const remove = async () => {
    const was = { key: form.key, target: Number(goals[form.key]), per: PERIODS.find((d) => d.key === form.key).per.toLowerCase() }
    if (await put(without(form.key), 'Couldn’t remove this goal. Try again.')) { setForm(null); setRemoved(was) }
  }
  const undo = async () => {
    const { key, target } = removed
    if (await put({ ...without(key), [key]: target }, 'Couldn’t put it back. Try again.')) setRemoved(null)
  }

  const field = form && (
    <form className={s.form} data-menus="theme" onSubmit={save} onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close() } }}>
      {form.isNew
        ? <ChoiceMenu ariaLabel="Goal for" value={form.key} options={open.map((d) => ({ value: d.key, label: d.per }))} onChange={(key) => setForm({ ...form, key })} />
        : <span className={r.name}>{PERIODS.find((d) => d.key === form.key).now}</span>}
      <span className={s.money}>
        <Input type="text" inputMode="decimal" autoFocus autoComplete="off" aria-label="Goal in dollars" placeholder="500" value={form.words}
          aria-describedby={wrong ? wrongId : undefined} disabled={busy} onChange={(e) => setForm({ ...form, words: e.target.value })} />
      </span>
      <button type="submit" className={`${p.btn} ${s.save}`} disabled={busy}>Save</button>
      <button type="button" className={p.btn} onClick={close}>Cancel</button>
      {!form.isNew && <button type="button" className={`${p.btn} ${s.remove}`} onClick={remove} disabled={busy}>Remove goal</button>}
    </form>
  )
  const said = wrong && <p id={wrongId} role="alert" className={`${p.wrong} ${s.said}`}>{wrong}</p>

  if (open.length === PERIODS.length && !form && !children && !removed) {
    return named ? null : (
      <div ref={box} className={s.none}>
        <p className={p.quiet}>What do you want to make in a day, a week or a month?</p>
        <button type="button" className={p.btn} data-add="" data-testid="goal-nudge" onClick={() => edit({ key: 'daily', words: '', isNew: true })}>Set a goal</button>
      </div>
    )
  }
  return (
    <div ref={box} className={named ? r.one : s.goals}>
      {named && <h4 className={s.of}>{account.name}</h4>}
      <ul className={r.rows}>
        {PERIODS.filter(isSet).map((d) => {
          if (form?.key === d.key) return <li key={d.key} className={s.editing}>{field}{said}</li>
          const target = Number(goals[d.key])
          const pnl = periods ? periods[d.key]?.pnl ?? 0 : null
          const dp = Number.isInteger(target) ? 0 : 2      // whole dollars, as the goals are; cents only beside a goal that has them
          const made = pnl == null || dp ? pnl : Math.sign(pnl) * Math.round(Math.abs(pnl))
          const done = pnl == null ? 0 : pnl / target
          return (
            <GoalRow
              key={d.key} name={d.now} done={done}
              amount={<>{pnl == null ? '—' : <b data-private="short" className={made > 0 ? r.pos : made < 0 ? r.neg : ''}>{fmtSignedDollar(made, dp)}</b>} of <span data-private>{fmtSignedDollar(target, dp).slice(1)}</span></>}
              end={pnl == null ? '' : done >= 1 ? 'Reached' : `${Math.max(0, Math.floor(done * 100))}%`}
            >
              <button type="button" className={s.edit} data-edit={d.key} aria-label={`Edit the goal for ${d.now.toLowerCase()}${named ? `, ${account.name}` : ''}`} title="Edit this goal"
                onClick={() => edit({ key: d.key, words: String(target), isNew: false })}><UIcon name="edit" size={13} gold={false} /></button>
            </GoalRow>
          )
        })}
        {children}
      </ul>
      {error && !periods && <LoadFailed compact what="the progress of your goals" error={error} onRetry={again} />}
      {removed && <RemovedLine isPrivate what={`${fmtSignedDollar(removed.target, 0).slice(1)} ${removed.per}`} onUndo={undo} onDone={() => setRemoved(null)} />}
      {form?.isNew ? field : !named && open.length > 0 && !removed && (
        <button type="button" className={`${p.btn} ${s.add}`} data-add="" data-testid={open.length === PERIODS.length ? 'goal-nudge' : undefined}
          onClick={() => edit({ key: open[0].key, words: '', isNew: true })}>{open.length === PERIODS.length ? 'Set a goal' : 'Add a goal'}</button>
      )}
      {(!form || form.isNew) && said}
    </div>
  )
}
