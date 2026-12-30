// UNEWS news alerts: one press to be told about what the panel is showing, and the member's list.
// The pure half (routes, rules, sentences) is newsAlertModel.js.
//
// ⛔ THE SCREEN ONLY EVER SHOWS THE SERVER'S ANSWER. Nothing flips before the write lands: the
// button waits, and the list is read again after every write, landed or not.
// ⛔ A FAILED LIST READ IS NOT "NO ALERTS": it says so, offers a retry and saves nothing.
// A server with the alerts switched off (404) and a signed-out member (401) draw nothing.
import { useId, useRef, useState } from 'react'
import Checkbox from '../../../components/ui/Checkbox'
import Input from '../../../components/ui/Input'
import { showXPosts } from '../../../lib/xPosts'
import jsonFetcher from '../../../utils/jsonFetcher'
import { failureText, useMarketRead } from './marketRead'
import {
  NEWS_ALERTS_URL, formRule, fullText, howTold, newsAlertRemoveUrl, newsAlertsRead, quickRule, ruleKey, ruleSource, ruleWords, writeFailure,
} from './newsAlertModel'
import market from './marketPanels.module.css'
import form from './panelForm.module.css'
import css from './uctNewsPanel.module.css'

const WHAT = 'Your news alerts'
/** The alert's words said to the member: "my watchlists" on a button is "your watchlists" in a sentence. */
const toldWords = (rule) => ruleWords(rule).replace('on my watchlists', 'on your watchlists')
const EMPTY = { stocks: '', words: '', watchlists: false, both: false, tweets: true }
const add = (rule) => jsonFetcher(NEWS_ALERTS_URL, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(rule),
})

