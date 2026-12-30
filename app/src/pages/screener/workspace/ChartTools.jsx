// The windows of Compare Symbols and Custom-Period Sort, as /charts draws them (useChartTools.js holds what is open).
import CompareSymbolsPanel from '../../charts/CompareSymbolsPanel'
import PeriodSortConfig from '../../charts/PeriodSortConfig'
import PeriodSortPanel from '../../charts/PeriodSortPanel'

/** `lists`: the lists here that can be ranked, [{ id, name }]. `hosts`: the widgets a ranking can be a tab of. */
export default function ChartTools({ tools, charts, activeChart, lists, hosts, color, onDock, onTab }) {
  const { comparing, span, ranking, close } = tools
  const { only = null, name = null, ...opts } = ranking || {}
  return <>
    {comparing && <CompareSymbolsPanel chartApiById={charts} activeChartRef={activeChart} initialIntent={comparing.intent} onClose={() => close('comparing')} />}
    {span && <PeriodSortConfig sel={span} lists={lists} onCancel={() => close('span')} onSort={tools.sort} />}
    {ranking && (
      // One list's ranking stays a window: a widget would go on showing the stocks the list had today.
      <PeriodSortPanel key={`${opts.start}-${opts.end}-${opts.group}-${name}`} start={opts.start} end={opts.end} group={opts.group} symbolsFilter={only} titlePrefix={name} startColor={color} chartId={tools.pickedOn} onClose={() => close('ranking')}
        {...(only ? {} : { onDock: () => onDock(opts), tabTargets: hosts, onAddAsTab: id => onTab(id, opts) })} />
    )}
  </>
}
