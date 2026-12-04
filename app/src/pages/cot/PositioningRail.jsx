// app/src/pages/cot/PositioningRail.jsx
//
// The right-hand "Positioning" card on the COT view: a table of every trader
// group for ONE report week plus the read of what it means — signals,
// a written weekly read (latest report only; grounded + cached server-side),
// the price check (positioning vs price), precedents (what happened the
// last times this setup showed up), and what to watch.
// UCT Signature (2026-11-30): ONE card, sections split by hairlines, no boxes inside.
//
// It tracks the chart's hover through an imperative handle — `setIndex(i)`
// (absolute index into `rows`, null = latest). The parent calls it from a
// Chart.js onHover; state lives HERE so a mousemove re-renders this rail and
// nothing else. The four Chart.js instances in the parent must never re-render
// on hover (see CotData.jsx), which is why this is not a prop.
//
// No lookahead: everything shown for a scrubbed past week is computed from
// history up to that week only (the analog module enforces it for forward
// returns; the index windows end at the week by construction).
import { forwardRef, useImperativeHandle, useState, useMemo, useEffect } from 'react'
import styles from './PositioningRail.module.css'
import { sig } from '../breadth/signature/sigKit'
import { fmtDay } from '../breadth/signature/sigFormat'
import { GROUPS } from './cotRead'
import { HORIZONS } from './cotAnalogs'
import { composeWeek } from './cotCompose'
import { useCotNarrative } from './useCotNarrative'
import { useCotNarrativeArchive } from './useCotNarrativeArchive'
import { useIsPhone } from '../../hooks/useBreakpoint'
import Provenance from '../../components/provenance/Provenance'
import useCotPalette from './useCotPalette'
import { fmtNum, fmtSignedCompact, fmtPct, sentenceCase } from './cotFormat'
import SaveToNotebookButton from '../journal-2-0/components/SaveToNotebookButton'
import { buildCotCapture } from './cotNotebookCapture'

// Colour by meaning only: bull = up ink, bear = down ink, neutral = white.
const TONE_CLASS  = { bull: sig.up, bear: sig.down, neutral: '' }
const FACT_CLASS  = { bull: 'dotUp', bear: 'dotDown', neutral: 'dotFlat' }
const CHECK_CLASS = { bull: 'dotUp', bear: 'dotDown', caution: 'dotFlat', info: 'dotInfo' }

// "via USO (ETF proxy — roll drag)" → "ETF proxy — roll drag"; "via SPY" → "".
const proxyExtra = proxy => (proxy?.note || '').replace(/^via\s+\S+\s*/, '').replace(/^\(|\)$/g, '').trim()
const signedPct = v => (v == null ? '—' : `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(1)}%`)
const signCls = v => (v == null || v === 0 ? '' : v > 0 ? sig.up : sig.down)

function Meter({ index }) {
  const pct = index == null ? null : Math.max(0, Math.min(100, index))
  return (
    <span className={styles.meterCell}>
      <span className={styles.meterTrack} aria-hidden="true">
        {pct != null && (
          <>
            <span className={styles.meterFill} style={{ width: `${pct}%` }} />
            <span className={styles.meterMark} style={{ left: `${pct}%` }} />
          </>
        )}
      </span>
      <span className={styles.meterNum}>{pct == null ? '—' : Math.round(pct)}</span>
    </span>
  )
}

function Row({ color, label, net, wow, pctOi, index }) {
  const dir = wow == null || wow === 0 ? null : wow > 0 ? 'up' : 'down'
  return (
    <tr>
      <td>
        <span className={styles.cellLabel}>
          <span className={styles.dot} style={{ background: color }} />
          <span>{label}</span>
        </span>
      </td>
      <td className={sig.num}>{fmtNum(net)}</td>
      <td className={`${sig.num} ${dir === 'up' ? sig.up : dir === 'down' ? sig.down : sig.muted}`}>
        {fmtSignedCompact(wow)}
      </td>
      <td className={sig.num}>{fmtPct(pctOi)}</td>
      <td className={sig.num}><Meter index={index} /></td>
    </tr>
  )
}

