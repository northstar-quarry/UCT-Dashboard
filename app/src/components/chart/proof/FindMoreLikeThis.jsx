// app/src/components/chart/proof/FindMoreLikeThis.jsx
//
// G15 (2026-11-29) - "FIND MORE LIKE THIS", in the indicator's panel.
//
// A member marks one SIGNAL of their saved indicator; each night the server runs it over the scan universe for the
// last closed session (`api/services/definition_find_more.py`, 02:15 ET) and this panel shows the newest list: the
// symbols it fired on, each with the server backtest's rate beside its every-bar base rate when the server computed
// one, and how many symbols were skipped and why (late data is never a hit). A refusal is said by name.
//
// Closed until opened: nothing is fetched before the member asks. Only a member's own saved indicator (`u_` id).
import { useCallback, useEffect, useState } from 'react'
import { FIT_BOX } from './phoneFit'

const DEF_ID = /^u_[0-9a-f]{12}$/

const S = {
  box: { marginTop: 8, padding: '6px 8px', borderRadius: 6, background: 'rgba(255,255,255,0.03)', fontSize: 11.5, lineHeight: 1.5, ...FIT_BOX },
  summary: { cursor: 'pointer', fontWeight: 600, color: 'var(--chart-panel-text-strong-low, #e2dfd6)' },
  note: { margin: '4px 0', opacity: 0.85 },
  row: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginTop: 6, minWidth: 0 },
  name: { fontWeight: 600 },
  btn: { minHeight: 28, padding: '2px 10px', borderRadius: 999, border: '1px solid rgba(255,255,255,0.18)', background: 'transparent', color: 'inherit', font: 'inherit', cursor: 'pointer' },
  btnOn: { borderColor: 'var(--ut-gold, #c9a84c)', color: 'var(--ut-gold, #c9a84c)' },
  list: { listStyle: 'none', margin: '4px 0 0', padding: 0, display: 'grid', gap: 4, minWidth: 0 },
  hit: { minWidth: 0 },
  sym: { fontWeight: 600, color: 'var(--chart-panel-text-strong-low, #e2dfd6)' },
  ctx: { display: 'block', opacity: 0.8 },
  warn: { margin: '4px 0', padding: '4px 6px', borderLeft: '2px solid var(--color-warning, #f0b429)', background: 'rgba(240, 180, 41, 0.10)' },
}

const pct = (v) => `${Math.round(v)}%`
const count = (n) => Number(n || 0).toLocaleString('en-US')

/** One horizon of a hit's context, in words: a rate beside its base rate, or "too few" by count. */
export function horizonText(h, minSignals) {
  if (!h || typeof h !== 'object') return ''
  if (h.too_few || !Number.isFinite(h.rose) || !Number.isFinite(h.base_rose)) {
    return `${h.h} bars: too few signals (${count(h.signals)} of ${count(minSignals)} needed)`
  }
  return `${h.h} bars: ${pct(h.rose)} rose (every bar: ${pct(h.base_rose)})`
}

/** The skipped symbols in one sentence: "Skipped 3: 2 data late, 1 last session not in yet." */
export function skippedText(list) {
  const skipped = list && list.skipped && typeof list.skipped === 'object' ? list.skipped : {}
  const parts = Object.values(skipped).filter((s) => s && s.count > 0).map((s) => `${count(s.count)} ${s.word}`)
  if (!parts.length) return null
  return `Skipped ${count(list.skipped_count)} (no hit claimed for them): ${parts.join(', ')}.`
}

