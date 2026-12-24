// Opens this widget's page in the settings window; null where there is none.
import { useContext, useMemo } from 'react'
import { WidgetDockContext, WidgetIdContext } from '../../charts/density/widgetDock'

export default function useOpenSettings() {
  const dock = useContext(WidgetDockContext), id = useContext(WidgetIdContext)
  return useMemo(() => (dock && id ? () => dock.open(id) : null), [dock, id])
}
