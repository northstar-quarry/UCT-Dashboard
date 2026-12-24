/**
 * The small markdown Compass writes, shared by the weekly review (CompassReview), the day recap (EODRecap) and the chat
 * (ChatMessage), and what it knows about the member (TraderProfileEditor): # / ## / ### headings, `- ` bullets,
 * paragraphs, **bold**. A rule (`---`) only ends what is above it.
 *
 * It reads LINE by line. A weekly review puts its list right under its heading, with no empty line between ("## Risk",
 * then "- Max daily drawdown"); read by empty-line blocks, the whole list became one long heading.
 */
import styles from '../components/CoachWriting.module.css'

export function renderMarkdown(md) {
  if (!md) return []
  const out = []
  let para = [], items = []
  const close = () => {
    if (para.length) out.push(<p key={out.length} className={styles.p}>{renderInline(para.join('\n'))}</p>)
    if (items.length) out.push(<ul key={out.length} className={styles.list}>{items.map((t, i) => <li key={i}>{renderInline(t)}</li>)}</ul>)
    para = []; items = []
  }
  for (const raw of String(md).split('\n')) {
    const line = raw.trim()
    const head = /^(#{1,3}) +(.+)$/.exec(line)
    if (!line || /^[-*_]{3,}$/.test(line)) close()
    else if (head) {
      close()
      const H = `h${head[1].length}`
      out.push(<H key={out.length} className={styles[H]}>{renderInline(head[2])}</H>)
    } else if (line.startsWith('- ')) {
      if (para.length) close()
      items.push(line.slice(2).trim())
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