function Points({ points }) {
  const SERIES_COLORS = useCotPalette().series
  return (
    <ul className={styles.points}>
      {points.map(p => (
        <li key={p.key} className={styles.point}>
          <span
            className={styles.pointDot}
            style={{ background: p.key === 'oi' ? SERIES_COLORS.openInterest : SERIES_COLORS[p.key] }}
          />
          <span>{p.text}</span>
        </li>
      ))}
    </ul>
  )
}

function Precedents({ analogs, proxy, symbol }) {
  if (!analogs) return null
  const { n, episodes, stats, reason, direction, matchedOn } = analogs
  const verb = direction === 'bear' ? 'lower' : direction === 'bull' ? 'higher' : 'up'
  const firstYear = episodes.length ? episodes[0].date.slice(0, 4) : null
  const dates = episodes.slice(-8)

  let empty = null
  if (reason === 'neutral') empty = 'No extreme to compare against — precedents appear once a group reaches the edge of its three-year range.'
  else if (n === 0) empty = 'This is the first time in the available history that both groups have sat where they sit now.'
  else if (reason === 'no-price') empty = `No liquid price proxy for ${symbol}, so only the dates of prior episodes are shown.`
  else if (reason === 'too-few') empty = `Only ${n} prior episode${n === 1 ? '' : 's'} — a pattern, not a sample. Shown for context, not for odds.`

  return (
    <>
      {firstYear && !empty && (
        <p className={styles.sub}>
          {n} prior episode{n === 1 ? '' : 's'} since {firstYear} · what {proxy?.ticker || 'price'} did next{proxyExtra(proxy) ? ` (${proxyExtra(proxy)})` : ''}
          {matchedOn === 'commercials' && ' · matched on the hedgers’ zone alone — the exact pairing with the trend money is rarer'}
        </p>
      )}
      {empty && <p className={styles.text}>{empty}</p>}
      {!empty && (
        <table className={`${sig.table} ${styles.railTable}`} aria-label="Precedents">
          <thead>
            <tr>
              <th scope="col">After</th>
              <th scope="col">Went {verb}</th>
              <th scope="col" className={sig.num}>Median</th>
              <th scope="col" className={sig.num}>Worst</th>
            </tr>
          </thead>
          <tbody>
            {HORIZONS.map(h => {
              const s = stats[h] || {}
              const worst = direction === 'bear' ? s.best : s.worst
              return (
                <tr key={h}>
                  <td>{h} wks</td>
                  <td>{!s.n ? '—' : s.hits == null ? `${s.n} case${s.n === 1 ? '' : 's'}` : `${verb} ${s.hits} of ${s.n}`}</td>
                  <td className={`${sig.num} ${s.n ? signCls(s.median) : ''}`}>{s.n ? signedPct(s.median) : '—'}</td>
                  <td className={`${sig.num} ${s.n ? signCls(worst) : ''}`}>{s.n ? signedPct(worst) : '—'}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      )}
      {dates.length > 0 && (
        <p className={styles.sub}>
          <span>Recent episodes, 13 weeks later: </span>
          {dates.map((e, i) => {
            const v = e.fwd?.[13]
            return (
              <span key={e.idx} title={v == null ? 'no 13-week outcome yet' : `13 wks later: ${signedPct(v)}`}>
                {i > 0 ? ' · ' : ''}{fmtDay(e.date)}
                {v != null && <span className={signCls(v)}> {signedPct(v)}</span>}
              </span>
            )
          })}
          {episodes.length > dates.length && <span> · +{episodes.length - dates.length} more</span>}
        </p>
      )}
    </>
  )
}

/** A rail section that folds on a phone (open on wider screens). */
function Fold({ title, open, children }) {
  return (
    <details className={`${styles.sec} ${styles.fold}`} open={open}>
      <summary className={styles.secLabel}>{title}</summary>
      <div className={styles.secBody}>{children}</div>
    </details>
  )
}

const PositioningRail = forwardRef(function PositioningRail(
  { rows, symbol, name, bars = null, priceAligned = null, proxy = null,
    // Discord /cot render: a string (even '') means the logged-out render page, which
    // reads the stored written read through its token door and shows no save button.
    renderToken = null, onNarrativeStatus = null },
  ref,
) {
  // Swatch inks follow the member's theme (cot/useCotPalette.js).
  const SERIES_COLORS = useCotPalette().series
  const [idx, setIdx] = useState(null)
  useImperativeHandle(ref, () => ({ setIndex: i => setIdx(i) }), [])

  // New rows (a new symbol) → snap back to the latest report. This is React's
  // "adjust state when a prop changes" idiom: the reset happens during render,
  // before children see the stale selection, with no effect and no extra pass.
  const [seenRows, setSeenRows] = useState(rows)
  if (seenRows !== rows) {
    setSeenRows(rows)
    setIdx(null)
  }

  const n = rows?.length || 0
  const absIdx = idx == null || idx >= n ? n - 1 : idx
  const isLatest = n > 0 && absIdx === n - 1

  // ONE composition — the same `composeWeek` the Friday pre-warm runs in Node.
  // Per-week snapshot memo shared by every analog search over the same rows.
  const snapCache = useMemo(() => ({ rows, arr: [] }), [rows]).arr
  const week = useMemo(
    () => (n ? composeWeek(rows, absIdx, { symbol, name, bars, priceAligned, proxy, snapshots: snapCache }) : null),
    [rows, absIdx, n, symbol, name, bars, priceAligned, proxy, snapCache],
  )
  const snap = week?.snap ?? null
  const read = week?.read ?? null
  const analogs = week?.analogs ?? null
  const divergences = week?.divergences ?? []

  // The written read is generated (and cached server-side) for the LATEST
  // report only. Scrubbed weeks show the read that was written for them at the
  // time (the archive), else the templated read.
  const facts = isLatest ? (week?.facts ?? null) : null
  const narrative = useCotNarrative({ symbol, name, reportDate: snap?.date, facts, enabled: !!facts, renderToken })
  const archive = useCotNarrativeArchive(renderToken != null ? null : symbol)
  useEffect(() => { onNarrativeStatus?.(narrative.status) }, [narrative.status, onNarrativeStatus])
  const isPhone = useIsPhone()

  if (!snap || !read) return null
  const g = snap.groups
  const signals = read.signals || []
  const archived = !isLatest ? archive[snap.date] || null : null
  const narrativeText = isLatest ? (narrative.status === 'ok' ? narrative.text : null) : archived
  const showNarrative = !!narrativeText
  const narrativeLoading = isLatest && narrative.status === 'loading'

  return (
    <aside className={`${sig.card} ${styles.rail}`} aria-label="COT positioning">

      {/* Which week */}
      <div className={styles.head}>
        <h3 className={sig.cardTitle}>Positioning</h3>
        <span className={`${styles.when} ${isLatest ? '' : styles.whenScrub}`}>
          <span>{isLatest ? 'Latest report' : 'Week of'}</span>
          <span aria-hidden="true"> · </span>
          <span className={styles.whenDate}>{fmtDay(snap.date)}</span>
        </span>
        {/* G-040 ruling 2: freeze THIS week, as shown — the one the rail is on. */}
        {renderToken == null && (
          <span className={styles.save}>
            <SaveToNotebookButton widgetId="cot" label={`${symbol} COT positioning`}
              ariaLabel={`Save ${symbol} COT positioning for the week of ${fmtDay(snap.date)} to Notebook`}
              buildCapture={() => buildCotCapture({ symbol, name, snap, read })} />
          </span>
        )}
      </div>

      {/* Bias + crowding: label left, value right */}
      <div className={`${styles.sec} ${sig.rows}`}>
        <div className={sig.row}>
          <span className={styles.rowLabel}>
            Contrarian bias
            <span className={styles.rowSub}>
              {read.bias.strength ? `${read.bias.strength} signal · 3Y index` : 'no group at an extreme'}
            </span>
          </span>
          <span className={`${sig.rowValue} ${TONE_CLASS[read.bias.tone] || ''}`}>{sentenceCase(read.bias.label)}</span>
        </div>
        <div className={sig.row}>
          <span className={styles.rowLabel}>
            Crowding
            <span className={styles.rowSub}>large specs · 3Y index {read.crowding.index}</span>
          </span>
          <span className={`${sig.rowValue} ${TONE_CLASS[read.crowding.tone] || ''}`}>{sentenceCase(read.crowding.label)}</span>
        </div>
      </div>

      {/* The table */}
      <div className={styles.sec}>
        <table className={`${sig.table} ${styles.railTable}`} role="table" aria-label="Net positioning by trader group">
          <thead>
            <tr>
              <th scope="col">Group</th>
              <th scope="col" className={sig.num}>Net</th>
              <th scope="col" className={sig.num}>WoW</th>
              <th scope="col" className={sig.num}>% OI</th>
              <th scope="col" className={sig.num} title="Where this week sits inside the group's own 3-year range (0 = max short, 100 = max long)">3Y index</th>
            </tr>
          </thead>
          <tbody>
            {GROUPS.map(def => (
              <Row
                key={def.key}
                color={SERIES_COLORS[def.key]}
                label={sentenceCase(def.short)}
                net={g[def.key].net}
                wow={g[def.key].wow}
                pctOi={g[def.key].pctOi}
                index={g[def.key].index}
              />
            ))}
            <Row
              color={SERIES_COLORS.openInterest}
              label="Open interest"
              net={snap.oi.value}
              wow={snap.oi.wow}
              pctOi={null}
              index={snap.oi.index}
            />
          </tbody>
        </table>
      </div>

      {/* Signals: plain lines with a small dot */}
      {signals.length > 0 && (
        <ul className={`${styles.sec} ${styles.facts}`} aria-label="Positioning signals">
          {signals.map(s => (
            <li key={s.key} className={styles.fact} title={s.text}>
              <span className={`${styles.factDot} ${styles[FACT_CLASS[s.tone]] || styles.dotFlat}`} />
              <span>{sentenceCase(s.label)}</span>
            </li>
          ))}
        </ul>
      )}

      {/* The read */}
      <div className={styles.sec}>
        <div className={styles.secLabel}>
          {narrativeLoading || (showNarrative && isLatest) ? "This week's read" : showNarrative ? 'The read that week' : 'What this means'}
        </div>
        <div className={styles.secBody}>
          <div className={styles.headline}>{read.headline}</div>
          {narrativeLoading && (
            <div className={styles.narrativeSkeleton} aria-label="Writing this week's read">
              <span /><span /><span /><span /><span />
            </div>
          )}
          {showNarrative && (
            <>
              <div className={styles.narrative}>
                {narrativeText.split(/\n\s*\n/).map((p, i) => <p key={i}>{p.trim()}</p>)}
              </div>
              {/* TERM-050: the read names what it was written from, through S8's
                  <Provenance>. No `timestamp`: the report date is the week the
                  positions were held, not an observed-at time. */}
              <div className={styles.narrativeMeta} data-testid="cot-read-source">
                <Provenance
                  value="Written from this week's positioning figures"
                  provenance={{ sourceActivity: `CFTC Commitments of Traders · report dated ${fmtDay(snap.date)} · the figures in this rail` }}
                />
              </div>
              <details className={styles.details}>
                <summary>Group by group</summary>
                <Points points={read.points} />
              </details>
            </>
          )}
          {!showNarrative && !narrativeLoading && <Points points={read.points} />}
        </div>
      </div>

      {/* Price check */}
      {divergences.length > 0 && (
        <Fold title="Price check" open={!isPhone}>
          {proxy && <p className={styles.sub}>{proxy.note}</p>}
          {divergences.map(d => (
            <div key={d.key} className={styles.checkItem}>
              <span className={`${styles.factDot} ${styles[CHECK_CLASS[d.tone]] || styles.dotFlat}`} />
              <span>
                <span className={styles.checkLabel}>{d.label}</span>
                {d.text}
              </span>
            </div>
          ))}
        </Fold>
      )}

      {/* Precedents */}
      {analogs && (
        <Fold title="Precedents" open={!isPhone}>
          <Precedents analogs={analogs} proxy={proxy} symbol={symbol} />
        </Fold>
      )}

      {/* Action */}
      <div className={styles.sec}>
        <div className={styles.secLabel}>What to watch</div>
        <p className={`${styles.text} ${styles.secBody}`}>{read.watch}</p>
      </div>

      {(read.classNote || read.caveat || read.note) && (
        <div className={`${styles.sec} ${styles.notes}`}>
          {read.classNote && <p className={sig.hint}>{read.classNote}</p>}
          {read.caveat && <p className={sig.hint}>{read.caveat}</p>}
          {read.note   && <p className={sig.hint}>{read.note}</p>}
        </div>
      )}

    </aside>
  )
})

export default PositioningRail