/** `sym` the one stock shown (null for the whole wire), `query` the filter as it was applied. */
export default function NewsAlerts({ sym = null, query = '' }) {
  const ids = useId()
  const read = useMarketRead(NEWS_ALERTS_URL)
  const view = newsAlertsRead(read.body)
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState(EMPTY)
  const [busy, setBusy] = useState(null)       // 'quick' | 'form' | an alert's id
  const [result, setResult] = useState(null)   // { ok, text }
  const working = useRef(false)

  if (read.loading) return null
  if (!read.body && (read.error?.status === 404 || read.error?.status === 401)) return null
  if (!read.body || view.state !== 'ok') {
    return (
      <p className={market.note} role="status" data-testid="terminal-news-alerts-error">
        {read.error ? failureText(read.error, WHAT) : `${WHAT} could not be read just now.`}{' '}
        <button type="button" className={market.linkBtn} onClick={read.retry}>Retry your news alerts</button>
      </p>
    )
  }

  const posts = view.posts && showXPosts()
  const said = (rule) => `${ruleSource(rule, posts)} that ${toldWords(rule)}`
  /** One write at a time. The list on screen is the server's, so it is read again before the button is let go. */
  const write = async (key, send, did, done) => {
    if (working.current) return false
    working.current = true
    setBusy(key)
    setResult(null)
    let landed = false
    try {
      await send()
      landed = true
      setResult({ ok: true, text: done })
    } catch (err) {
      setResult({ ok: err?.status === 404 && did === 'removed', text: writeFailure(err, did) })
    }
    try { await read.retry() } catch { /* the read says so itself */ }
    working.current = false
    setBusy(null)
    return landed
  }
  const save = (key, rule) => write(key, () => add(rule), 'saved', `Saved. You will be told about a ${said(rule)}.`)
  const remove = (a) => write(a.id, () => jsonFetcher(newsAlertRemoveUrl(a.id), { method: 'DELETE' }), 'removed',
    `Removed. This alert is gone: a ${said(a.rule)}.`)

  const quick = quickRule({ sym, query })
  const have = quick ? view.alerts.find((a) => ruleKey(a.rule) === ruleKey(quick)) : null
  const full = fullText(view)
  const n = view.alerts.length
  const set = (patch) => { setDraft((d) => ({ ...d, ...patch })); setResult(null) }
  const submit = async (e) => {
    e.preventDefault()
    const out = formRule(draft, view.limits)
    if (out.problem || full) { setResult({ ok: false, text: out.problem || full }); return }
    if (await save('form', out.rule)) setDraft(EMPTY)
  }
  const onQuick = () => {
    if (have) return remove(have)
    if (full) return setResult({ ok: false, text: full })
    return save('quick', quick)
  }

  return (
    <section aria-label="News alerts" data-testid="terminal-news-alerts" className={css.alerts}>
      <div className={market.toolbar}>
        {quick ? (
          <button type="button" className={market.chip} aria-pressed={!!have} aria-disabled={busy ? 'true' : undefined} onClick={onQuick}
            data-testid="terminal-news-alert-quick">
            {busy === 'quick' ? 'Saving the alert' : have && busy === have.id ? 'Removing the alert' : `Alert me when a ${ruleSource(quick, posts)} ${ruleWords(quick)}`}
          </button>
        ) : null}
        <button type="button" className={market.chip} aria-expanded={open} aria-controls={open ? `${ids}-list` : undefined}
          onClick={() => setOpen((o) => !o)} data-testid="terminal-news-alerts-open">
          My news alerts ({n})
        </button>
      </div>
      <div role="status" data-testid="terminal-news-alerts-status" data-ok={result ? String(result.ok) : ''}>
        {result ? <p className={result.ok ? market.muted : market.note}>{result.text}</p> : null}
      </div>
      {open ? (
        <div id={`${ids}-list`} className={css.alertBox}>
          <form className={form.form} noValidate onSubmit={submit} aria-label="Add a news alert" data-testid="terminal-news-alert-form">
            <label className={form.field} htmlFor={`${ids}-s`}>Stocks</label>
            <Input id={`${ids}-s`} className={form.input} value={draft.stocks} placeholder="NVDA, AMD" autoComplete="off" spellCheck={false}
              onChange={(e) => set({ stocks: e.target.value })} data-testid="terminal-news-alert-stocks" />
            <label className={form.field} htmlFor={`${ids}-w`}>Words</label>
            <Input id={`${ids}-w`} className={`${form.input} ${form.grow}`} value={draft.words} placeholder="guidance, price target" autoComplete="off"
              onChange={(e) => set({ words: e.target.value })} data-testid="terminal-news-alert-words" />
            <label className={form.field}>
              <Checkbox checked={draft.watchlists} onChange={(e) => set({ watchlists: e.target.checked })}
                data-testid="terminal-news-alert-lists" /> Any stock on my watchlists
            </label>
            <label className={form.field}>
              <Checkbox checked={draft.both} onChange={(e) => set({ both: e.target.checked })}
                data-testid="terminal-news-alert-both" /> Only when it has a stock and a word
            </label>
            {posts ? (
              <label className={form.field}>
                <Checkbox checked={draft.tweets} onChange={(e) => set({ tweets: e.target.checked })}
                  data-testid="terminal-news-alert-posts" /> Also posts on X
              </label>
            ) : null}
            <button type="submit" className={market.chip} aria-disabled={busy ? 'true' : undefined} data-testid="terminal-news-alert-add">
              {busy === 'form' ? 'Saving the alert' : 'Add alert'}
            </button>
          </form>
          {n ? (
            <ul className={css.alertList} aria-label="Your news alerts" data-testid="terminal-news-alert-list">
              {view.alerts.map((a) => (
                <li key={a.id} data-testid="terminal-news-alert-row">
                  <span>A {said(a.rule)}</span>
                  <button type="button" className={market.linkBtn} aria-disabled={busy ? 'true' : undefined} onClick={() => remove(a)}
                    aria-label={`Remove the alert: a ${said(a.rule)}`}>
                    {busy === a.id ? 'Removing' : 'Remove'}
                  </button>
                </li>
              ))}
            </ul>
          ) : <p className={market.muted}>You have no news alerts yet.</p>}
          <p className={market.muted} data-testid="terminal-news-alerts-how">{howTold(view, posts)}</p>
        </div>
      ) : null}
    </section>
  )
}
