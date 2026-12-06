/**
 * One Study, mounted in the Charts tab in place of the metric chart.
 *
 * ⭐ A THIN ADAPTER, NOT A SECOND IMPLEMENTATION. The lenses themselves are the Views
 * tab's own components (`views/viewRegistry.js`), fed the same props `BreadthViews.jsx`
 * builds for them: newest-first, forward-filled rows; a cursor (`rowIdx`); `onSeek` /
 * `canSeek` resolved through the SAME `views/seek.js` resolver; and the style's default
 * options from `viewMetricConfig`. The heat ribbon is a "board" lens, so it also gets its
 * default visible metric set.
 *
 * The rows come from `/api/breadth-monitor?days=N` — the endpoint the Views tab reads —
 * sized from the Charts range (`studies.studySessions`). The live intraday row, when the
 * Charts tab has one, sits on top exactly as it does on Views.
 */
import { useCallback, useMemo, useState } from 'react'
import useSWR from 'swr'
import jsonFetcher from '../../../utils/jsonFetcher'
import { VIEW_COMPONENTS } from '../views/viewRegistry'
import { optionDefaults, resolveDefaultVisible } from '../views/viewMetricConfig'
import { buildDateIndex, resolveSeekIndex } from '../views/seek'
import { HM_METRICS } from '../heatmapMetrics'
import { describeLoadError, shouldRetryLoad } from '../chartLoadError'
import { Card, sig } from '../signature/sigKit'
import { fmtDay } from '../signature/sigFormat'
import { studyById, studySessions, studyUrl, prepareRows, SIG_LENS_PALETTE } from './studies'
import styles from './Studies.module.css'

export default function StudyPanel({ studyId, calendarDays = 90, end = null, liveRow = null }) {
  const study = studyById(studyId)
  const url = study ? studyUrl(studyId, { calendarDays, end }) : null
  const { data, error, isLoading, mutate } = useSWR(url, jsonFetcher, {
    keepPreviousData: true,
    revalidateOnFocus: false,
    shouldRetryOnError: shouldRetryLoad,
  })

  const rows = useMemo(
    () => prepareRows(data?.rows, end ? null : liveRow),
    [data, liveRow, end],
  )

  // The cursor, newest = 0, the same convention every lens is written against.
  const [cursor, setCursor] = useState(0)
  const rowIdx = Math.min(cursor, Math.max(0, rows.length - 1))
  const dateIndex = useMemo(() => buildDateIndex(rows), [rows])
  const canSeek = useCallback(
    target => resolveSeekIndex(target, dateIndex, rows.length) != null,
    [dateIndex, rows.length],
  )
  const onSeek = useCallback((target) => {
    const idx = resolveSeekIndex(target, dateIndex, rows.length)
    if (idx == null) return false
    setCursor(idx)
    return true
  }, [dateIndex, rows.length])

  // Board lenses (the ribbon) draw a metric set: the style's own default, resolved in
  // render (HM_METRICS is not safe to read at module scope — see BreadthViews).
  const metrics = useMemo(() => {
    if (studyId !== 'ribbon') return []
    const all = HM_METRICS.filter(m => !m.isHeader)
    const keys = resolveDefaultVisible('ribbon', all)
    return all.filter(m => keys.has(m.key))
  }, [studyId])
  // UCT Signature palette: up / down / a neutral middle — no gold or amber cells.
  const options = useMemo(() => ({ ...optionDefaults(studyId), palette: SIG_LENS_PALETTE }), [studyId])

  if (!study) return null
  const Lens = VIEW_COMPONENTS[studyId]
  const currentRow = rows[rowIdx] ?? null
  const prevRow = rows[rowIdx + 3]
  const loadError = error && !data ? describeLoadError(error) : null
  // The ribbon is capped (see studies.js); say so whenever the range asked for more.
  const capped = studyId === 'ribbon'
    && studySessions('ribbon', calendarDays) < studySessions('divergence', calendarDays)
  // The clock plots a fixed trail, not the window: say what is drawn.
  const shown = studyId === 'clock'
    ? `latest ${Math.max(0, Math.min(Number(options.trail ?? 30), rows.length - Number(options.rocWindow ?? 20)))} sessions`
    : `${rows.length.toLocaleString('en-US')} sessions`

  return (
    <Card
      title={study.label}
      meta={currentRow ? (
        <span data-testid="study-as-of">
          {currentRow._live ? 'Live, provisional' : `As of ${fmtDay(String(currentRow.date))}`}
          {' · '}{shown}
          {capped ? ` (capped at ${studySessions(studyId, calendarDays).toLocaleString('en-US')})` : ''}
        </span>
      ) : null}
      right={rowIdx > 0 ? (
        <button type="button" className={sig.btn} onClick={() => setCursor(0)}>Latest</button>
      ) : null}
      className={styles.panel}
      data-testid={`study-panel-${studyId}`}
      aria-label={study.label}
    >
      <div className={`${styles.body} ${styles[`body_${studyId}`] ?? ''}`}>
        {loadError && (
          <div className={styles.problem} role="alert" data-testid="study-error">
            <p className={styles.problemTitle}>{loadError.title}</p>
            <p className={styles.problemBody}>{loadError.body}</p>
            {loadError.action.retry && (
              <button type="button" className={sig.btn} onClick={() => mutate()}>
                {loadError.action.label}
              </button>
            )}
          </div>
        )}
        {!loadError && isLoading && !rows.length && (
          <p role="status" className={styles.placeholder}>Loading breadth history…</p>
        )}
        {!loadError && !isLoading && data && !rows.length && (
          <p role="status" className={styles.placeholder}>No sessions in this range.</p>
        )}
        {rows.length > 0 && Lens && (
          <Lens
            rows={rows}
            currentRow={currentRow}
            prevRow={prevRow}
            rowIdx={rowIdx}
            metrics={metrics}
            onSeek={onSeek}
            canSeek={canSeek}
            options={options}
          />
        )}
      </div>
    </Card>
  )
}
