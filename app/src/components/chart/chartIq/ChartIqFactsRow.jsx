// app/src/components/chart/chartIq/ChartIqFactsRow.jsx — the fact row under the context strip (r19 B1, engine v6.18).
//
// The v6 payload's `facts` (api/services/chart_iq/v6/facts.py): the 8 trend-template checks as ticks (never "7/8": the
// research rule is checks, not a score), the 30-week stage with the date it began, the tightness percentile and, under a
// year of bars, the short-history fact. The engine writes every word (each passes its text guard); this lays them out.
// Nothing when the payload carries no facts (an older cached read, a v4/v5 compare).
const muted = '#a9a59b'                         // UCT Signature dim text; ticks in the Signature up / down
const TICK = { true: { ch: '✓', color: '#3fbf9a', word: 'passes' },
  false: { ch: '✗', color: '#e8665a', word: 'misses' },
  null: { ch: '–', color: muted, word: 'not judged' } }

/** The row's items, template first: [{ key, text, checks? }]. Only items whose text is plain words. */
export function factItems(data) {
  const f = data && data.facts && typeof data.facts === 'object' ? data.facts : null
  if (!f || !Array.isArray(f.items)) return []
  const checks = f.template && Array.isArray(f.template.checks) ? f.template.checks.filter((c) => c && typeof c.text === 'string') : []
  return f.items.filter((i) => i && typeof i.text === 'string' && i.text)
    .map((i) => (i.key === 'template' && checks.length ? { ...i, checks } : i))
}

/** One tick per check, in the engine's order: [{ key, ch, color, title }]. */
export function templateTicks(checks) {
  return (checks || []).map((c) => {
    const st = TICK[c.ok === true ? 'true' : c.ok === false ? 'false' : 'null']
    return { key: c.key, ch: st.ch, color: st.color, title: `${c.text}: ${st.word}` }
  })
}

export default function ChartIqFactsRow({ data, style = null }) {
  const items = factItems(data)
  if (!items.length) return null
  const line = items.map((i) => i.text).join(' · ')
  return (
    <div data-testid="chart-iq-facts" title={line}
      style={{ fontSize: 11, lineHeight: 1.4, color: muted, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
        ...(style || {}) }}>
      {items.map((i, k) => (
        <span key={i.key || k} data-fact={i.key || undefined}>
          {k ? ' · ' : null}
          {i.checks ? (
            <span aria-label={i.text}>
              <span aria-hidden="true">Trend template </span>
              {templateTicks(i.checks).map((t) => (
                <span key={t.key} aria-hidden="true" title={t.title} data-check={t.key}
                  style={{ color: t.color, fontWeight: 600, padding: '0 1px', fontVariantNumeric: 'tabular-nums' }}>{t.ch}</span>
              ))}
            </span>
          ) : i.text}
        </span>
      ))}
    </div>
  )
}