function ListView({ list }) {
  if (!list) return <p style={S.note} data-find-more-pending="">Marked. The first list arrives after tonight's scan.</p>
  if (list.state === 'refused') {
    return <p style={S.warn} data-find-more-refused="">Not run: {list.why}.</p>
  }
  const hits = Array.isArray(list.hits) ? list.hits : []
  const skipped = skippedText(list)
  const titles = Object.values(list.skipped || {}).map((s) => s && s.why).filter(Boolean).join(' | ')
  return (
    <div data-find-more-list="">
      <p style={S.note}>
        {list.hit_count
          ? `Fired on the ${list.session} close on ${count(list.hit_count)} of ${count(list.evaluated)} symbols.`
          : `Fired on no symbol at the ${list.session} close (${count(list.evaluated)} looked at).`}
        {list.hit_count > hits.length ? ` The first ${hits.length} are listed.` : ''}
      </p>
      {hits.length > 0 && (
        <ul style={S.list}>
          {hits.map((h) => (
            <li key={h.sym} style={S.hit} data-find-more-hit={h.sym}>
              <span style={S.sym}>{h.sym}</span>
              {Number.isFinite(h.close) ? ` closed ${h.close}` : ''}
              {h.context && Array.isArray(h.context.horizons) && (
                <span style={S.ctx} data-find-more-context="">
                  {h.context.horizons.map((x) => horizonText(x, h.context.min_signals)).join('; ')}. Entry at the next bar's open, over {count(h.context.bars)} bars of its history.
                </span>
              )}
              {h.context && h.context.refused && <span style={S.ctx}>No history check: {h.context.refused}</span>}
            </li>
          ))}
        </ul>
      )}
      {skipped && <p style={S.note} data-find-more-skipped="" title={titles || undefined}>{skipped}</p>}
      {list.not_reached > 0 && <p style={S.note} data-find-more-not-reached="">{count(list.not_reached)} symbols were not reached: {list.why}.</p>}
      {list.capped > 0 && <p style={S.note}>{count(list.capped)} symbols past the scan's cap were not looked at.</p>}
    </div>
  )
}

/**
 * @param {object} props
 * @param {string} props.defId the saved indicator's id (`u_<12 hex>`); anything else renders nothing
 * @param {Function} [props.fetcher] `fetch` (tests)
 */
export default function FindMoreLikeThis({ defId, fetcher = null }) {
  const [open, setOpen] = useState(false)
  const [data, setData] = useState(null)
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(null)
  const doFetch = fetcher || ((...a) => fetch(...a))
  const url = `/api/user-definitions/${defId}/find-more`

  useEffect(() => {
    if (!open || !DEF_ID.test(String(defId || ''))) return undefined
    let live = true
    Promise.resolve(doFetch(url, { credentials: 'include' }))
      .then((r) => (r && r.ok ? r.json() : Promise.reject(new Error(r ? `the server answered ${r.status}` : 'no answer'))))
      .then((body) => { if (live) { setData(body); setError(null) } })
      .catch((e) => { if (live) setError(String((e && e.message) || e)) })
    return () => { live = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, defId])

  const toggle = useCallback(async (output, on) => {
    setBusy(output)
    try {
      const r = await doFetch(url, {
        method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ output, on }),
      })
      // ⛔ (TERM-033, 2026-12-02) the body is read as a tagged outcome: an unreadable SUCCESS is not "no signals marked"
      // (before, `r.json().catch(() => null)` set the panel's data to null and every output drew as off)
      let body = null
      let unread = false
      try { body = await r.json() } catch { unread = true }
      if (!r.ok) setError((body && body.detail && body.detail.why) || `the server answered ${r.status}`)
      else if (unread) setError('the change was sent, but its answer could not be read; close and open this to see where it stands')
      else { setData(body); setError(null) }
    } catch (e) {
      setError(String((e && e.message) || e))
    } finally {
      setBusy(null)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url])

  if (!DEF_ID.test(String(defId || ''))) return null
  const outputs = data && Array.isArray(data.outputs) ? data.outputs : []
  return (
    <details style={S.box} data-find-more="" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary style={S.summary}>Find more like this</summary>
      {open && (
        <div>
          <p style={S.note}>Mark a signal and each night UCT looks across the market for the symbols where it fired on the last close. Late data is skipped, never shown as a hit.</p>
          {error && <p style={S.warn} data-find-more-error="">{error}.</p>}
          {data && data.enabled === false && <p style={S.warn}>Find more like this is switched off on this server.</p>}
          {data && data.refused && <p style={S.warn} data-find-more-refused="">{data.refused}.</p>}
          {!data && !error && <p style={S.note}>Loading...</p>}
          {outputs.map((o) => (
            <div key={o.output} data-find-more-output={o.output}>
              <div style={S.row}>
                <span style={S.name}>{o.title || o.output}</span>
                <button type="button" style={o.marked ? { ...S.btn, ...S.btnOn } : S.btn} aria-pressed={o.marked}
                  disabled={busy === o.output || (data && (data.enabled === false || !!data.refused) && !o.marked)}
                  data-find-more-toggle={o.output} onClick={() => toggle(o.output, !o.marked)}>
                  {o.marked ? 'Finding more (stop)' : 'Find more like this'}
                </button>
              </div>
              {o.marked && <ListView list={data.lists ? data.lists[o.output] : null} />}
            </div>
          ))}
        </div>
      )}
    </details>
  )
}
