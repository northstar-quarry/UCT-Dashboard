// /delete-account: the PUBLIC "how to delete your account and data" page.
//
// Google Play's account-deletion policy needs a web address where a person can learn how to delete their account
// and its data WITHOUT installing or opening the app; Play Console > App content > Data deletion takes this URL.
// (Apple's rule, 5.1.1(v), is the in-app flow at /account/delete, which stays the place the deletion is done.)
//
// ⛔ Outside <AuthGuard/>, <PreLaunchGate/> and <NoSaleInApp/> (App.jsx), the same class as /help, /privacy and
// /terms: static text, no member data, no prices, no link to buy, so it renders the same signed out, signed in, in
// a browser and inside the phone apps. It names no payment service (App Review 3.1.1 / Play payments).
//
// ⛔ Every sentence states what the code does. The numbers are DELETION below; DeleteAccountInfo.test.jsx holds
// them equal to api/services/account_deletion.py (the wait), api/j2_attachments_backup.py and
// api/services/store_backup.py (the backups). The "what is deleted / kept" lists follow
// docs/account-deletion-manifest.md, which is generated from the purge code. Change the code, change this page.
import { Link } from 'react-router-dom'
import styles from './Legal.module.css'
import { CONTACT } from './Help'

export const DELETION = Object.freeze({
  app: 'UCT Intelligence',
  /** Days between the request and the erase (account_deletion.DEFAULT_GRACE_DAYS). */
  graceDays: 30,
  /** The longest a backup copy made before the erase is kept (attachment and store backups: 14). */
  backupDays: 14,
  /** The sentence the form asks for (account_deletion.CONFIRMATION). */
  sentence: 'delete my account',
})

