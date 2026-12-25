/**
 * The small markdown Compass writes, shared by the weekly review (CompassReview), the day recap (EODRecap) and the chat
 * (ChatMessage), and what it knows about the member (TraderProfileEditor): # / ## / ### headings, `- ` bullets,
 * `1.` numbered lists, paragraphs, **bold**. A rule (`---`) only ends what is above it.
 *
 * It reads LINE by line. A weekly review puts its list right under its heading, with no empty line between ("## Risk",
 * then "- Max daily drawdown"); read by empty-line blocks, the whole list became one long heading.
 */
import styles from '../components/CoachWriting.module.css'

export function renderMarkdown(md) {
  if (!md) return []
  const out = []
  let para = [], items = [], from = 0      // `from`: a numbered list's first number, 0 for bullets
  const close = () => {
    if (para.length) out.push(<p key={out.length} className={styles.p}>{renderInline(para.join('\n'))}</p>)
    if (items.length) {
      const L = from ? 'ol' : 'ul'
      out.push(<L key={out.length} className={styles.list} start={from || undefined}>{items.map((t, i) => <li key={i}>{renderInline(t)}</li>)}</L>)
    }
    para = []; items = []
  }
  for (const raw of String(md).split('\n')) {
    const line = raw.trim()
    const head = /^(#{1,3}) +(.+)$/.exec(line)
    const item = /^(?:[-*•]|(\d{1,2})[.)]) +(.+)$/.exec(line)
    const n = Number(item?.[1]) || 0
    if (!line || /^[-*_]{3,}$/.test(line)) close()
    else if (head) {
      close()
      const H = `h${head[1].length}`
      out.push(<H key={out.length} className={styles[H]}>{renderInline(head[2])}</H>)
    } else if (item && !(para.length && n > 1)) {            // "...kept\n9. Then" is a sentence, not item nine
      if (para.length || (items.length && !from !== !n)) close()
      if (!items.length) from = n
      items.push(item[2])
    } else if (items.length) items[items.length - 1] += ` ${line}`      // a bullet written over two lines
    else para.push(line)
  }
  close()
  return out
}

export function renderInline(text) {
  const parts = text.split(/(\*\*[^*]+\*\*)/g)
  return parts.map((p, i) =>
    p.startsWith('**') && p.endsWith('**')
      ? <strong key={i}>{p.slice(2, -2)}</strong>
      : <span key={i}>{p}</span>,
  )
}
