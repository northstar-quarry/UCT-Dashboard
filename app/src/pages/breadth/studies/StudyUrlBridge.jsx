/**
 * `?study=` ⇄ the Charts tab's active study.
 *
 * ⛔ A COMPONENT, NOT A HOOK, ON PURPOSE. `useSearchParams` throws outside a Router, and
 * `BreadthCharts` is rendered bare by several rails (the flag-off golden among them). The
 * caller mounts this only when `useInRouterContext()` says a router is there — a
 * conditionally RENDERED child is legal where a conditionally CALLED hook is not.
 *
 * Read once on mount (an entry condition, like the Views link — see
 * `useBreadthUrlState.js`), then every change is written back as a MERGE with
 * `replace: true`, so no other key on the Breadth page is touched and no history entry
 * is added. `null` deletes the param.
 */
import { useEffect, useRef } from 'react'
import { useSearchParams } from 'react-router-dom'
import { mergeParams } from '../../calendar/useEarningsModalRoute'
import { STUDY_PARAM, parseStudy } from './studies'

export default function StudyUrlBridge({ study, onInitial }) {
  const [params, setParams] = useSearchParams()
  const read = useRef(false)

  useEffect(() => {
    if (read.current) return
    read.current = true
    const fromLink = parseStudy(params.get(STUDY_PARAM))
    if (fromLink) onInitial(fromLink)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- read ONCE, on mount
  }, [])

  // Written only when the study CHANGES — never on mount, which would erase a link's
  // `?study=` before the initial value above has been applied (and StrictMode's
  // double-run of mount effects would do exactly that).
  const lastWritten = useRef(study ?? null)
  useEffect(() => {
    const next = study ?? null
    if (next === lastWritten.current) return
    lastWritten.current = next
    if ((params.get(STUDY_PARAM) ?? null) === next) return
    setParams(prev => mergeParams(prev, { [STUDY_PARAM]: next }), { replace: true })
  }, [study, params, setParams])

  return null
}
