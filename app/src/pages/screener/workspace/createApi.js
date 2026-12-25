// The Create box's one call. Kept out of the panel: a component that names a screener address counts as a page of results.
export async function createPlan(text, { screen = null, widgets = [], screens = [], board = null, signal } = {}) {
  const r = await fetch('/api/screener/create', {
    method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, signal,
    body: JSON.stringify({ text, screen, widgets, screens, boards: true, board }),
  })
  if (r.ok) return r.json()
  // It failed either way; the server's own sentence goes with it when there is one.
  let said = `compile ${r.status}`
  try { const { detail } = await r.json(); if (typeof detail === 'string') said = detail } catch { /* no sentence came with it */ }
  throw Object.assign(new Error(said), { status: r.status })
}
