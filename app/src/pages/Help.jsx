// The PUBLIC help page (App Store guideline 1.5: the Support URL must show a way to contact us to a
// signed-out visitor; audit rank 4). App Store Connect's Support URL is https://uctintelligence.com/help.
//
// ⛔ Outside <AuthGuard/> and outside <NoSaleInApp/> (App.jsx), the same class as /terms and /privacy: static
// text, no member data, no prices, no link to buy, so it renders the same signed in, signed out, in a browser
// and inside the iOS app. /support stays the signed-in ticket desk and links here for the public facts.
// Contact facts live in CONTACT below; Help.test.jsx holds them equal to the Privacy Policy's.
import { Link } from 'react-router-dom'
import styles from './Legal.module.css'
import { platformCopy } from '../lib/appPlatformCopy'

export const CONTACT = Object.freeze({
  email: 'patrick@uctintelligence.com',
  operator: 'Uncharted Territory LLC',
  where: 'Minnesota, USA',
  reply: 'We reply within one business day.',
})

export default function Help() {
  const mail = `mailto:${CONTACT.email}`
  // Inside the iPhone app the page names only the iPhone and iPad app, inside Android only Android (App Store 2.3.10,
  // lib/appPlatformCopy.js); the website keeps every app.
  const pc = platformCopy()
  return (
    <div className={styles.page}>
      <Link to="/" className={styles.backLink}>&larr; Back to home</Link>
      <h1 className={styles.heading}>Help and support</h1>
      <p className={styles.subheading}>UCT Intelligence, {pc.where}</p>

      <div className={styles.prose}>
        <h2>Contact us</h2>
        <p>
          Email <a href={mail}>{CONTACT.email}</a> about anything: your account, signing in, a bug, a
          question about a feature, privacy, or content you want to report. {CONTACT.reply}
        </p>
        <p>
          Signed-in members can also open a support conversation from <Link to="/support">Support</Link> in the
          app or on the website.
        </p>

        <h2>What UCT Intelligence is</h2>
        <p>
          UCT Intelligence is a market research and education service for active stock market participants:
          the daily Morning Wire, charts, market breadth, scanners, theme tracking, alerts, and a trade journal
          and research notebook. {pc.inApp ? 'This app is' : 'The iPhone, iPad and Android apps are'} for members: sign in
          with your UCT Intelligence account.
        </p>
        <p>
          UCT Intelligence is not a broker. It executes no trades, holds no money, and gives no personalized
          investment advice. Everything in it is for information and education.
        </p>

        <h2>Signing in</h2>
        <ul>
          <li>Forgot your password? Use <Link to="/forgot-password">Reset password</Link> on the sign-in screen.</li>
          <li>
            In {pc.inApp ? 'this app' : pc.apps} you can require {pc.unlock} to open the app: Settings &gt; Account &amp; security &gt; App lock.
          </li>
        </ul>

        <h2>Delete your account</h2>
        <p>
          In the app or on the website, go to <strong>Settings &gt; Account &amp; security &gt; Delete
          account</strong>. You can also email <a href={mail}>{CONTACT.email}</a> from the address on your
          account. Your account and its data are deleted within 30 days of your request, as described in
          the <Link to="/privacy">Privacy Policy</Link>. The full steps, what is deleted and what is kept:{' '}
          <Link to="/delete-account">Delete your account</Link>.
        </p>

        <h2>Report content or a member</h2>
        <p>
          Use Report on the message or post in Community, or email <a href={mail}>{CONTACT.email}</a> with
          a link or a screenshot. We review reports within 24 hours.
        </p>

        <h2>Legal</h2>
        <ul>
          <li><Link to="/terms">Terms of Service</Link></li>
          <li><Link to="/privacy">Privacy Policy</Link></li>
          <li><Link to="/delete-account">Delete your account and data</Link></li>
        </ul>
        <p>
          UCT Intelligence is operated by {CONTACT.operator} ({CONTACT.where}).
        </p>
      </div>
    </div>
  )
}
