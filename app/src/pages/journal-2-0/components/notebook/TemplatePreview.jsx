// Wave 10 lane DR-C (design finding D-4): a full, READ-ONLY render of a
// template's body -- never the raw TipTap JSON -- with a "Use" button
// that hands off to the SAME creation path the window's rows already
// use (`onUse`, which the caller wires to `onPick`/`onPickMember`). This
// component creates nothing itself; it only decides whether the member wants
// to.
//
// The window (library/Window.jsx, over Sheet) gives this the mobile/desktop split (bottom-sheet on touch,
// centered modal on desktop), Escape-to-close, a focus trap and a focus
// restore to whatever opened it (the card's own "Preview" button) -- so
// closing the preview returns focus to the door it was opened from, per the
// keyboard contract.
//
// The renderer below covers every node/mark the built-in catalog uses
// (heading/paragraph/bulletList/orderedList/taskList/listItem/table/toggle/
// callout/horizontalRule/blockquote/image/text + bold/italic/underline/
// strike/code/link) and is DELIBERATELY LENIENT beyond that: a member template
// is a copy of a real note and may hold a node type this file has never heard
// of (an embed). An unknown node with children renders its children (nothing is
// silently dropped); an unknown leaf renders nothing. Never raw JSON, either
// way -- there is no code path in this file that stringifies a node for
// display.
import { createContext, useContext } from 'react'
import UIcon from '../../../../components/ui/UIcon'
import Window from './library/Window'
import p from './library/parts.module.css'
import styles from './TemplatePreview.module.css'

// The level a body's TOP heading renders at (wave 11 F-FE-1 fix round 1, m-4). A body's own heading levels 2-4 map to
// base..base+2, capped at h6, so a body drawn deep inside a sheet (the share preview's "Outline", under its h4) never
// out-ranks the sheet's own headings. Default 2: every existing caller renders exactly as before.
const HeadingBase = createContext(2)

function Heading({ node }) {
  const base = useContext(HeadingBase)
  const level = Math.min(Math.max(Number(node.attrs?.level) || 2, 2), 4)
  const Tag = `h${Math.min(6, base + level - 2)}`
  return <Tag className={styles.heading}><Inline nodes={node.content} /></Tag>
}

function Marks({ marks, children }) {
  let out = children
  for (const m of marks || []) {
    switch (m?.type) {
      case 'bold': out = <strong>{out}</strong>; break
      case 'italic': out = <em>{out}</em>; break
      case 'underline': out = <u>{out}</u>; break
      case 'strike': out = <s>{out}</s>; break
      case 'code': out = <code className={styles.code}>{out}</code>; break
      case 'link': out = <a href={m.attrs?.href} target="_blank" rel="noreferrer">{out}</a>; break
      // highlight / textColor / other marks: the text still renders, just
      // without the mark -- a preview is a content check, not a style proof.
      default: break
    }
  }
  return out
}

function Inline({ nodes }) {
  return (nodes || []).map((n, i) => {
    if (!n || typeof n !== 'object') return null
    if (n.type === 'text') {
      return <Marks key={i} marks={n.marks}>{typeof n.text === 'string' ? n.text : ''}</Marks>
    }
    // eslint-disable-next-line no-use-before-define
    return <Block key={i} node={n} />
  })
}

function ListItems({ items }) {
  return (items || []).map((li, i) => (
    // eslint-disable-next-line no-use-before-define
    <li key={i}>{(li?.content || []).map((c, j) => <Block key={j} node={c} inline />)}</li>
  ))
}

const holdsText = (n) => (n?.type === 'text' ? Boolean(n.text) : (n?.content || []).some(holdsText))

/** One block-level node. `inline` = render a paragraph's content without the
 *  wrapping <p> (used for the first paragraph inside a list item or a table cell). */
