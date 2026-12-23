// The Create box's one call. Kept out of the panel: a component that names a screener address counts as a page of results.
export async function createPlan(text, { screen = null, widgets = [], screens = [], signal } = {}) {
  const r = await fetch('/api/screener/create', {
    method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, signal,
    body: JSON.stringify({ text, screen, widgets, screens }),
  })
  if (r.ok) return r.json()
  const said = await r.json().then(j => j?.detail).catch(() => null)
  throw Object.assign(new Error(typeof said === 'string' ? said : `compile ${r.status}`), { status: r.status })
}
