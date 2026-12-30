// app/src/components/chart/chartIq/ChartIqTonight.jsx — "Tonight" in the Chart IQ switches popover (ROADMAP items 6 + 7).
//
// One collapsed row, "Tonight: what changed · at a trigger". Nothing is fetched until the member opens it (the popover's
// other requests stay the only ones, and nothing polls). Opened, it shows:
//   What changed   at most five plain lines for the member's watchlist and open positions, from the nightly state diff
//                  ("LMND closed under 40.46 support"), positions first inside each kind;
//   At a trigger   the names within ~0.5 ATR of a live trigger (pattern pivot, key gap edge, structural level; never a
//                  trendline), tightest stop first, each with its stop %, the size at the member's own risk % (the plan
//                  card's uct.chartIq.riskPct, 1% default, 2% max) and plain facts (ATR %, ER clock, stretch). "My names"
//                  keeps only the member's own.
// A row opens that chart: `onPickSymbol(sym)` when the host chart gives one (StockChart's onSymbolChange), else a link to
// /charts?sym=. When the nightly read is not installed (the endpoints 404, or answer held: false) it says so in one line.
// No odds, no score, "Education only" stays the popover's last line.
import useSWR from 'swr'
import { loadRisk } from './chartIqPlan'
import { useWidgetChoice } from '../widgetChoices'
import { chartsLinkPath } from '../../../lib/chartDeepLink'
import { changeLines, overnightUrl, sessionLabel, setupLine, setupsUrl } from './chartIqDaily'

// UCT Signature: a ticker is a plain bright link; gold stays for what is current or chosen
const link = '#f8f7f3'
const sub = { color: '#93939a', fontSize: 11 }

const fetcher = (url) => fetch(url, { credentials: 'include' }).then(async (r) => {
  if (!r.ok) { const e = new Error(`HTTP ${r.status}`); e.status = r.status; throw e }
  return r.json()
})
const SWR_OPTS = { revalidateOnFocus: false, revalidateOnReconnect: false, shouldRetryOnError: false, dedupingInterval: 300000 }

function SymLink({ sym, onPickSymbol, children }) {
  const style = { color: link, fontWeight: 600, textDecoration: 'none', cursor: 'pointer', background: 'none', border: 0,
    padding: 0, font: 'inherit', fontSize: 11 }
  if (typeof onPickSymbol === 'function') {
    return <button type="button" data-sym={sym} style={style} onClick={() => onPickSymbol(sym)}>{children}</button>
  }
  return <a href={chartsLinkPath({ symbol: sym, tf: 'D' })} data-sym={sym} style={style}>{children}</a>
}

export function TonightBody({ onPickSymbol = null }) {
  const [mine, setMine] = useWidgetChoice('chartIq.tonightMine', false)
  const risk = loadRisk()
  const ov = useSWR(overnightUrl(), fetcher, SWR_OPTS)
  const st = useSWR(setupsUrl({ risk, mine }), fetcher, SWR_OPTS)
  const loading = (!ov.data && !ov.error) || (!st.data && !st.error)
  const notHeld = (ov.error || ov.data?.held === false) && (st.error || st.data?.held === false)
  if (loading) return <div style={{ ...sub, padding: '2px 4px' }} data-testid="chart-iq-tonight-loading">reading the nightly list…</div>
  if (notHeld) return <div style={{ ...sub, padding: '2px 4px' }} data-testid="chart-iq-tonight-none">The nightly read is not ready yet.</div>
  const changes = changeLines(ov.data)
  const rows = (st.data?.rows || []).map(setupLine).filter(Boolean)
  const asof = sessionLabel(st.data?.asof || ov.data?.asof)
  return (
    <div data-testid="chart-iq-tonight-body" style={{ fontSize: 11, padding: '0 4px' }}>
      {asof ? <div style={sub}>After the {asof} close</div> : null}
      <div style={{ fontWeight: 700, margin: '4px 0 2px' }}>What changed</div>
      {changes.length ? (
        <ul data-testid="chart-iq-overnight" style={{ margin: 0, paddingLeft: 14 }}>
          {changes.map((c, k) => (
            <li key={`${c.ticker}-${c.kind}-${k}`} data-kind={c.kind}>
              <SymLink sym={c.ticker} onPickSymbol={onPickSymbol}>{c.ticker}</SymLink>
              {' '}{c.text.startsWith(c.ticker) ? c.text.slice(c.ticker.length).replace(/^[:\s]+/, '') : c.text}
              {c.position ? <span style={sub}> · position</span> : null}
            </li>
          ))}
          {ov.data?.more ? <li style={sub}>and {ov.data.more} more</li> : null}
        </ul>
      ) : <div style={sub} data-testid="chart-iq-overnight-none">{ov.data?.names === 0 ? 'Add names to a watchlist to see what changed on them.' : 'Nothing changed on your names.'}</div>}
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, margin: '6px 0 2px' }}>
        <span style={{ fontWeight: 700 }}>At a trigger</span>
        <span style={sub}>tightest stop first · size at {risk}% risk</span>
      </div>
      <label style={{ ...sub, display: 'inline-flex', alignItems: 'center', gap: 4, minHeight: 24, cursor: 'pointer' }}>
        <input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} data-testid="chart-iq-tonight-mine" />
        My names only
      </label>
      {rows.length ? (
        <ul data-testid="chart-iq-setups" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
          {rows.map((r) => (
            <li key={r.ticker} data-kind={r.kind} style={{ padding: '2px 0', borderTop: '1px solid var(--border, #2a2f36)' }}>
              <div><SymLink sym={r.ticker} onPickSymbol={onPickSymbol}>{r.ticker}</SymLink> {r.main}</div>
              <div style={sub}>{r.risk}</div>
              {r.facts ? <div style={sub}>{r.facts}</div> : null}
            </li>
          ))}
          {st.data?.count > rows.length ? <li style={sub}>{st.data.count - rows.length} more at a trigger</li> : null}
        </ul>
      ) : <div style={sub} data-testid="chart-iq-setups-none">{mine ? 'None of your names is at a trigger.' : 'No name is at a trigger.'}</div>}
    </div>
  )
}

export default function ChartIqTonight({ onPickSymbol = null }) {
  const [open, setOpen] = useWidgetChoice('chartIq.tonightOpen', false)
  return (
    <div data-testid="chart-iq-tonight" style={{ borderTop: '1px solid var(--border, #2a2f36)', margin: '4px 0', paddingTop: 4 }}>
      <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} data-testid="chart-iq-tonight-toggle"
        style={{ background: 'none', border: 0, padding: '2px 4px', minHeight: 24, color: 'inherit', cursor: 'pointer', fontSize: 11 }}>
        {open ? '▾' : '▸'} Tonight: what changed · at a trigger
      </button>
      {open ? <TonightBody onPickSymbol={onPickSymbol} /> : null}
    </div>
  )
}
