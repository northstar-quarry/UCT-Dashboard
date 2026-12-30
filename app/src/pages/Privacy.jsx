import { Link } from 'react-router-dom'
import styles from './Legal.module.css'
import { platformCopy } from '../lib/appPlatformCopy'

// Inside a phone app the policy names only that app (App Store 2.3.10; lib/appPlatformCopy.js). The browser and the
// desktop app read the whole policy, every app named, as before.
export default function Privacy() {
  const pc = platformCopy()
  return (
    <div className={styles.page}>
      <Link to="/" className={styles.backLink}>&larr; Back to home</Link>
      <h1 className={styles.heading}>Privacy Policy</h1>
      <p className={styles.subheading}>Last updated: December 29, 2026</p>

      <div className={styles.prose}>
        <h2>Who we are</h2>
        <p>
          UCT Intelligence ("the Service") is operated by Uncharted Territory LLC, Minnesota, USA ("we", "us",
          "our"). This policy covers the website, the desktop app and {pc.apps}. Questions about
          it, or about your data, go to{' '}
          <a href="mailto:patrick@uctintelligence.com">patrick@uctintelligence.com</a>.
        </p>

        <h2>1. Information We Collect</h2>

        <h3>Account Information</h3>
        <p>
          When you create an account, we collect your email address, display name,
          and an encrypted hash of your password. We do not store your password in
          plain text.
        </p>

        <h3>Content You Create</h3>
        <p>
          We store what you put into the Service so we can show it back to you: notebook
          notes and the images and files you attach to them (documents, audio and video
          included), trade journal entries and screenshots, a profile picture if you add one,
          posts and images you share in the community, messages you send to support,
          watchlists, alerts and settings. Audio you record or upload for dictation and voice
          notes is turned into text and is not kept; the text is. A sound you record or upload
          as your own alert sound is kept with your account until you delete it or delete your
          account.
        </p>
        <p>
          While you edit a note, the Notebook also keeps a working copy in your browser's
          local storage on your device, so your words survive a lost connection until they
          reach our servers. That copy stays on your device; you can remove it by clearing
          this site's data in your browser.
        </p>

        <h3>Reports You Send</h3>
        <p>
          A report sent from the Help menu (a problem, an idea or a question) includes what its "What we send"
          list shows before you send it: the page, symbol and timeframe, your app version and browser, your
          account, the last few pages you opened and any requests that failed. Apart from a picture or a
          recording you choose to add, nothing from your notes, amounts, watchlist names or passwords is sent.
        </p>
        <p>
          A picture of the page is included only if you add one. With "Hide my amounts" on, your amounts are
          covered in it. Email addresses, account numbers and password fields are always covered.
        </p>
        <p>
          A screen recording is included only if you add one. It records the browser tab you are on for up to
          30 seconds, with no sound. Nothing is recorded until you press Start and your browser asks you to
          share the tab, and you watch it before it is sent. With "Hide my amounts" on, your amounts are covered
          while it records. Everything else on the page, such as text and email addresses, is recorded as you
          see it.
        </p>
        <p>
          When a report is passed to our developers, they see its number, type and page details, not your
          name, email address, picture, recording or the words you wrote.
        </p>

        <h3>Browser Capture Extension</h3>
        <p>
          If you install the UCT Browser Capture extension, it reads the current page's
          address, its title, and the text you have selected, and only when you open the
          extension to save something. It sends that, plus any note you add, to your
          Notebook. It does not read the rest of the page, your browsing history, forms, or
          cookies. It stores one limited capture key on your device, which can only list your
          recent notes and save captures into them. It never holds your password or your UCT
          login session. You can disconnect it in the extension or revoke it in Settings.
        </p>

        <h3>Desktop App Crash Reports</h3>
        <p>
          If the desktop app, or a page inside it, crashes, the app sends a crash report to Sentry, the same
          error-monitoring service our website uses (Section 3). The report is a snapshot taken at the moment of the
          crash: the crashed process's thread stacks and the list of program files it had loaded, plus the app version
          and release channel. We add no name, email, account or page address to it, but because it is a snapshot of
          memory, it can contain fragments of what that process was handling when it crashed. Sentry uses the snapshot
          to work out where the crash happened, then deletes it and keeps only that result. To stop sending crash
          reports, turn off Send crash reports in the app's Help menu or its tray menu; crash reports then stay on
          your computer.
        </p>

        <h3>Desktop App Health Events</h3>
        <p>
          The desktop app also sends us short technical events, such as "app opened", "page failed to load", "app
          crashed", "app stopped responding", "update installed" or "first sign-in on this computer", so we can tell the
          app is working. Each event holds only the event's name, an error code from a fixed list where there is one
          (such as the kind of network error), the app version, your operating system and its version number, the time,
          and a random install ID created by the app (not an advertising or device identifier). It contains no name,
          email, account, page address or content. We store the install ID only in scrambled (hashed) form, so we can
          count how many computers have the same problem, and we delete these events after 90 days. Turning off Send
          crash reports does not stop these events.
        </p>

        <h3>Brokerage Data</h3>
        <p>
          If you choose to connect a brokerage account, the connection runs through
          SnapTrade. We receive read-only account data (positions, balances, and
          transactions) so we can import your trades. We never receive or store your
          brokerage login credentials, and the connection key we hold is encrypted at rest.
          The connection cannot place trades or move money. If you use AI coaching, the trades
          and positions it reviews, including imported ones, are sent to our AI provider as
          described in Section 3. You can disconnect at any time from Settings.
        </p>

        <h3>Activity Data</h3>
        <p>
          We record which pages you visit and account activity such as sign-ins (including
          the IP address used). These records are linked to your account and are used for
          security, support, and improving the Service. We do not use them for advertising
          and we do not sell them.
        </p>

        <h3>Payment Information</h3>
        <p>
          Payments for website plans are processed by our payment provider on the website; {pc.apps}{' '}
          {pc.inApp ? 'does' : 'do'} not sell plans or take payments. We do not store your
          card number, bank account or other payment credentials on our servers; we receive only
          a customer reference and the status of your plan.
        </p>

        <h2>2. How We Use Your Information</h2>
        <ul>
          <li>To provide and maintain the Service</li>
          <li>To manage your account and plan</li>
          <li>To run the AI features you choose to use, such as asking questions of your notes or getting coaching on your trades</li>
          <li>To send transactional emails (account verification, password resets, billing receipts, service notices) and the alerts and digests you turn on</li>
          <li>To improve the Service</li>
          <li>To detect and prevent fraud or abuse</li>
        </ul>
        <p>We do not sell, rent, or share your personal information with third parties for marketing purposes.</p>
        <p>
          We use the email address on your account only for your account, service notices, the alerts and
          digests you turn on, and support. We do not send marketing email to it, and creating an account
          (on the website or in an app) never signs you up for a mailing list.
        </p>

        <h2>3. Service Providers</h2>
        <p>We use the following service providers to operate the Service:</p>
        <ul>
          <li><strong>Stripe</strong> — payment processing for plans bought on the website</li>
          <li><strong>Resend</strong> — email delivery (verification, password resets, alerts and digests you turn on)</li>
          <li><strong>Railway</strong> — application hosting; our databases run on Railway</li>
          <li><strong>Cloudflare</strong> — network delivery and security for our website, storage for backups of our account database (Cloudflare R2), and, if you use your Notebook email address, receiving those emails and passing them to us (Cloudflare Email Routing and Workers)</li>
          <li>
            <strong>Anthropic</strong> — powers our AI features, including Ask Notebook,
            writing help in the Notebook, voice-note summaries, Compass coaching, and trade reviews. When you use one of these features, the
            content it needs (for example, your question and the notes or journal entries
            it draws on) is sent to Anthropic to produce the answer.
          </li>
          <li>
            <strong>OpenAI</strong> — powers voice features: transcribing your dictation
            and the voice notes you record or upload, voice conversations with Compass,
            cleaning up transcripts, and searching your voice-assistant history. It also
            powers searching your notes by meaning: the text of your notes is sent to OpenAI to
            build a search index that only your account can query. The audio or text involved is sent to OpenAI.
          </li>
          <li>
            <strong>Perplexity</strong> — when you ask Compass to research a question on the
            web, the research question is sent to Perplexity. When you use AI Search, your
            question, or a search query built from it, is sent to Perplexity too. Your notes and
            journal are not.
          </li>
          <li><strong>SnapTrade</strong> — brokerage connections, only if you connect a broker</li>
          <li><strong>Discord</strong> — our private staff channel: a short notice with your email address is posted there when you create an account or your plan changes. When you send a report or a support message, a short notice with your first name and the first line of your message is posted there; your email address is not included. If you use our chart command or our report command in a Discord server, Discord also sends us your Discord ID and what you typed. A report sent through Discord is not linked to an app account</li>
          {pc.platform !== 'android' && <li><strong>Apple</strong> — delivers push notifications to {pc.platform === 'ios' ? 'this app' : 'the iPhone and iPad app'} (Apple Push Notification service), only if you allow notifications</li>}
          {pc.platform !== 'ios' && <li><strong>Google</strong> — delivers push notifications to {pc.platform === 'android' ? 'this app' : 'the Android app'} (Firebase Cloud Messaging), only if you allow notifications; it receives a device token and the notification itself</li>}
          <li><strong>Sentry</strong> — error monitoring: crash reports from {pc.apps} and the desktop app, and error reports from the website with personal details removed first (no account, email, IP address or page content); set not to store IP addresses</li>
        </ul>
        <p>
          Under their commercial API terms, Anthropic and OpenAI do not use the content we
          send them to train their models. Both may keep API data for a limited period to
          monitor for abuse (OpenAI states up to 30 days); we rely on these published terms and
          do not have a separate zero-data-retention agreement with either company. Audio you
          upload for a voice note is held on our servers only until it is transcribed, and is
          never stored in your notes. Each provider has its own privacy policy governing how it
          handles data, and we share only what each one needs to do its job. If you give an AI
          feature an image or a document (for example a chart screenshot, or a file for the voice
          assistant to read), it is sent to the provider that powers that feature.
        </p>
        <p>
          Nothing you type, say, upload or store is sent to Anthropic, OpenAI or Perplexity until you say yes: the
          first time you use an AI or voice feature, on the website or in the app, a one-time sheet names these
          providers and what goes to each, and asks you to allow it. You can turn it off at any time in Settings &gt;
          Privacy &amp; data &gt; AI features; the AI and voice features then stop sending your content.
        </p>

        <h2>4. Sharing You Control</h2>
        <ul>
          <li>
            <strong>Community sharing</strong> — if you opt in to sharing your journal with
            the community, other members can see your trades and open positions, including the
            notes you wrote on them. They are shown under your display name or, if you have not
            set one, the part of your email address before the @. Share counts and dollar
            profit and loss are never shown.
          </li>
          <li>
            <strong>Note share links</strong> — where available, if you create a share link
            for a note, anyone who has the link can read that note's title, text, and images
            without signing in, until you turn the link off. A shared note does not reveal
            your account, your other notes, or its file attachments.
          </li>
          <li>
            <strong>Published notes and folders</strong> — where available, if you publish a
            note or folder to the web, anyone with its address can read it without signing in
            until you unpublish it. Published pages ask search engines not to index them, and
            they do not show your account, your other notes, file attachments, or market data
            such as price charts; company figures you add to a note may appear.
          </li>
          <li>
            <strong>Alert destinations</strong> — if you send alerts to a service you choose,
            such as a Discord channel, we deliver the alert content there.
          </li>
        </ul>

        <h2>5. {pc.Apps}</h2>
        <p>{pc.inApp ? 'The app shows' : 'The apps show'} the same Service as the website. In addition:</p>
        <ul>
          <li>
            <strong>Push notifications</strong> — if you allow notifications, {pc.pushBy} gives the app a device token. We store it with your account so we can send the alerts you
            choose, through that company's push service. Turn notifications off in the app or in your device's
            settings, or sign out, and we stop using it.
          </li>
          <li>
            <strong>{pc.lockTitle}</strong> — if you turn on the app lock, your device checks
            your face, finger or passcode. We never receive your face data, fingerprints or passcode; the app only
            learns whether the check passed.
          </li>
          <li>
            <strong>Staying signed in</strong> — the app can keep a device sign-in credential in the device's
            secure storage ({pc.keystore}), so it can sign you back in. It never
            leaves that device except to sign you in to us, and it is removed when you sign out of the app.
          </li>
          <li>
            <strong>Crash reports</strong> — if the app crashes, a technical report (device model, operating
            system version, app version, details of the error and a random ID for that installation) is sent to
            Sentry. It does not include your name, email, account or content, and Sentry is set not to store IP
            addresses.
          </li>
          <li>
            <strong>App health</strong> — the app sends us short technical events, such as "app opened",
            "page failed to load" or "update installed", with a random install ID created by the app (not an
            advertising or device identifier), so we can tell the app is working. They contain no
            content.
          </li>
          <li>
            <strong>Microphone</strong> — only if you use a voice feature or record your own alert sound,
            and allow the microphone. Audio from a voice feature is handled as described in Section 3 (OpenAI);
            a sound you record as your own alert sound is kept with your account, as described in Section 1.
          </li>
        </ul>
        <p>{pc.inApp ? 'The app has no advertising and does not' : 'The apps have no advertising and do not'} track you across other apps or websites.</p>

        <h2>6. Cookies and Local Storage</h2>
        <p>
          We use a single httpOnly session cookie (<code>uct_session</code>) to
          maintain your login state (in {pc.apps}, the app keeps the same cookie). This cookie
          is essential for authentication and cannot be used for tracking across other websites.
        </p>
        <p>
          We also use your browser's local storage to remember preferences on your device
          and to keep the Notebook working copy described above. We do not use advertising
          cookies, analytics trackers, or any third-party tracking scripts. The measurements we
          take ourselves are the activity data described in Section 1, page-load speed timings
          that carry no account or IP address (only the country the request came from), and
          reports of errors in the page.
        </p>
        <p>
          Some pages show a video player from YouTube, a chart you chose to embed from
          TradingView, or the public profile picture of a trader's social account. When you open
          one, your browser connects to the company that serves it, which receives your IP address
          and may set its own cookies under its own privacy policy.
        </p>

        <h2>7. Data Retention</h2>
        <ul>
          <li><strong>Account data</strong> — retained as long as your account is active</li>
          <li><strong>Session tokens</strong> — expire after 30 days and are cleaned up automatically</li>
          <li><strong>Your content</strong> (notes and their unsaved drafts, trade journal, watchlists, alerts, saved AI Search answers and AI conversation history) — retained until you delete it or your account is deleted. An unsaved draft is kept so you can continue it on another device, and is removed once its words are saved, restored or discarded. A note you delete goes to Trash, where you can restore it for 30 days; after that it is removed permanently.</li>
          <li><strong>Activity data</strong> (a record of the actions you take and pages you open, including the IP address of the request) — kept for 1 year for security and support, then deleted automatically; you can ask us to delete it sooner</li>
          <li>
            <strong>Backups</strong> — we copy our account database about every six hours, and
            our other data stores and your attached files every night, and keep a rolling set of
            recent encrypted copies. Something you delete can remain in those copies for up to 14
            days before it is overwritten.
          </li>
          <li><strong>Report pictures, recordings and pictures in our replies</strong> — deleted 180 days after the conversation they belong to is closed. Reports sent through Discord are deleted 180 days after we handle them and are never kept longer than 545 days</li>
          <li><strong>Data sent to AI providers</strong> — kept by the provider only as their terms allow (see Section 3)</li>
          <li><strong>Deleted accounts</strong> — when you ask us to delete your account, your account and its data are deleted within 30 days of the request (a request made in Settings is carried out on day 30, and you can cancel it until then); copies in our backups are overwritten within 14 days after that, and a backup that is restored deletes deleted accounts again before it is used. Every part of our service that stores data under your account is erased by this deletion. What is deleted, and the few things that are kept, are listed on the <Link to="/delete-account">Delete your account</Link> page</li>
        </ul>

        <h2>8. Data Security</h2>
        <p>
          We take reasonable measures to protect your information, including encrypted
          passwords (bcrypt), httpOnly secure cookies, HTTPS-only connections, encrypted
          brokerage connection keys, and rate-limited authentication endpoints. However,
          no method of electronic storage is 100% secure.
        </p>

        <h2>9. Your Rights</h2>
        <p>You have the right to:</p>
        <ul>
          <li>Access your personal data stored by the Service</li>
          <li>Request correction of inaccurate data</li>
          <li>Request deletion of your account and associated data</li>
          <li>Export your notes, trade journal, and watchlist data</li>
          <li>Disconnect a brokerage account at any time</li>
          <li>Cancel a website plan at any time</li>
        </ul>
        <p>
          You can delete your account in Settings &gt; Account &amp; security &gt; Delete account, on the
          website or in the app, or by emailing us from the address on your account. Your account and its
          data are deleted within 30 days of your request, and we confirm by email; the steps and what is deleted
          and kept are on the <Link to="/delete-account">Delete your account</Link> page. To exercise any of these
          rights, contact us at{' '}
          <a href="mailto:patrick@uctintelligence.com">patrick@uctintelligence.com</a>. More help:{' '}
          <Link to="/help">Help and support</Link>.
        </p>

        <h2>10. Children's Privacy</h2>
        <p>
          The Service is not intended for use by anyone under the age of 18. We do not
          knowingly collect information from minors.
        </p>

        <h2>11. Changes to This Policy</h2>
        <p>
          We may update this Privacy Policy from time to time. We will notify you of
          material changes via email or through the Service. The "Last updated" date at
          the top reflects the most recent revision.
        </p>

        <h2>12. Contact</h2>
        <p>
          For privacy-related questions or requests, contact Uncharted Territory LLC at{' '}
          <a href="mailto:patrick@uctintelligence.com">patrick@uctintelligence.com</a>.
        </p>
      </div>
    </div>
  )
}
