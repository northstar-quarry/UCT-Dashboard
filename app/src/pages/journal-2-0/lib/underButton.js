// Where a menu fixed to the window goes: under its button, moved left where it would run past the window's edge.
export default function underButton(button, box) {
  const r = button?.getBoundingClientRect()
  if (!r) return null
  return { top: Math.round(r.bottom + 4), left: Math.max(8, Math.round(Math.min(r.left, window.innerWidth - (box?.offsetWidth || 0) - 8))) }
}
