// How the rules of a list's own stand (ownRules.js). The server checks every stock for each; it is asked again, about once a
// second, until it has, and then no more. Nothing is asked while the page is out of sight: the run goes on without it.
import { useCallback, useEffect, useRef, useState } from 'react'
import { isAppVisible } from '../../../lib/deskVisibility'
import { runRules, whyRules } from './createApi'

const EVERY = 1000, MISSES = 4
const DOWN = 'This scan could not be checked just now.'
const NOTHING = { key: '', rules: [], failed: null }
const n = v => v.toLocaleString('en-US')

// A rule that needs a year of prices says nothing of a stock listed in the spring, so "no stock passes" can be most of the
// market not being known. Said from a tenth of it on: a few stocks have no price on any day. The rule with the most speaks.
const MANY = 0.1
function unsureOf(rules) {
  const [most, of] = rules.map(r => [(r.missing || 0) + (r.unjudged || 0), r.of || 0]).sort((a, b) => b[0] - a[0])[0] || [0, 0]
  return of && most / of >= MANY ? `${n(most)} of ${n(of)} stocks could not be checked: too little price history, or no price that day.` : null
}

export function useOwnRules(rules) {
  const key = rules.map(r => r.handle).join(' ')
  const [was, setWas] = useState(NOTHING)
  const [tries, setTries] = useState(0)
  useEffect(() => {
    if (!key) return undefined
    const stop = new AbortController()
    let timer = null, misses = 0
    const later = ms => { timer = setTimeout(ask, ms) }
    const ask = async () => {
      if (!isAppVisible()) { later(EVERY); return }
      try {
        const now = await runRules(rules, stop.signal)
        if (stop.signal.aborted) return
        misses = 0
        setWas({ key, rules: now, failed: now.find(r => r.state === 'failed')?.why || null })
        if (now.some(r => r.state === 'running' || r.state === 'waiting')) later(EVERY)
      } catch (e) {
        if (stop.signal.aborted) return
        misses += 1
        if (misses < MISSES && !(e.status >= 400 && e.status < 500)) later(EVERY * misses)
        else setWas(w => ({ key, rules: w.key === key ? w.rules : [], failed: e.detail || DOWN }))
      }
    }
    ask()
    return () => { stop.abort(); clearTimeout(timer) }
  }, [key, tries]) // eslint-disable-line react-hooks/exhaustive-deps -- `rules` are the ones `key` names
  const now = was.key === key ? was : NOTHING
  const again = useCallback(() => { setWas(NOTHING); setTries(n => n + 1) }, [])
  // The one furthest behind speaks for all: a stock has to pass every rule.
  const behind = now.rules.filter(r => r.state !== 'done').sort((a, b) => (a.of ? a.checked / a.of : 0) - (b.of ? b.checked / b.of : 0))[0]
  return {
    known: now.rules.length > 0 || !!now.failed, done: !key || (now.rules.length > 0 && !behind && !now.failed), failed: now.failed, again,
    checked: behind?.checked || 0, of: behind?.of || 0, waiting: behind?.state === 'waiting' ? behind.why : null,
    found: now.rules.length === 1 ? now.rules[0].found ?? null : null, // of two rules, how many pass both is not known yet
    unsure: behind || now.failed ? null : unsureOf(now.rules),
    day: now.rules.reduce((d, r) => (r.day && (!d || r.day < d) ? r.day : d), null),
  }
}

const digits = d => Number(String(d ?? '').replace(/\D/g, '')) || 0
/** The same for a list on show. `joins`: what the list was read with (its `scan_joins`). `unread`: a rule no stock has been
 *  checked for yet, so there is nothing to show. A list read before its rules were checked on the newest day is read again, once: `reask` is the setter of the number that does it. */
export function useOwnList(rules, joins, reask) {
  const run = useOwnRules(rules)
  const used = rules.map(r => (joins || []).find(j => j.def_hash === r.handle)).filter(Boolean)
  const behind = run.done && run.day && used.some(j => !j.applied || digits(j.as_of) < digits(run.day))
  const mark = behind ? `${run.day} ${rules.map(r => r.handle).join(' ')}` : '', asked = useRef('')
  useEffect(() => {
    if (!mark || asked.current === mark) return
    asked.current = mark
    reask(n => n + 1)
  }, [mark, reask])
  return { run, unread: used.some(j => !j.applied) }
}

/** Why a stock passes them: { [handle]: { day, parts } }, or nothing until it is known. Moving down a list asks for the stock it stops on. */
export function useOwnWhy(rules, ticker) {
  const key = ticker && rules.length ? `${ticker} ${rules.map(r => r.handle).join(' ')}` : ''
  const [was, setWas] = useState({ key: '', by: null })
  useEffect(() => {
    if (!key) return undefined
    const stop = new AbortController()
    const timer = setTimeout(async () => {
      try {
        const read = await whyRules(rules, ticker, stop.signal)
        if (!stop.signal.aborted) setWas({ key, by: Object.fromEntries(rules.map((r, i) => [r.handle, read[i]])) })
      } catch { /* the rule is still named; only its days are missing */ }
    }, 250)
    return () => { stop.abort(); clearTimeout(timer) }
  }, [key]) // eslint-disable-line react-hooks/exhaustive-deps -- `rules` and `ticker` are the ones `key` names
  return was.key === key ? was.by : null
}