function Block({ node, inline = false }) {
  if (!node || typeof node !== 'object') return null
  const children = () => (node.content || []).map((c, i) => <Block key={i} node={c} />)
  switch (node.type) {
    case 'text':                       // straight under a container this file does not know
      return <Inline nodes={[node]} />
    // A toggle is shown open: a preview hides nothing.
    case 'toggleSummary':
      return (
        <p className={styles.toggleTitle}>
          <UIcon name="chevronDown" size={16} gold={false} />
          <span><Inline nodes={node.content} /></span>
        </p>
      )
    case 'toggleContent':
      return <div className={styles.toggleBody}>{children()}</div>
    case 'callout':
      return <div className={styles.callout}>{children()}</div>
    case 'table':
      return <div className={styles.tableWrap}><table className={styles.table} aria-label="Table in the template"><tbody>{children()}</tbody></table></div>
    case 'tableRow':
      return <tr>{children()}</tr>
    case 'tableHeader':
    case 'tableCell': {
      const Cell = node.type === 'tableHeader' && holdsText(node) ? 'th' : 'td'
      const span = (n) => (Number(n) > 1 ? Number(n) : undefined)
      return (
        <Cell scope={Cell === 'th' ? 'col' : undefined} colSpan={span(node.attrs?.colspan)} rowSpan={span(node.attrs?.rowspan)}>
          {(node.content || []).map((c, i) => <Block key={i} node={c} inline />)}
        </Cell>
      )
    }
    case 'heading':
      return <Heading node={node} />
    case 'paragraph': {
      const content = <Inline nodes={node.content} />
      if (inline) return content
      return (node.content && node.content.length)
        ? <p className={styles.para}>{content}</p>
        : <p className={styles.paraEmpty} aria-hidden="true">&nbsp;</p>
    }
    case 'bulletList':
      return <ul className={styles.list}><ListItems items={node.content} /></ul>
    case 'orderedList':
      return <ol className={styles.list}><ListItems items={node.content} /></ol>
    case 'taskList':
      return (
        <ul className={`${styles.list} ${styles.taskList}`}>
          {(node.content || []).map((li, i) => (
            <li key={i} className={styles.taskItem}>
              <span className={styles.taskCheck} data-on={li?.attrs?.checked ? '' : undefined} aria-hidden="true">
                {li?.attrs?.checked && <UIcon name="check" size={16} gold={false} />}
              </span>
              {(li?.content || []).map((c, j) => <Block key={j} node={c} inline />)}
            </li>
          ))}
        </ul>
      )
    case 'horizontalRule':
      return <hr className={styles.hr} />
    case 'blockquote':
      return <blockquote className={styles.quote}>{(node.content || []).map((c, i) => <Block key={i} node={c} />)}</blockquote>
    case 'codeBlock':
      return <pre className={styles.codeBlock}><code>{(node.content || []).map((c) => c.text || '').join('')}</code></pre>
    case 'image': {
      const src = node.attrs?.src
      return src ? <img className={styles.img} src={src} alt={node.attrs?.alt || ''} /> : null
    }
    default:
      // Never raw JSON. A container we don't specifically render still shows
      // its children; a leaf we don't recognize shows nothing.
      return node.content ? <>{node.content.map((c, i) => <Block key={i} node={c} />)}</> : null
  }
}

/** The preview body: every top-level block of a TipTap doc, read-only. */
/** `headingBase` (default 2): the level the body's top heading takes, so a caller nesting it under its own headings
 *  keeps the page's heading order (h2..h6). */
export function DocBody({ body, headingBase = 2, emptyText = 'This template makes an empty page.' }) {
  const blocks = (body && body.content) || []
  if (!blocks.length) return emptyText ? <p className={styles.status}>{emptyText}</p> : null
  const base = Number.isInteger(headingBase) ? Math.min(Math.max(headingBase, 2), 6) : 2
  return (
    <HeadingBase.Provider value={base}>
      <div className={styles.body} data-template-preview-body="">{blocks.map((n, i) => <Block key={i} node={n} />)}</div>
    </HeadingBase.Provider>
  )
}

// `showUse` (default true): the review queue previews a SUBMISSION, where "Use" is not the reviewer's action, so it
// passes false and the window has no foot.
export default function TemplatePreview({
  open, onClose, title, subtitle, body, onUse, busy = false, loading = false, loadError = null,
  showUse = true, useLabel = 'Use', // S7 (one vocabulary): "Use this template" is "Use"
  emptyText,                        // what a page with nothing on it says; null when the subtitle has said why
}) {
  return (
    <Window open={open} onClose={onClose} title={title || 'Preview'} maxWidth={640}
      footer={showUse ? (
        <button type="button" className={`${p.btn} ${p.main}`} onClick={onUse} disabled={busy || loading || !!loadError}>
          {useLabel}
        </button>
      ) : null}>
      <div className={p.stack}>
        {typeof subtitle === 'string' && subtitle ? <p className={p.note}>{subtitle}</p> : subtitle}
        {loading ? (
          <p className={p.note} role="status">Loading preview…</p>
        ) : loadError ? (
          <p className={p.error} role="alert">{loadError}</p>
        ) : (
          <DocBody body={body} emptyText={emptyText} />
        )}
      </div>
    </Window>
  )
}
