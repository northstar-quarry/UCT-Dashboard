/**
 * The breadth module stack under "Today's moves" (owner 2026-12-02). Each module: a header (▾ collapse · title ·
 * its own meta · ⋯ on hover: move up / down, remove) over its body; "+ Add module" lists what is not in the stack.
 * The stack lives in the rail (useTodayPanels().rail.modules), saved per layout.
 */
import { memo } from 'react'
import { PopList } from './MetricMenu'
import { ACTIVE_MODULES, MODULE_BY_ID, addable } from './moduleStack'
import SignalsModule from './SignalsModule'
import BriefModule from './BriefModule'
import LabModule from './LabModule'
import { StreaksModule, RegimeModule } from './BreadthModules'
import styles from './RailModules.module.css'

const BODIES = { brief: BriefModule, lab: LabModule, signals: SignalsModule, streaks: StreaksModule, regime: RegimeModule }
/** (owner 2026-12-03: the summary is always open, no collapse arrow; 2026-12-04: the Breadth Lab joins it the same
 *  way) the stack is fixed: every module open, nothing to collapse, move or remove. */
const FIXED_STACK = true

const Chevron = ({ open }) => (
  <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" className={styles.chev} data-open={open || undefined}>
    <path d="M2.5 3.75L5 6.25 7.5 3.75" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
)
const Dots = () => (
  <svg viewBox="0 0 16 4" width="14" height="4" aria-hidden="true">
    <circle cx="2" cy="2" r="1.5" fill="currentColor" /><circle cx="8" cy="2" r="1.5" fill="currentColor" /><circle cx="14" cy="2" r="1.5" fill="currentColor" />
  </svg>
)

function ModuleMenu({ id, index, count, api }) {
  const options = [
    ...(index > 0 ? [{ value: 'up', label: 'Move up' }] : []),
    ...(index < count - 1 ? [{ value: 'down', label: 'Move down' }] : []),
    { value: 'remove', label: 'Remove' },
  ]
  return (
    <PopList sections={[{ options }]} width={180} ariaLabel={`${MODULE_BY_ID[id].title} module`} isOn={() => false}
             onChange={v => (v === 'up' ? api.moveModule(id, -1) : v === 'down' ? api.moveModule(id, 1) : api.removeModule(id))}
             buttonClass={styles.iconBtn} buttonLabel={`${MODULE_BY_ID[id].title} module options`} button={<Dots />} />
  )
}

function RailModules({ modules, api, data, onChart, canAddChart }) {
  const more = addable(modules)
  return (
    <div className={styles.stack} data-testid="rail-modules">
      {modules.map((m, i) => {
        const Body = BODIES[m.id]
        const def = MODULE_BY_ID[m.id]
        if (!Body || !def) return null
        const fixed = FIXED_STACK || ACTIVE_MODULES.size === 1
        const open = fixed || !m.collapsed
        return (
          <section key={m.id} className={styles.module} data-capture-root="" data-testid={`module-${m.id}`} data-collapsed={(!fixed && m.collapsed) || undefined}
                   aria-labelledby={`module-${m.id}-h`}>
            <Body data={data} open={open} onChart={onChart} canAddChart={canAddChart}
                  head={(meta, actions) => (
                    <div className={styles.head}>
                      {fixed ? (
                        // (owner 2026-12-03) the date sits beside the name, like "Today's moves · Live 10:56 AM"
                        <span className={styles.titleRow}>
                          <h3 id={`module-${m.id}-h`} className={styles.title}>{def.title}</h3>
                          {meta != null && <span className={styles.metaInline} data-testid={`module-meta-${m.id}`}>{meta}</span>}
                        </span>
                      ) : (
                        <button type="button" className={styles.toggle} onClick={() => api.toggleModule(m.id)} aria-expanded={open}
                                data-testid={`module-toggle-${m.id}`}>
                          <Chevron open={open} />
                          <h3 id={`module-${m.id}-h`} className={styles.title}>{def.title}</h3>
                        </button>
                      )}
                      {!fixed && meta != null && <span className={styles.meta}>{meta}</span>}
                      {/* the module's own camera / ⋯, on hover like Today's moves */}
                      {actions && <span className={styles.ownActions}>{actions}</span>}
                      {/* one module on offer: nothing to move or remove, so no ⋯ */}
                      {!fixed && ACTIVE_MODULES.size > 1 && (
                        <span className={styles.actions}><ModuleMenu id={m.id} index={i} count={modules.length} api={api} /></span>
                      )}
                    </div>
                  )} />
          </section>
        )
      })}
      {more.length > 0 && (
        <div className={styles.addRow}>
          <PopList sections={[{ options: more.map(m => ({ value: m.id, label: m.title, note: m.blurb })) }]} width={280}
                   ariaLabel="Add a module" onChange={id => api.addModule(id)} isOn={() => false}
                   trigger={open => (
                     <button type="button" className={styles.addBtn} aria-haspopup="listbox" aria-expanded={open} data-testid="module-add">
                       + Add module
                     </button>
                   )} />
        </div>
      )}
    </div>
  )
}

/** Memoized: the rail re-renders on every cursor move over a chart; the modules read the daily rows only. */
export default memo(RailModules)
