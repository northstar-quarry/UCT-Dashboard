// "Research": one button and one short list, for the symbol a page or a panel is about. Compare opens the ticker search
// itself, at once. `from` and `fromId` name where the member came from, so the research page can offer the way back.
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import CompareSymbolSearch from '../../../components/CompareSymbolSearchLazy'
import { withResearchReturnParam } from '../../../lib/journal-2-0'
import MenuButton from '../board/MenuButton'

export default function ResearchMenu({ symbol, from, fromId, className, children = null }) {
  const navigate = useNavigate()
  const [asked, setAsked] = useState(0)
  if (!symbol) return null
  const go = path => navigate(withResearchReturnParam(path, from, fromId))
  return (
    <>
      <MenuButton label="Research" title={`Research ${symbol}`} icon="book" size={14} testId="research-menu" className={className} items={[
        { label: 'Full research', icon: 'book', run: () => go(`/research/${symbol}`) },
        { label: 'Ask the UCT Agent', name: `Ask the UCT Agent about ${symbol}`, icon: 'sparkle', run: () => go(`/research/${symbol}?section=ai`) },
        { label: `Compare ${symbol} with…`, icon: 'columns', run: () => setAsked(n => n + 1) },
      ]}>{children}</MenuButton>
      {asked > 0 && (
        <span hidden>
          <CompareSymbolSearch key={asked} sym={symbol} openAtOnce overMenu
            onSymbolChange={other => go(`/research/${symbol}/compare/${other.toUpperCase()}`)} />
        </span>
      )}
    </>
  )
}
