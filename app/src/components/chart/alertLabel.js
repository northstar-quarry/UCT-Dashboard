// The name an alert row shows for a member's OWN indicator (UX audit 2026-12-27).
//
// The listing's `instance_label` comes from the builtin lane (indicator_alert_service._with_instance_label), so an
// alert on a member's custom formula was served with its address, `u_88083e00787b.value`, and every alert list
// printed that id. The name is the formula's own (`definition.meta.name`, else `shortName`: the server's
// `alert_user_series.definition_label` rule), read from the member's definitions list the chart already loads
// (`useUserDefinitions`). Not found (not loaded yet, a free account, a deleted formula): "Custom indicator", never
// the id.
const USER_ADDRESS_RE = /^(u_[0-9a-f]{12})\.([A-Za-z0-9_][A-Za-z0-9_-]*)(.*)$/
const QUIET_PLOT_KEYS = new Set(['value', 'out', 'plot', 'plot0', 'main'])

/** True when `label` starts with a user-formula address. Pure. */
export function isUserAddressLabel(label) {
  return typeof label === 'string' && USER_ADDRESS_RE.test(label)
}

/** `label` with a leading user address replaced by the formula's name (plus its plot's title when it has several
 *  plots). Anything else is returned as it is. `rows`: `useUserDefinitions().rows`. Pure. */
export function friendlyIndicatorLabel(label, rows) {
  if (!isUserAddressLabel(label)) return label
  const [, defId, plotKey, rest] = USER_ADDRESS_RE.exec(label)
  const row = Array.isArray(rows) ? rows.find((r) => r && r.def_id === defId) : null
  const def = row && row.definition ? row.definition : null
  const meta = (def && def.meta) || {}
  const name = [meta.name, meta.shortName].find((v) => typeof v === 'string' && v.trim())
  let out = name ? name.trim() : 'Custom indicator'
  const plots = def && Array.isArray(def.plots) ? def.plots : []
  if (plots.length > 1) {
    const p = plots.find((x) => x && x.key === plotKey)
    const title = p && [p.title, p.name].find((v) => typeof v === 'string' && v.trim())
    out += ` · ${title ? title.trim() : plotKey}`
  } else if (!def && !QUIET_PLOT_KEYS.has(plotKey)) {
    out += ` · ${plotKey}`
  }
  return out + rest
}

/** One row's headline. `instance_label` is computed SERVER-SIDE from the row's
 *  own `params_json` by the module that evaluates it, so "RSI(7)" and the number
 *  that fires come from the same field; the raw address is the fallback for a
 *  row served before that shipped. ⛔ No second parameter table here — that twin
 *  is what `list_for_user` was written to retire. */
export function headline(a) {
  const label = a.instance_label || a.indicator
  const thr = a.threshold !== null && a.threshold !== undefined ? ` @ ${a.threshold}` : ''
  return `${label} ${a.condition}${thr} · ${a.tf}`
}

