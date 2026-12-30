import { useEffect, useRef, useState } from 'react';
import UIcon from '../ui/UIcon';
import SendToPhone from '../SendToPhone';
import { menusOfPage } from './menusOf';
import styles from './ScreenshotPopover.module.css';

const SAID = {
  copying: 'Copying the image…', copied: 'Image copied', shared: 'Link copied', downloaded: 'Image downloaded',
  'copy-failed': "Couldn't copy the image. Download it instead.",
};


export default function ScreenshotPopover({ onDownload, onCopy, onShare, onClose, title = 'Share chart', phone = null }) {
  const [status, setStatus] = useState('');  // 'copied', 'shared', 'copy-failed'
  const root = useRef(null);

  // It takes the keyboard while it is open and gives it back; Escape or a press anywhere else closes it.
  useEffect(() => {
    const opener = document.activeElement;
    const el = root.current;
    el?.querySelector('[data-first]')?.focus({ preventScroll: true });
    return () => { if (!el || el.contains(document.activeElement) || document.activeElement === document.body) opener?.focus?.({ preventScroll: true }); };
  }, []);
  useEffect(() => {
    const away = (e) => { if (!root.current?.contains(e.target)) onClose(); };
    const t = setTimeout(() => document.addEventListener('pointerdown', away), 0);
    return () => { clearTimeout(t); document.removeEventListener('pointerdown', away); };
  }, [onClose]);

  async function handleCopy() {
    setStatus('copying');
    const ok = await onCopy();
    setStatus(ok ? 'copied' : 'copy-failed');
    setTimeout(() => setStatus(''), 2000);
  }

  function handleShare() {
    onShare();  // expected to copy URL to clipboard internally
    setStatus('shared');
    setTimeout(() => setStatus(''), 2000);
  }

  function handleDownload() {
    onDownload();
    setStatus('downloaded');
    setTimeout(() => setStatus(''), 2000);
  }

  return (
    <div ref={root} className={styles.popover} data-menus={menusOfPage()} role="dialog" aria-label={title}
      onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } }}>
      <div className={styles.header}>
        <span className={styles.title}>{title}</span>
        <button type="button" className={styles.close} onClick={onClose} aria-label="Close"><UIcon name="x" size={12} strokeWidth={2} gold={false} /></button>
      </div>

      <div className={styles.actions}>
        <button type="button" className={styles.action} data-first="" onClick={handleDownload}>
          <span className={styles.icon}><UIcon name="download" size={15} gold={false} /></span>
          <span>Download PNG</span>
        </button>
        <button type="button" className={styles.action} onClick={handleCopy}>
          <span className={styles.icon}><UIcon name="copy" size={15} gold={false} /></span>
          <span>Copy to Clipboard</span>
        </button>
        <button type="button" className={styles.action} onClick={handleShare}>
          <span className={styles.icon}><UIcon name="link" size={15} gold={false} /></span>
          <span>Copy Share URL</span>
        </button>
        {/* Send to my phone (Lane P, X8): this chart, its symbol and timeframe, on the member's own phone. Draws
            nothing on a phone or until a phone is connected. `phone` = { symbol, tf }. */}
        {phone?.symbol && (
          <SendToPhone chart={phone} className={styles.action} iconClassName={styles.icon} iconSize={15}
            onSent={onClose} testId="chart-send-to-phone" />
        )}
      </div>

      {SAID[status] && <div className={status === 'copy-failed' ? styles.statusError : styles.status} role="status">{SAID[status]}</div>}
    </div>
  );
}
