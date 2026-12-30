import { sourceDomain } from '../../lib/searchResultLabel'
import { FormWindow, PlainButton } from '../formParts'
import f from '../formParts.module.css'
import styles from './CapturedSourceSheet.module.css'

/**
 * Wave N §9 — REVISITING A CAPTURED WEB PASSAGE.
 *
 * ⚰️ WHAT THIS REPLACES, and it was live. Clicking a captured passage in a
 * thesis ran `handleOpenExcerptSource`, whose only gate was
 * `if (!excerpt?.attachmentUrl) return`. A web capture HAS an
 * `attachment_url` — `web:<sha256>`, an identity string, not a file — so the
 * gate passed and the member got a FULLSCREEN PDF VIEWER pointed at a non-URL,
 * complete with working-looking "Open in new tab" and "Download" controls, over
 * an article we hold one paragraph of. Wave M had already ruled on this
 * (`searchNavigation.navigationDepth`: a web hit is 'note', "there is no viewer
 * to scroll"); the thesis click path never learned it. §18 again.
 *
 * ⛔ AND THIS IS NOT A WEB-DOCUMENT READER. It shows ONLY what we actually
 * hold: the passage the member selected, their own note about it, and where it
 * came from. No page anchors, no ordinals rendered as pages, no fetched
 * article body, no download. The one way to see the rest of the article is the
 * canonical URL, opened by the member, in their browser, from the publisher.
 *
 * ⛔ SOURCE, MEMBER NOTE AND STANCE STAY THREE THINGS (§7). The passage is
 * visually quoted and labelled with its origin; the annotation is labelled
 * "Your note" and never merged into the quotation.
 */
export default function CapturedSourceSheet({ open, excerpt, onClose, onOpenOwningNote }) {
  if (!open || !excerpt) return null
  const url = excerpt.sourceUrl || ''
  const domain = sourceDomain(url)
  const name = excerpt.documentName || 'Captured source'
  const removed = Boolean(excerpt.tweet?.removed)
  return (
    <FormWindow
      title={name}
      note={domain}
      ariaLabel={`Captured passage from ${name}`}
      onClose={onClose}
      width={520}
      foot={(
        <>
          {onOpenOwningNote && <PlainButton onClick={onOpenOwningNote}>Open the note it lives in</PlainButton>}
          {url && <a className={`${f.main} ${styles.open}`} href={url} target="_blank" rel="noreferrer noopener">Open the source</a>}
        </>
      )}
    >
      {removed ? (
        <p className={f.facts}>This post is no longer on X.</p>
      ) : (
        <div>
          <blockquote className={styles.quote} aria-label="Captured passage">{excerpt.capturedText}</blockquote>
          {/* ⛔ Says what we hold, so nobody reads the quotation as the article.
              This is the same coverage boundary Ask carries on every item. */}
          <p className={f.facts}>This is the passage you kept, not the whole article.</p>
        </div>
      )}
      {excerpt.annotation && (
        <div>
          <h3 className={styles.label}>Your note</h3>
          <p className={styles.annotation}>{excerpt.annotation}</p>
        </div>
      )}
    </FormWindow>
  )
}
