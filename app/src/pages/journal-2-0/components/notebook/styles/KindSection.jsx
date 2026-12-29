// The note types, in the New note window (spec P1.4): one press on a type makes a note from its default template. The
// types used last stand first, under "Recent" (`recent`, ids from the host). A type with several templates offers the
// others beside it, each with a preview built from the member's own data (their latest ticker).
// A lazy chunk (NotebookTab lazyView). It creates nothing itself: every press hands `onCreate` a kind or a style.
// ⛔ The switch is read in ONE place per layer: NotebookTab mounts this only while journalStylesEnabled(),
// and the hook refuses to fetch with it off. This file restates neither (a guard repeated is a guard unproved).
// "How do you trade?" (StarterPackOffer) sits at the top while R-P5-5 holds: the starter-packs switch is on, the
// member has no styles of their own and has not answered it. The rule is useStarterPackOffer's alone, and so is which
// surface shows it: this section or the Styles manager, never both (ruling P5-T10-R2).
import { useEffect, useId, useState } from 'react'
import { UICON_NAMES } from '../../../../../components/ui/UIcon'
import useJournalStyles from '../../../hooks/useJournalStyles'
import { defaultStyleFor, stylesOfKind } from '../../../lib/journalStyles'
import { BUILTIN_NOTE_KINDS, kindIcon } from '../../../lib/noteKinds'
import LoadFailed from '../../LoadFailed'
import PickerRow, { RowSide } from '../TemplatePickerRow'
import StarterPackOffer, { useStarterPackOffer } from './StarterPackOffer'
import StylePreview, { useStylePreview } from './StylePreview'
import p from '../library/parts.module.css'
import styles from './KindSection.module.css'

const iconOf = (k) => (UICON_NAMES.includes(kindIcon(k)) ? kindIcon(k) : 'document')
const NONE = Object.freeze([])

/** The types in the window's order: the ones used last under "Recent", then the rest; one list while searching. */
function groupsOf(kinds, recent, searching) {
  const last = searching ? [] : recent.map((id) => kinds.find((k) => k.id === id)).filter(Boolean)
  return [
    { key: 'recent', label: 'Recent', kinds: last },
    { key: 'types', label: 'Note types', kinds: kinds.filter((k) => !last.includes(k)) },
  ].filter((g) => g.kinds.length > 0)
}

/** The loading state, at the settled section's shape: the built-in types' rows, inert until the list is here. */
function KindSectionLoading({ recent }) {
  return (
    <div className={styles.wrap} aria-busy="true" data-kind-section-loading="">
      <p className="sr-only" role="status">Loading note types…</p>
      {groupsOf(BUILTIN_NOTE_KINDS, recent, false).map((g) => (
        <section key={g.key} className={p.group} aria-hidden="true">
          <div className={p.groupHead}><h3 className={p.label}>{g.label}</h3></div>
          <div>
            {g.kinds.map((k) => (
              <div key={k.id}>
                <PickerRow icon={iconOf(k)} name={k.name} disabled tabIndex={-1} data-kind-placeholder=""
                  side={<RowSide disabled tabIndex={-1} style={{ visibility: 'hidden' }}>Preview</RowSide>} />
              </div>
            ))}
          </div>
        </section>
      ))}
    </div>
  )
}

/** The line beside a note type: the template it starts from, when that says more than the type's own name. */
function startsFrom(kind, def) {
  if (!def) return 'No template yet'
  if (def.name !== kind.name) return def.name
  return def.builtin ? null : 'Your template'
}
const factsOf = (s) => [s.isDefault && 'Default', s.builtin && 'Built-in'].filter(Boolean).join(' · ') || null

/** `query`: the window's search, trimmed and lower-cased; a type is found by its name or by one of its templates'.
 *  `onMatches(n)`: how many types that leaves (null while the list loads). */
export default function KindSection({ onCreate, busy = false, noNotes = true, query = '', recent = NONE, onMatches }) {
  const uid = useId()
  const { data, error, isLoading, mutate } = useJournalStyles()
  const [openKind, setOpenKind] = useState(null)
  const preview = useStylePreview()
  const offer = useStarterPackOffer(data)

  const has = (s) => s.name.toLowerCase().includes(query)
  const kinds = (data?.kinds || NONE).filter((k) => !query || has(k) || stylesOfKind(data, k.id).some(has))
  const count = isLoading ? null : kinds.length
  useEffect(() => { onMatches?.(count) }, [count, onMatches])

  if (isLoading) return query ? null : <KindSectionLoading recent={recent} />
  if (error || !data) return <LoadFailed what="your note types" error={error || true} onRetry={() => mutate()} />

  // A create needs the network (the server composes the note); offline says so instead of failing late.
  const offline = data.fromCache === true
  const off = busy || offline
  const previewSide = (s) => <RowSide aria-label={`Preview ${s.name}`} onClick={() => preview.show(s)}>Preview</RowSide>

  return (
    <div className={styles.wrap} data-starter-offer={offer.settled ? 'settled' : 'deciding'}>
      {/* Asked only of an account with truly zero notes, never above a list. */}
      {offer.show && noNotes && !query && <StarterPackOffer onClose={offer.close} offline={offline} />}
      {offline && <p className={p.note} role="status">You're offline. These are your saved templates; a new note needs a connection.</p>}
      {groupsOf(kinds, recent, Boolean(query)).map((g) => (
        <section key={g.key} className={p.group}>
          <div className={p.groupHead}><h3 className={p.label} id={`${uid}-${g.key}`}>{g.label}</h3></div>
          <div role="group" aria-labelledby={`${uid}-${g.key}`}>
            {g.kinds.map((k) => {
              const mine = stylesOfKind(data, k.id)
              // A search that found a template of the type, not the type, shows that template at once.
              const byTemplate = Boolean(query) && !has(k)
              const open = mine.length > 1 && (openKind === k.id || byTemplate)
              return (
                <div key={k.id} data-note-kind={k.id}>
                  <PickerRow icon={iconOf(k)} name={k.name} label={`New ${k.name}`} hint={startsFrom(k, defaultStyleFor(data, k.id))}
                    disabled={off} onClick={() => onCreate({ kindId: k.id })}
                    data-template-anchor={open && byTemplate ? '' : undefined}   // Enter means the template that was found, not the type's own
                    side={mine.length > 1 ? (
                      <RowSide aria-expanded={open} aria-label={`Choose another template for ${k.name}`}
                        onClick={() => setOpenKind(openKind === k.id ? null : k.id)}>
                        {mine.length} templates
                      </RowSide>
                    ) : mine[0] ? previewSide(mine[0]) : null} />
                  {open && (
                    <ul className={styles.list} aria-label={`Templates for ${k.name}`}>
                      {mine.filter((s) => !query || has(k) || has(s)).map((s) => (
                        <li key={s.id}>
                          <PickerRow sub name={s.name} label={`Use ${s.name}`} hint={factsOf(s)} disabled={off}
                            onClick={() => onCreate({ styleId: s.id })} side={previewSide(s)} />
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )
            })}
          </div>
        </section>
      ))}
      <StylePreview preview={preview} busy={off} onUse={(s) => onCreate({ styleId: s.id })} />
    </div>
  )
}
