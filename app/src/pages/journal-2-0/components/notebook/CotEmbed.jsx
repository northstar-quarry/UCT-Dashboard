import { useMemo } from 'react'
import { COT_CAPTURE_GROUPS } from '../../../../widgets/registry'
import { fmtNum, fmtSignedCompact } from '../../../cot/cotFormat'
import { embedAutoCaption } from '../../lib/widgetEmbedCore'
import useCardMenu from '../../lib/cardMenu'
import { etDateTime, isoDayText } from './captureStamp'
import useGoTo from './useGoTo'
import styles from './InternalCaptureEmbed.module.css'

/**
 * G-040 ruling 2 — the COT capture's journal renderer.
 *
 * ⛔⛔ A FROZEN SNAPSHOT OF ONE MARKET AT ONE REPORT WEEK. IT NEVER RE-FETCHES.
 * The CFTC revises its data, so `/api/cot/{symbol}` can later disagree with the
 * figures the member saw; the note keeps what they saw. Every number below is read
 * from `attrs.params` — net, week-over-week change and 3-year COT Index for each
 * trader group, open interest, and the rail's two verdicts as shown. This file
 * makes NO request; `CotEmbed.test.jsx` proves a live answer is never asked for.
 *
 * ⭐ `latestRow`, in the card's menu, is the one way to today's positioning, and it opens
 * the COT tab on that market — a different week, never a refresh of this card.
 */

// The rail's own short labels (pages/cot/cotRead.js GROUPS `short`).
const GROUP_LABEL = { commercials: 'Commercials', largeSpecs: 'Large specs', smallSpecs: 'Small specs' }
export const latestRow = (market) => `Open the latest COT report for ${market}`

const indexText = (v) => (Number.isFinite(v) ? String(Math.round(v)) : '—')

/** The COT tab, opened on one market. */
export function cotHref(market) {
  if (typeof market !== 'string' || !/^[A-Za-z0-9]{1,6}$/.test(market)) return null
  return `/breadth?tab=cot&cot=${encodeURIComponent(market)}`
}

export default function CotEmbed({ attrs, height = 320 }) {
  const p = attrs?.params || {}
  const groups = p.groups && typeof p.groups === 'object' ? p.groups : {}
  const oi = p.openInterest && typeof p.openInterest === 'object' ? p.openInterest : null
  const week = isoDayText(p.reportDate)
  const captured = etDateTime(attrs?.capturedAt)
  const href = cotHref(p.market)
  const goTo = useGoTo()
  // eslint-disable-next-line react-hooks/exhaustive-deps -- a card's captured market never changes
  useCardMenu(useMemo(() => (href ? [{ label: latestRow(p.market), icon: 'chart', run: () => goTo(href) }] : null), [href]))

  return (
    <div style={{ height }} role="figure" aria-label={embedAutoCaption(attrs)} data-testid="cot-embed">
      <div className={styles.root}>
        <div className={styles.head}>
          <span className={styles.title}>{p.marketName ? `${p.marketName} (${p.market})` : p.market}</span>
          <span className={styles.sub} data-testid="cot-embed-week" title={captured ? `Saved ${captured}` : undefined}>
            COT, {week ? `week of ${week}` : 'week not recorded'}
          </span>
        </div>
        {(p.bias?.label || p.crowding?.label) && (
          <dl className={styles.dl}>
            {p.bias?.label && (<>
              <dt>Contrarian bias</dt>
              <dd><span data-testid="cot-embed-bias">{p.bias.label}</span>, {p.bias.strength ? `${p.bias.strength} signal` : 'no group at an extreme'}</dd>
            </>)}
            {p.crowding?.label && (<>
              <dt>Crowding</dt>
              <dd><span data-testid="cot-embed-crowding">{p.crowding.label}</span>, large specs at {indexText(p.crowding.index)} of 100</dd>
            </>)}
          </dl>
        )}
        <div className={styles.tableWrap}>
          <table className={styles.table} aria-label="Net positioning by trader group, as captured">
            <thead>
              <tr>
                <th scope="col">Group</th>
                <th scope="col">Net</th>
                <th scope="col">Week change</th>
                <th scope="col">3-year index</th>
              </tr>
            </thead>
            <tbody>
              {COT_CAPTURE_GROUPS.map((k) => {
                const g = groups[k] || {}
                return (
                  <tr key={k} data-testid={`cot-embed-${k}`}>
                    <td>{GROUP_LABEL[k]}</td>
                    <td>{fmtNum(g.net) || '—'}</td>
                    <td>{fmtSignedCompact(g.wow)}</td>
                    <td>{indexText(g.index)}</td>
                  </tr>
                )
              })}
              {oi && (
                <tr data-testid="cot-embed-oi">
                  <td>Open interest</td>
                  <td>{fmtNum(oi.value) || '—'}</td>
                  <td>{fmtSignedCompact(oi.wow)}</td>
                  <td>{indexText(oi.index)}</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}
