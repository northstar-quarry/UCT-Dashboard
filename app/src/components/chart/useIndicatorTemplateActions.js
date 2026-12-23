// app/src/components/chart/useIndicatorTemplateActions.js
//
// The indicator templates' save / apply / delete, ONE copy for every surface that offers them: the desktop's Chart
// Settings → Indicators → "Indicator templates" (IndicatorTemplatesBar.jsx) and the phone chart's ƒx sheet
// (pages/charts/mobile/MobileIndicatorTemplates.jsx, ROUND-3 #7 lane CH). Same store, same rules, same sentences, so
// a template saved on the phone is the one the desktop applies and the other way round.
//
// ⛔ NO WRITER OF ITS OWN. The chart write is `applyIndicatorTemplate`'s result handed to the host's `onChange` (the
// surface's one persist path); the template list is written with `setPrefMerged` (never `setPref`: a list is a
// structured document, and a merged write cannot drop a template another tab saved a second ago).
//
// ⛔ A WRITE IS REPORTED BY WHAT THE SERVER SAID. `setPrefMerged` never throws for a refused POST: it resolves
// `{ok: false}` (and `undefined` when the updater abandoned the write). So "Saved" / "Deleted" are said only on
// `{ok: true}`; anything else says the write did not land (pre-arm review, 2026-10-11).

import { useMemo, useState } from 'react'
import usePreferences from '../../hooks/usePreferences'
import {
  captureIndicatorTemplate, applyIndicatorTemplate, parseIndicatorTemplates, planTemplateSave, withoutTemplate,
  applySummary, MAX_INDICATOR_TEMPLATES, MAX_TEMPLATE_INDICATORS,
} from './builder/indicatorTemplates'

// (2026-12-02) a keyed reader (hooks/usePreferences `keys`): the host renders again only when this changes, not on
// every save of any preference (the board saves its layout and linked tickers while the member works)
const PREF_KEYS = ['indicator_templates']

const landed = (answer) => !!answer && answer.ok === true

export default function useIndicatorTemplateActions({ settings, onChange, registry }) {
  const { prefs, setPrefMerged } = usePreferences(true, { keys: PREF_KEYS })
  // keyed on the stored STRING: `prefs` is a fresh object every render
  const raw = prefs?.indicator_templates
  const templates = useMemo(() => parseIndicatorTemplates(raw), [raw])
  const [status, setStatus] = useState(null)

  /** Save this chart's indicators as `name`. Resolves true when the server took it. */
  const save = async (name) => {
    const res = captureIndicatorTemplate(settings, registry, { name })
    if (!res.ok) {
      setStatus(res.reason === 'empty'
        ? 'There are no indicators on this chart to save.'
        : 'Give the template a name first.')
      return false
    }
    const tpl = res.template
    // The ceilings are judged INSIDE the merge, against the list as it stands at that
    // instant (another tab may have saved a second ago); a refusal abandons the write.
    let plan = null
    try {
      const answer = await setPrefMerged('indicator_templates', (current) => {
        plan = planTemplateSave(current, tpl)
        return plan.ok ? plan.list : undefined
      })
      if (plan && !plan.ok) {
        setStatus(plan.reason === 'full'
          ? `You have ${MAX_INDICATOR_TEMPLATES} indicator templates, the most there can be. Delete one to save “${tpl.name}”.`
          : `“${tpl.name}” is too large to save with your other templates. Delete a template, or save fewer indicators.`)
        return false
      }
      if (!landed(answer)) {
        setStatus(`Couldn’t save “${tpl.name}”. Nothing was changed; try again.`)
        return false
      }
      const n = tpl.instances.length
      const what = `${n} indicator${n === 1 ? '' : 's'}`
      const cut = res.omitted > 0 ? ` Only the first ${MAX_TEMPLATE_INDICATORS} were saved; ${res.omitted} more were left out.` : ''
      setStatus(plan && plan.replaced
        ? `Replaced “${tpl.name}” with this chart’s ${what}.${cut}`
        : `Saved “${tpl.name}” (${what}).${cut}`)
      return true
    } catch {
      setStatus(`Couldn’t save “${tpl.name}”. Nothing was changed; try again.`)
      return false
    }
  }

  /** Add a template's indicators to this chart (never removes or edits one already there). */
  const apply = (tpl) => {
    const res = applyIndicatorTemplate(settings, tpl, registry)
    if (res.ok && res.changed) onChange?.(res.cs)
    setStatus(applySummary(tpl.name, res))
    return res
  }

  const remove = async (tpl) => {
    try {
      const answer = await setPrefMerged('indicator_templates', (current) => withoutTemplate(current, tpl.id))
      setStatus(landed(answer) ? `Deleted “${tpl.name}”.` : `Couldn’t delete “${tpl.name}”. Try again.`)
    } catch {
      setStatus(`Couldn’t delete “${tpl.name}”. Try again.`)
    }
  }

  return { templates, status, setStatus, save, apply, remove }
}
