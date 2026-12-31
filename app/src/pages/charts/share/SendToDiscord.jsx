import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import menu from '../WorkspaceShotButton.module.css'
import s from './SendToDiscord.module.css'

const API = '/api/discord-share'
const LAST = 'uct-discord-share-channel'
const FAILED = 'Something went wrong. Try again'

async function ask(path, init) {
  const r = await fetch(API + path, { credentials: 'include', cache: 'no-store', ...init })
  const body = await r.json().catch(() => ({}))
  if (!r.ok) throw Object.assign(new Error(typeof body.detail === 'string' ? body.detail : FAILED), { code: body.code })
  return body
}
const lastChannel = () => { try { return localStorage.getItem(LAST) || '' } catch { return '' } }
const keepChannel = (id) => { try { localStorage.setItem(LAST, id) } catch { /* private window */ } }

const DiscordMark = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true" className={s.mark}>
    <path d="M20.3 4.4A19.8 19.8 0 0 0 15.4 2.9l-.6 1.3a18.3 18.3 0 0 0-5.5 0l-.7-1.3a19.7 19.7 0 0 0-4.9 1.5C.5 9 -.3 13.6.1 18.1a19.9 19.9 0 0 0 6 3l1.3-2a13 13 0 0 1-1.9-.9l.4-.3a14.2 14.2 0 0 0 12.2 0l.4.3a12.3 12.3 0 0 1-1.9.9l1.3 2a19.8 19.8 0 0 0 6-3c.5-5.2-.8-9.7-3.6-13.7zM8 15.3c-1.2 0-2.2-1.1-2.2-2.4S6.8 10.5 8 10.5s2.2 1.1 2.2 2.4-1 2.4-2.2 2.4zm8 0c-1.2 0-2.2-1.1-2.2-2.4s1-2.4 2.2-2.4 2.2 1.1 2.2 2.4-1 2.4-2.2 2.4z" />
  </svg>
)

/** The channel, and on a press the server's list to search. Our own list: a big server has far too many for a menu. */
function ChannelPicker({ channels, value, onPick, onOpen }) {
  const [open, setOpen] = useState(false)
  const [find, setFind] = useState('')
  const [at, setAt] = useState(0)
  const id = useId()
  const box = useRef(null)
  const button = useRef(null)
  // back on the button in the same commit: a later focus would take the keys from the message box
  const was = useRef(false)
  useLayoutEffect(() => { if (was.current && !open) button.current?.focus(); was.current = open }, [open])
  const picked = channels.find((c) => c.id === value)
  const many = new Set(channels.map((c) => c.server)).size > 1
  const shown = useMemo(() => {
    const words = find.toLowerCase().replace(/#/g, ' ').split(/\s+/).filter(Boolean)
    return channels.filter((c) => { const t = `${c.name} ${c.group || ''} ${c.server}`.toLowerCase(); return words.every((w) => t.includes(w)) })
  }, [channels, find])
  const toggle = (next) => {
    setOpen(next); setFind(''); setAt(Math.max(0, channels.findIndex((c) => c.id === value))); onOpen(next)
  }
  useEffect(() => { if (open) box.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest' }) }, [open, at, shown])
  const pick = (c) => { if (c) { onPick(c.id); toggle(false) } }
  const onKey = (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault(); setAt((n) => Math.max(0, Math.min(shown.length - 1, n + (e.key === 'ArrowDown' ? 1 : -1))))
    } else if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); pick(shown[at]) } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); toggle(false) }
  }
  if (!open) {
    return (
      <button ref={button} type="button" className={`${s.field} ${s.channel}`} aria-label={`Channel: ${picked?.name || 'none'}`} aria-haspopup="listbox" onClick={() => toggle(true)}>
        <span>{picked ? `# ${picked.name}` : 'Choose a channel'}</span><i aria-hidden="true" />
      </button>
    )
  }
  return (
    <div ref={box} className={s.picker}>
      <input className={s.field} type="text" autoFocus role="combobox" aria-expanded="true" aria-controls={id} aria-label="Find a channel" placeholder="Find a channel"
        aria-activedescendant={shown[at] ? `${id}-${shown[at].id}` : undefined}
        value={find} onChange={(e) => { setFind(e.target.value); setAt(0) }} onKeyDown={onKey} />
      <div id={id} className={s.list} role="listbox" aria-label="Channels">
        {shown.map((c, i) => {
          const head = [many && c.server, c.group].filter(Boolean).join(' · ')
          const prev = shown[i - 1]
          const same = prev && prev.group === c.group && prev.server === c.server
          return [
            head && !same ? <div key={`h${c.id}`} className={s.group} role="presentation">{head}</div> : null,
            <div key={c.id} id={`${id}-${c.id}`} role="option" aria-selected={i === at} className={s.option} onPointerMove={() => i !== at && setAt(i)} onClick={() => pick(c)}># {c.name}</div>,
          ]
        })}
        {!shown.length && <p className={s.text}>No channel by that name.</p>}
      </div>
    </div>
  )
}

