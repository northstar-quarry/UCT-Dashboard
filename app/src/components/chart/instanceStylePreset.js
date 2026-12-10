// app/src/components/chart/instanceStylePreset.js — visual step 10
//
// ⭐ A STYLE PRESET FROM THE SETTINGS PANEL. The same five looks the plain words apply
// (`builder/authoring/stylePresets.js`: minimal, neon, terminal, print, colour-blind safe),
// applied to ONE indicator on the chart, in every lane. Each output takes its look through
// the ONE authority over that property:
//   * a colour / width a SETTING owns (`$refs`) is written to that setting (`setInstanceInput`),
//     so the colour box in the form shows what the chart draws;
//   * anything else is the output's own entry (`setInstancePlotLook` / `setInstancePlotLineStyle`).
// ⛔ Only visible number outputs (line, step, area, histogram), as the word presets: a marker's
// colour is its signal. One write, so one Undo step undoes the whole look.
import { STYLE_PRESETS } from './builder/authoring/stylePresets'
import { findInstance, setInstanceInput, setInstancePlotLook, setInstancePlotLineStyle } from './engine/instanceControls'
import { LINE_STYLE_CHOICES, LINE_WIDTH_CHOICES } from './engine/presentation'

const LOOK_STYLES = new Set(['line', 'stepline', 'area', 'histogram'])

/** The outputs a preset restyles, in declaration order. */
export function presetOutputsOf(def) {
  const plots = def && Array.isArray(def.plots) ? def.plots : []
  return plots.filter((p) => p && typeof p.key === 'string' && p.hidden !== true && LOOK_STYLES.has(p.style || 'line'))
}

/** `cs` with preset `name` applied to instance `instanceId`, or `cs` itself (unknown preset or instance). */
export function applyInstanceStylePreset(cs, instanceId, name, registry) {
  const preset = STYLE_PRESETS[name]
  const inst = findInstance(cs, instanceId)
  if (!preset || !inst) return cs
  const def = registry && typeof registry.getDefinition === 'function' ? registry.getDefinition(inst.defId) : null
  const outs = presetOutputsOf(def)
  let next = cs
  outs.forEach((plot, n) => {
    const color = preset.palette[n % preset.palette.length]
    const refs = plot.$refs || {}
    next = refs.color
      ? setInstanceInput(next, instanceId, refs.color, color, registry)
      : setInstancePlotLook(next, instanceId, plot.key, 'color', color, registry)
    if (LINE_WIDTH_CHOICES.includes(preset.width)) {
      next = refs.width
        ? setInstanceInput(next, instanceId, refs.width, preset.width, registry)
        : setInstancePlotLook(next, instanceId, plot.key, 'lineWidth', preset.width, registry)
    }
    // ⭐ visual step 15 — the neon Look glows (a capped shadow under the line); every other Look clears it
    if (plot.style !== 'histogram') {
      next = setInstancePlotLook(next, instanceId, plot.key, 'glow', preset.glow === true ? true : null, registry)
    }
    if (plot.style !== 'histogram') {
      const ls = preset.lineStyles ? preset.lineStyles[n % preset.lineStyles.length] : 'solid'
      // a style the panel's vocabulary does not hold (`largeDashed`) reads as dashed
      next = setInstancePlotLineStyle(next, instanceId, plot.key, LINE_STYLE_CHOICES.includes(ls) ? ls : 'dashed', registry)
    }
  })
  return next
}

/** The member's words for the five looks, in menu order. */
export const PRESET_MENU = Object.freeze([
  ['minimal', 'Minimal'], ['neon', 'Neon'], ['terminal', 'Terminal'], ['print', 'Print'], ['colourblind', 'Colour-blind safe'],
])
