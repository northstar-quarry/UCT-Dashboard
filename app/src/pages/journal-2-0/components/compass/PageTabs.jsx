/** The parts of a card by name, one shown at a time; the arrow keys move between them. `tabs`: [[id, name]]. */
export default function PageTabs({ tabs, value, onChange, label, className }) {
  const onKey = (e) => {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
    if (!step) return
    e.preventDefault()
    const strip = e.currentTarget
    onChange(tabs[(tabs.findIndex((t) => t[0] === value) + step + tabs.length) % tabs.length][0])
    requestAnimationFrame(() => strip.querySelector('[aria-selected="true"]')?.focus())
  }
  return (
    <div className={className} role="tablist" aria-label={label} onKeyDown={onKey}>
      {tabs.map(([id, name]) => <button key={id} type="button" role="tab" aria-selected={id === value} tabIndex={id === value ? 0 : -1} onClick={() => onChange(id)}>{name}</button>)}
    </div>
  )
}