export default function DeleteAccountInfo() {
  const mail = `mailto:${CONTACT.email}?subject=${encodeURIComponent('Delete my UCT Intelligence account')}`
  return (
    <div className={styles.page}>
      <Link to="/" className={styles.backLink}>&larr; Back to home</Link>
      <h1 className={styles.heading}>Delete your {DELETION.app} account</h1>
      <p className={styles.subheading}>
        {DELETION.app}, by {CONTACT.operator} &middot; Last updated: December 21, 2026
      </p>

      <div className={styles.prose}>
        <p>
          This page explains how to delete your {DELETION.app} account and the data stored with it. It
          applies to the website, the desktop app and the iPhone, iPad and Android apps, which all use the
          same account. {DELETION.app} is operated by {CONTACT.operator} ({CONTACT.where}). You do not need
          the app installed to delete your account.
        </p>

        <h2>Delete it yourself</h2>
        <ol>
          <li>
            Sign in at <Link to="/login">uctintelligence.com</Link> in any browser, or open the app.
          </li>
          <li>
            On the website or in the desktop app, go to <strong>Settings &gt; Account &amp; security &gt;
            Delete account</strong>. In the iPhone, iPad or Android app, go to <strong>More &gt; Settings
            &gt; Delete account</strong>. Once you are signed in, this link opens the same
            screen: <Link to="/account/delete">uctintelligence.com/account/delete</Link>.
          </li>
          <li>
            Enter your password (and your two-factor code, if you turned that on), type{' '}
            <code>{DELETION.sentence}</code>, and press <strong>Delete my account</strong>.
          </li>
        </ol>
        <p>What happens next:</p>
        <ul>
          <li>You are signed out on every device at once, and push notifications to your devices stop.</li>
          <li>A paid plan bought on our website is set not to renew.</li>
          <li>We email you the date your account will be deleted.</li>
          <li>
            Your account and its data are permanently deleted {DELETION.graceDays} days after your request.
            Until then nothing is erased, and you can change your mind: sign in and press{' '}
            <strong>Cancel deletion</strong>. Signing in alone does not cancel it.
          </li>
          <li>When the deletion is done, we email you to confirm it. It cannot be undone.</li>
        </ul>

        <h2>If you cannot sign in</h2>
        <p>
          Forgot your password? <Link to="/forgot-password">Reset it</Link>, then follow the steps above.
        </p>
        <p>
          If you still cannot sign in, email <a href={mail}>{CONTACT.email}</a> from the email address on
          your account and ask us to delete it. We reply to that address to confirm the request is yours,
          then delete the account and the same data listed below, and email you when it is done. This is
          completed within {DELETION.graceDays} days of your request. {CONTACT.reply}
        </p>

        <h2>What is deleted</h2>
        <ul>
          <li>
            <strong>Your account</strong>: email address, display name, profile picture, password hash,
            two-factor setup, sign-in sessions, saved device sign-ins, notification registrations,
            preferences and your sign-in and activity history.
          </li>
          <li>
            <strong>Your journal and notebook</strong>: trades, positions, daily notes, notes and folders,
            every image and file attached to them, imported documents and emails, voice-note transcripts,
            templates, and any share links or published pages (they stop working).
          </li>
          <li>
            <strong>Brokerage connections</strong>: the connection is revoked at SnapTrade, and the
            positions, balances and transactions we imported, and the encrypted connection key, are
            deleted.
          </li>
          <li>
            <strong>Watchlists, tags, alerts and saved work</strong>: watchlists, flags and colour tags,
            price and scan alerts, alert webhooks, saved indicators and formulas, and your own data series.
          </li>
          <li>
            <strong>AI and voice history</strong>: Compass and assistant conversations, coaching reviews,
            AI Search threads and saved answers, voice transcripts, and the search index built from your
            notes.
          </li>
          <li>
            <strong>Community</strong>: your profile, votes, reactions, bookmarks, notifications and the
            images you uploaded.
          </li>
          <li><strong>Support</strong>: your support conversations and the images attached to them.</li>
          <li><strong>Study</strong>: your progress, answers, badges and game runs.</li>
          <li>
            <strong>Your plan</strong>: a paid plan bought on our website is cancelled when the account is
            deleted. Time already paid for is not refunded. If you pay for a plan through another billing
            service, cancel that billing where you started it.
          </li>
        </ul>

        <h2>What is kept, and for how long</h2>
        <ul>
          <li>
            <strong>Community posts.</strong> Posts and chat messages you wrote in the community stay, so
            the conversations other members replied to still read. They are shown as from a "Former
            member", with your name, your account and your images removed. To have a post removed, email
            us before or after you delete your account.
          </li>
          <li>
            <strong>Records with your identity removed.</strong> Page-view counts and feedback you sent us
            are kept without your account number or email address. Totals that count toward limits shared
            by all members (for example the day's AI usage) keep their amounts but not your identity. These
            no longer identify you and are kept indefinitely.
          </li>
          <li>
            <strong>A deletion marker.</strong> We keep your internal account number and the time of
            deletion, and nothing else, indefinitely. It is what makes sure a restored backup can never
            bring a deleted account back.
          </li>
          <li>
            <strong>Backups.</strong> Encrypted backup copies made before the deletion can still hold your
            data. They are overwritten within {DELETION.backupDays} days. If a backup is ever restored,
            deleted accounts are deleted from it again automatically.
          </li>
          <li>
            <strong>Not yet removed automatically.</strong> A few records kept outside the main account
            database are not erased by the automatic deletion yet: saved chart layouts and their history,
            saved colour themes, ratings and notes you left on Morning Wire sections and chart patterns,
            your progress and notes on education videos, and technical error and usage logs that carry your
            account number. Say so in your request, or email <a href={mail}>{CONTACT.email}</a> at any time,
            and we remove them by hand within {DELETION.graceDays} days.
          </li>
          <li>
            <strong>Records held by others.</strong> Our payment provider keeps records of past payments as
            the law requires. Content you chose to send to an AI feature may be kept by that AI provider
            for up to 30 days under its own terms. Emails you sent us stay in our mailbox until you ask us
            to delete them.
          </li>
        </ul>

        <h2>Delete some data without deleting your account</h2>
        <p>
          You can delete notes, trades, watchlists and alerts yourself in the app at any time, and
          disconnect a brokerage in Settings. A deleted note stays in Trash for 30 days, then is
          removed permanently. For anything else, email <a href={mail}>{CONTACT.email}</a>.
        </p>

        <h2>More</h2>
        <ul>
          <li><Link to="/privacy">Privacy Policy</Link></li>
          <li><Link to="/help">Help and support</Link></li>
        </ul>
      </div>
    </div>
  )
}