/** "Send to Discord" under the picture: connect once, pick a channel, send. Draws nothing until the server has it set up. */
export default function SendToDiscord({ shot, view = window }) {
  const [me, setMe] = useState(null)            // /status
  const [open, setOpen] = useState(false)
  const [places, setPlaces] = useState(null)    // /channels
  const [channel, setChannel] = useState('')
  const [picking, setPicking] = useState(false)
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState('')          // '' | connecting | sending
  const [error, setError] = useState('')
  const [sent, setSent] = useState(null)
  const alive = useRef(true)
  const popup = useRef(null)
  const panel = useRef(null)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])

  const readMe = useCallback(async () => {
    const got = await ask('/status')
    if (alive.current) setMe(got)
    return got
  }, [])
  useEffect(() => { readMe().catch(() => {}) }, [readMe])

  const linked = !!me?.linked
  useEffect(() => {
    if (!open || !linked) return undefined
    let live = true
    ask('/channels').then((got) => {
      if (!live) return
      setPlaces(got)
      const last = lastChannel()
      setChannel(got.channels.find((c) => c.id === last)?.id || '')
    }).catch((e) => { if (live) setError(e.message) })
    return () => { live = false }
  }, [open, linked])

  // the little window may be taller than the space left: bring what just opened into view
  useEffect(() => { if (open) panel.current?.scrollIntoView?.({ block: 'nearest' }) }, [open, linked, places, picking])

  // The Discord window finishes on its own page, so ask the server until the account is there or the window is gone.
  useEffect(() => {
    if (busy !== 'connecting') return undefined
    const id = setInterval(async () => {
      const gone = !popup.current || popup.current.closed
      let got
      try { got = await readMe() } catch { /* a missed read: the next tick asks again */ }
      // the desktop app finishes in the browser and leaves this window empty
      if (got?.linked && !gone) { try { popup.current.close() } catch { /* already closing */ } }
      if (alive.current && (got?.linked || gone)) setBusy((b) => (b === 'connecting' ? '' : b))
    }, 1500)
    return () => clearInterval(id)
  }, [busy, readMe])

  if (!me?.available) return null

  const connect = () => {
    setError('')
    popup.current = view.open(`${API}/connect`, 'uct-discord-connect', 'popup,width=520,height=780')
    if (popup.current) setBusy('connecting')
    else setError('Your browser blocked the Discord window. Allow pop-ups and try again')
  }
  const disconnect = async () => {
    try { await ask('/link', { method: 'DELETE' }); setPlaces(null); setError(''); setSent(null); await readMe() } catch (e) { setError(e.message) }
  }
  const send = async () => {
    if (busy || !channel) return
    setBusy('sending'); setError('')
    const form = new FormData()
    form.append('channel_id', channel)
    form.append('message', message)
    form.append('image', shot.blob, shot.filename || 'uct.png')
    try {
      const got = await ask('/send', { method: 'POST', body: form })
      keepChannel(channel)
      if (alive.current) setSent(got)
    } catch (e) {
      if (!alive.current) return
      setError(e.message || FAILED)
      if (e.code === 'not_connected') readMe().catch(() => {})
    } finally { if (alive.current) setBusy('') }
  }
  // Typing here is never a chart hotkey; Escape still closes the window.
  const keys = (e) => {
    if (e.key === 'Escape') return
    e.stopPropagation()
    if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.target.tagName === 'INPUT') { e.preventDefault(); send() }
  }

  if (sent) {
    return (
      <div className={s.done} role="status">Sent to #{sent.channel}
        <a href={sent.url} target="_blank" rel="noreferrer">See it</a>
      </div>
    )
  }
  return (
    <>
      <button type="button" className={menu.item} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <span className={menu.glyph}><DiscordMark /></span>Send to Discord
      </button>
      {open && (
        <div ref={panel} className={s.panel} onKeyDown={keys}>
          {!linked && (<>
            <p className={s.text}>Connect your Discord once to post under your name.</p>
            <button type="button" className={s.go} disabled={busy === 'connecting'} onClick={connect}>
              {busy === 'connecting' ? 'Waiting for Discord…' : 'Connect Discord'}
            </button>
          </>)}
          {linked && !places && !error && <p className={s.text} role="status">Finding your channels…</p>}
          {linked && places && !places.channels.length && (
            <p className={s.text}>{places.bot_blocked ? 'The UCT bot isn’t allowed to post pictures there yet. It needs Manage Webhooks.'
              : places.in_server ? 'There’s no channel you can post pictures in.' : 'Join our Discord server first, then try again.'}</p>
          )}
          {linked && !!places?.channels.length && (<>
            <ChannelPicker channels={places.channels} value={channel} onPick={setChannel} onOpen={setPicking} />
            {!picking && <><input className={s.field} type="text" maxLength={500} aria-label="Message" placeholder="Add a message (optional)"
              value={message} onChange={(e) => setMessage(e.target.value)} />
            <button type="button" className={s.go} disabled={!!busy || !channel} onClick={send}>{busy === 'sending' ? 'Sending…' : 'Send'}</button></>}
          </>)}
          {error && <p className={s.error} role="alert">{error}</p>}
          {linked && (
            <div className={s.who}>
              {me.avatar && <img src={me.avatar} alt="" />}<span>{me.name}</span>
              <button type="button" onClick={disconnect}>Disconnect</button>
            </div>
          )}
        </div>
      )}
    </>
  )
}
