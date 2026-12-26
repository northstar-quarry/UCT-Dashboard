// app/src/components/CompareSymbolSearch.jsx -- THE "+ Compare" door.
//
// Every surface that offers "compare this ticker with another" renders this, never a bare
// `<SymbolSearch displayLabel="+ Compare">`. SymbolSearch's default accessible name
// ("QQQ -- click to search a different ticker") describes retargeting the chart and omits the
// visible word, so a screen reader announced the wrong action and a voice-control user could
// not say "Compare" (WCAG 2.5.3). The visible label and the name live here ONCE.
//
// Rail: `CompareSymbolSearch.test.jsx` scans app/src and goes red on a "+ Compare"
// SymbolSearch rendered anywhere else.
import { forwardRef } from 'react'
import SymbolSearch from './chart/SymbolSearch'
import { COMPARE_LABEL, compareAriaLabel } from './compareLabel'

export { COMPARE_LABEL, compareAriaLabel }

// (the ref is SymbolSearch's own handle, `openWith`: the lazy door opens it for a press made before it loaded)
const CompareSymbolSearch = forwardRef(function CompareSymbolSearch({ sym, onSymbolChange, overMenu = false, boundsRef = null }, ref) {
  return (
    <SymbolSearch
      ref={ref}
      sym={sym}
      displayLabel={COMPARE_LABEL}
      ariaLabel={compareAriaLabel(sym)}
      onSymbolChange={onSymbolChange}
      overMenu={overMenu}
      boundsRef={boundsRef}
    />
  )
})
export default CompareSymbolSearch
