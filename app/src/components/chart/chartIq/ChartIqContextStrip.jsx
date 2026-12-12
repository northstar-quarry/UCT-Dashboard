// app/src/components/chart/chartIq/ChartIqContextStrip.jsx — the one-line context strip under the Chart IQ read.
//
// Plain leadership facts from the v6 payload's `context` (api/services/chart_iq/v6/context.py, ROADMAP item 3):
// "RS 94 · RS line new high · Group 12/197 · ER in 9d · ADR 4.1% · 6.2% over 20 EMA · $Vol 85M". The engine writes the
// words (each passes its text guard); this only lays them out. No score, no odds, no warning wording. Nothing when the
// payload carries no context (v4/v5 compares, an older cached read) or no facts.
// r19 B4 (engine v6.21): the RS line chip (its blue dot when the RS line made a 52-week high), the group chip (rank, its
// change, leaders setting up) and the market chip (follow-through day, distribution days). An item's `title` is its
// hover sentence; `dot` draws the blue dot. A held read the engine found old already says "(as of 12/4)" in its text.
const muted = '#a9a59b'                         // UCT Signature dim text
export const BLUE_DOT = '#6ba3be'               // Signature steel-blue

export function contextItems(data) {
  const items = data && data.context && Array.isArray(data.context.items) ? data.context.items : []
  return items.filter((i) => i && typeof i.text === 'string' && i.text)
}

function Dot() {
  return <span aria-hidden="true" data-dot="" style={{ display: 'inline-block', width: 6, height: 6, borderRadius: 3,
    background: BLUE_DOT, marginRight: 4, verticalAlign: 'middle', position: 'relative', top: -1 }} />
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
        <span key={i.key || k} data-ctx={i.key || undefined} title={typeof i.title === 'string' && i.title ? i.title : undefined}>
          {k ? ' · ' : null}{i.dot ? <Dot /> : null}{i.text}
        </span>
      ))}
    </div>
  )
}
