/**
 * InsightsHub — the Insights page under its filters: a list of sections at the left, and the one that is open on one card
 * beside it. Where there is no room for the list (a phone, a narrow card on a board) it is one menu above the section.
 *
 *   - Only the open section is mounted, so the charts and requests of the others cost nothing.
 *   - The open section is in the address (`?ins=<key>`), so it survives a reload and can be shared. The write changes `ins`
 *     only: `j2tab` and every `sc_*` filter stay as they are, and it adds nothing to the browser's history.
 *   - A section whose switch is off for this member is not in the list.
 *   - A section that cannot be drawn says so in words; the list and the other sections stand.
 */
import { Component, Suspense, useCallback } from 'react'
import { useSearchParams } from 'react-router-dom'
import ChoiceMenu from '../../../../components/chart/ChoiceMenu'
import Waiting from '../../board/Waiting'
import { useFeatureFlag } from '../../featureFlags'
import useJ2SelectedAccount from '../../hooks/useJ2SelectedAccount'
import { planGradingEnabled } from '../../hooks/usePlanGrade'
import useScope from '../../hooks/useScope'
import { lazyLeaf } from '../../lib/lazyChunk'
import { tier3Enabled } from '../../lib/tier3Flag'
import AnalyticsSection from '../analytics/AnalyticsSection'
import { Nothing } from '../analytics/parts'
import p from '../analytics/parts.module.css'
import RiskExitsSection from '../analytics/RiskExitsSection'
import MetricsDashboard from '../metrics/MetricsDashboard'
import DisciplineRecord from './DisciplineRecord'
import EdgeScoreCard from './EdgeScoreCard'
import PlaybookSection from './PlaybookSection'
import PsychologySection from './PsychologySection'
import RegimeSection from './RegimeSection'
import VerdictScorecard from './VerdictScorecard'
import styles from './InsightsHub.module.css'

// Its own chunk, so the page opens without it. It is keyed by the account: a tag accepted for one account is never hidden
// in another.
const ChecklistFromWinners = lazyLeaf(() => import('./ChecklistFromWinners'))
const DEFAULT_SECTION = 'playbook'

export default function InsightsHub({ analytics }) {
  const [searchParams, setSearchParams] = useSearchParams()
  const { apiParams } = useScope()
  const { accountId } = useJ2SelectedAccount()
  // Per-browser switches: window.__uctJ2Feature('regime' | 'psychology' | 'verdictScore', false).
  const regimeOn = useFeatureFlag('regime')
  const psychologyOn = useFeatureFlag('psychology')
  const verdictsOn = useFeatureFlag('verdictScore')

  const sections = [
    { key: 'playbook', label: 'Playbook', draw: () => <PlaybookSection analytics={analytics} /> },
    { key: 'analytics', label: 'Analytics', draw: () => <AnalyticsSection analytics={analytics} /> },
    { key: 'metrics', label: 'My metrics', draw: () => <MetricsDashboard apiParams={apiParams} /> },
    { key: 'exit', label: 'Exits and risk', draw: () => <RiskExitsSection data={analytics?.exitQuality} risk={analytics?.risk} rFrom={analytics?.rSources} /> },
    { key: 'edge', label: 'Edge score', draw: () => <EdgeScoreCard edge={analytics?.edgeScore} tradeCount={analytics?.tradeCount} /> },
    psychologyOn && { key: 'psychology', label: 'Psychology', draw: () => <PsychologySection analytics={analytics} accountId={accountId} /> },
    planGradingEnabled() && { key: 'discipline', label: 'Discipline', draw: () => <DisciplineRecord accountId={accountId} /> },
    regimeOn && { key: 'regime', label: 'Market backdrop', draw: () => <RegimeSection analytics={analytics} /> },
    verdictsOn && { key: 'coach', label: 'Compass verdicts', draw: () => <VerdictScorecard accountId={accountId} apiParams={apiParams} /> },
    tier3Enabled() && { key: 'winners', label: 'Checklist from my winners', draw: () => <ChecklistFromWinners key={accountId || 'all'} accountId={accountId} /> },
  ].filter(Boolean)
  const open = sections.find((s) => s.key === searchParams.get('ins')) || sections.find((s) => s.key === DEFAULT_SECTION)

  const select = useCallback((key) => {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev)
      next.set('ins', key)
      return next
    }, { replace: true })
  }, [setSearchParams])

  return (
    <div className={styles.hub}>
      <div className={styles.frame}>
        <nav className={styles.list} aria-label="Insights sections">
          {sections.map((s) => (
            <button key={s.key} type="button" className={styles.item} aria-current={s === open ? 'page' : undefined} onClick={() => select(s.key)}>{s.label}</button>
          ))}
        </nav>
        <div className={styles.pick}>
          <ChoiceMenu ariaLabel="Insights section" value={open.key} options={sections.map((s) => ({ value: s.key, label: s.label }))} onChange={select} />
        </div>
        <div className={styles.body} data-section={open.key}>
          <SectionBoundary key={open.key}>
            <Suspense fallback={<Waiting kind="part" />}>{open.draw()}</Suspense>
          </SectionBoundary>
        </div>
      </div>
    </div>
  )
}

export const SECTION_FAILED_TEXT = "This section couldn't load."

class SectionBoundary extends Component {
  constructor(props) { super(props); this.state = { failed: false } }
  static getDerivedStateFromError() { return { failed: true } }
  render() {
    if (!this.state.failed) return this.props.children
    return <Nothing role="alert" action={<button type="button" className={p.btn} onClick={() => window.location.reload()}>Reload the page</button>}>{SECTION_FAILED_TEXT}</Nothing>
  }
}
