// app/src/components/chart/chartIq/ChartIqContextStrip.jsx — the one-line context strip under the Chart IQ read.
//
// Plain leadership facts from the v6 payload's `context` (api/services/chart_iq/v6/context.py, ROADMAP item 3):
// "RS 94 · RS line new high · Group 12/197 · ER in 9d · ADR 4.1% · 6.2% over 20 EMA · $Vol 85M". The engine writes the
// words (each passes its text guard); this only lays them out. No score, no odds, no warning wording. Nothing when the
// payload carries no context (v4/v5 compares, an older cached read) or no facts.
const muted = 'var(--text-muted, #8b949e)'

export function contextItems(data) {
  const items = data && data.context && Array.isArray(data.context.items) ? data.context.items : []
  return items.filter((i) => i && typeof i.text === 'string' && i.text)
}

export default function ChartIqContextStrip({ data, style = null }) {
  const items = contextItems(data)
  if (!items.length) return null
  const line = items.map((i) => i.text).join(' · ')
  return (
    <div data-testid="chart-iq-context" title={line}
      style={{ fontSize: 11, lineHeight: 1.4, color: muted, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
        ...(style || {}) }}>
      {items.map((i, k) => (
        <span key={i.key || k} data-ctx={i.key || undefined}>
          {k ? ' · ' : null}{i.text}
        </span>
      ))}
    </div>
  )
}
