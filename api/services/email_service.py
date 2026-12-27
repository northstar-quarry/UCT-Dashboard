"""
Email service — Resend integration for transactional emails.
Dark-themed HTML templates matching UCT dashboard branding.
"""

import os
import re
import logging
import contextlib
import contextvars
import concurrent.futures

logger = logging.getLogger(__name__)

# Bound every Resend send. The SDK wraps `requests` with no timeout, so a hung
# Resend/network call would block the CALLER indefinitely — and callers include the
# offloaded alert-check thread (whose lock would then never release) and various
# schedulers. Running the send in this pool and joining with a timeout guarantees the
# caller returns within the window even if the underlying request lingers.
_SEND_POOL = concurrent.futures.ThreadPoolExecutor(max_workers=4, thread_name_prefix="email-send")
_SEND_TIMEOUT_S = 10.0

RESEND_API_KEY = os.environ.get("RESEND_API_KEY")
FROM_EMAIL = os.environ.get("FROM_EMAIL", "UCT Intelligence <noreply@uctintelligence.com>")

_resend = None

if RESEND_API_KEY:
    try:
        import resend
        resend.api_key = RESEND_API_KEY
        _resend = resend
        logger.info("[email] Resend configured")
    except ImportError:
        logger.warning("[email] resend package not installed — emails disabled")
else:
    logger.warning("[email] RESEND_API_KEY not set — emails disabled")


# ── Core send ────────────────────────────────────────────────────────────────

# Special-use domains that can never receive mail (RFC 2606, RFC 6761, RFC 8375,
# and .local for mDNS). A send to one always bounces, and a bounce still spends
# the Resend quota and the sending domain's reputation. The synthetic smoke
# account (smoke@uctintelligence.internal) is unroutable BY DESIGN, and on
# 2026-09-23 its watchlist alerts were part of what exhausted the daily quota
# that password resets and verification emails share.
_UNROUTABLE_TLDS = ("internal", "invalid", "test", "example", "localhost", "local")


def is_unroutable(address: str) -> bool:
    """True when the address's domain is a special-use name no mail can reach."""
    domain = (address or "").rsplit("@", 1)[-1].strip().strip("<>").rstrip(".").lower()
    return domain.rsplit(".", 1)[-1] in _UNROUTABLE_TLDS


# ⛔ A SUPPORT REPLY'S LOG LINES NEVER CARRY THE MEMBER. Its subject line is made from the first line of the
# member's own report, and the address is theirs: until 2026-12-26 both were written to the log on every reply.
# While this is set, send_email's lines say what is set here in place of the subject and mask the address. A
# context variable and not a parameter: send_email(to, subject, html) is called, and stood in for, with those
# three arguments in many places. Every other email logs what it always did.
# The value: (what the lines call the email, the member's words a provider could repeat back in an error).
_LOGGED_AS: contextvars.ContextVar = contextvars.ContextVar("email_logged_as", default=None)
_CONVERSATION_LABEL = re.compile(r"[A-Za-z]{1,20} [0-9]{1,12}")       # "Report 1042": a kind and a number
# An address standing in running text (an error a provider words). The same pattern support_notices masks with
# (EMAIL_PATTERN there), written here and not imported: this module is in the bars-api service's import closure
# and support_notices must not be (tests/test_bars_api_closure.py). tests/test_support_finish.py holds the two
# equal, so they cannot drift apart.
_ADDRESS_IN_TEXT = re.compile(r"\S{1,64}@\S{1,255}")


def masked_address(address: str) -> str:
    """The first letter, three stars and the domain ("s***@local.dev"). Enough to tell two members apart in
    a log, and not an address anybody could write to."""
    local, at, domain = str(address or "").strip().strip("<>").rpartition("@")
    if not at or not domain:
        return "***"
    return f"{local[:1]}***@{domain}"


def _logged_error(e: BaseException, members_words: tuple) -> str:
    """What a failed send says in a masked log line: the error's kind and its words, with any address in them
    masked and the member's words taken out (a provider can repeat either back). Longest first, so the whole
    subject line goes before the part of it the member typed."""
    said = str(e)[:400]
    for words in sorted({w for w in members_words if w}, key=len, reverse=True):
        said = said.replace(words, "(subject)")
    return f"{type(e).__name__}: {_ADDRESS_IN_TEXT.sub('(email)', said)[:200]}"


# ⛔ A WAIT THAT RAN OUT IS NOT A SEND THAT FAILED (2026-12-26 review). send_email stops waiting after
# _SEND_TIMEOUT_S and answers False, but the job is still in the pool and may deliver a moment later. A support
# reply stored that False as "failed", the owner pressed "Send the email again", and the member could be sent
# the reply twice. A caller that has to know holds still_sending() open around its send: when the wait runs out
# the job is left there, and how the job ends is the true result (job_went). Every other caller is answered
# what it always was: False, and nothing more.
# A request timeout on the provider's client does not settle it, which is why this is here. Newer versions of
# the client take one (resend.RequestsClient(timeout=...), 30 seconds unless told otherwise), but
# requirements.txt does not pin the client to such a version, that timeout is per read and not for the whole
# request, and the ten seconds above also cover the time a job waits for a free worker.
_STILL_SENDING: contextvars.ContextVar = contextvars.ContextVar("email_still_sending", default=None)


@contextlib.contextmanager
def still_sending():
    """Around one send. The list it gives holds that send's job when send_email's wait ran out with the job
    still going (a concurrent.futures.Future); it is empty when the send ended in time or was never started."""
    jobs: list = []
    held = _STILL_SENDING.set(jobs)
    try:
        yield jobs
    finally:
        _STILL_SENDING.reset(held)


def job_went(job) -> bool:
    """Whether a send job that has ended delivered: the provider took it without an error."""
    return not job.cancelled() and job.exception() is None


def send_email(to: str, subject: str, html: str) -> bool:
    """Send an email via Resend. Returns True on success, False on failure.

    False is also the answer when the wait ran out and the send is still going: see still_sending."""
    logged_as = _LOGGED_AS.get()
    what, who = (logged_as[0], masked_address(to)) if logged_as else (f"'{subject}'", to)
    if is_unroutable(to):
        logger.info(f"[email] Not sending {what} to {who}: the domain cannot receive mail")
        return False
    if not _resend:
        logger.warning(f"[email] Skipping email to {who} (Resend not configured)")
        return False

    def _do():
        _resend.Emails.send({
            "from": FROM_EMAIL,
            "to": [to],
            "subject": subject,
            "html": html,
        })

    try:
        job = _SEND_POOL.submit(_do)        # inside the try, as it always was: a pool that takes no more is a False
        job.result(timeout=_SEND_TIMEOUT_S)
        logger.info(f"[email] Sent {what} to {who}")
        return True
    except concurrent.futures.TimeoutError:
        logger.error(f"[email] Timed out (>{_SEND_TIMEOUT_S}s) sending {what} to {who}")
        jobs = _STILL_SENDING.get()
        if jobs is not None:
            jobs.append(job)        # the caller asked for it: the job goes on, and its end is the true result
        return False
    except Exception as e:
        logger.error(f"[email] Failed to send {what} to {who}: "
                     f"{_logged_error(e, (subject, *logged_as[1])) if logged_as else e}")
        return False


# ── HTML wrapper ─────────────────────────────────────────────────────────────

def _wrap_html(content: str) -> str:
    """Wrap content in the standard UCT email template."""
    return f"""\
<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"></head>
<body style="margin:0;padding:0;background-color:#0e0f0d;font-family:'Instrument Sans',Helvetica,Arial,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background-color:#0e0f0d;padding:40px 20px;">
    <tr><td align="center">
      <table width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background-color:#161716;border:1px solid #2a2b28;border-radius:10px;padding:36px 32px;">
        <tr><td align="center" style="padding-bottom:28px;">
          <span style="font-size:18px;font-weight:800;color:#c9a84c;letter-spacing:4px;text-decoration:none;">UCT</span>
        </td></tr>
        <tr><td>
          {content}
        </td></tr>
        <tr><td align="center" style="padding-top:32px;border-top:1px solid #2a2b28;margin-top:24px;">
          <p style="font-size:11px;color:#6b6a60;margin:24px 0 0 0;">UCT Intelligence &mdash; uctintelligence.com</p>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>"""


def _button_html(url: str, text: str) -> str:
    """Gold CTA button."""
    return f"""\
<table cellpadding="0" cellspacing="0" style="margin:24px auto;">
  <tr><td align="center" style="background-color:#c9a84c;border-radius:6px;padding:12px 32px;">
    <a href="{url}" style="color:#0e0f0d;font-size:14px;font-weight:600;text-decoration:none;display:inline-block;">{text}</a>
  </td></tr>
</table>"""


# ── Template functions ───────────────────────────────────────────────────────

def send_verification_email(email: str, token: str, base_url: str) -> bool:
    url = f"{base_url}/verify-email?token={token}"
    html = _wrap_html(f"""\
<h1 style="font-size:20px;font-weight:600;color:#e8e6df;text-align:center;margin:0 0 4px 0;">Verify your email</h1>
<p style="font-size:13px;color:#a8a290;text-align:center;margin:0 0 24px 0;">Click the button below to confirm your email address.</p>
{_button_html(url, "Verify Email")}
<p style="font-size:12px;color:#6b6a60;text-align:center;margin:16px 0 0 0;">This link expires in 24 hours. If you didn't create an account, ignore this email.</p>""")
    return send_email(email, "Verify your email — UCT Intelligence", html)


def send_password_reset_email(email: str, token: str, base_url: str) -> bool:
    url = f"{base_url}/reset-password?token={token}"
    html = _wrap_html(f"""\
<h1 style="font-size:20px;font-weight:600;color:#e8e6df;text-align:center;margin:0 0 4px 0;">Reset your password</h1>
<p style="font-size:13px;color:#a8a290;text-align:center;margin:0 0 24px 0;">We received a request to reset your password.</p>
{_button_html(url, "Reset Password")}
<p style="font-size:12px;color:#6b6a60;text-align:center;margin:16px 0 0 0;">This link expires in 1 hour. If you didn't request this, ignore this email.</p>""")
    return send_email(email, "Reset your password — UCT Intelligence", html)


def send_welcome_email(email: str, display_name: str) -> bool:
    greeting = display_name or "there"
    html = _wrap_html(f"""\
<h1 style="font-size:20px;font-weight:600;color:#e8e6df;text-align:center;margin:0 0 4px 0;">Welcome to UCT Intelligence</h1>
<p style="font-size:14px;color:#a8a290;text-align:center;margin:0 0 24px 0;">Hey {greeting}, your email has been verified.</p>
<p style="font-size:13px;color:#a8a290;line-height:1.6;margin:0 0 8px 0;">You now have full access to:</p>
<ul style="font-size:13px;color:#a8a290;line-height:1.8;padding-left:20px;margin:0 0 16px 0;">
  <li>Daily Morning Wire &amp; market analysis</li>
  <li>UCT 20 Leadership Portfolio</li>
  <li>Real-time breadth monitoring</li>
  <li>Scanner &amp; screener tools</li>
</ul>
<p style="font-size:13px;color:#c9a84c;text-align:center;font-weight:500;margin:8px 0 0 0;">Good trading.</p>""")
    return send_email(email, "Welcome to UCT Intelligence", html)


def send_waitlist_confirmation(email: str) -> bool:
    """Sent once when someone joins the pre-launch list from the COMING SOON
    page. Deliberately short — it confirms and gets out of the way."""
    html = _wrap_html("""\
<h1 style="font-size:20px;font-weight:600;color:#e8e6df;text-align:center;margin:0 0 4px 0;">You're on the list</h1>
<p style="font-size:14px;color:#a8a290;text-align:center;margin:0 0 24px 0;">We'll email you the morning the desk opens.</p>
<p style="font-size:13px;color:#a8a290;line-height:1.7;margin:0 0 16px 0;">UCT Intelligence is a daily intelligence desk for traders &mdash; the Morning Wire at 7:35, the UCT&nbsp;20, live market breadth, and a coach that reviews every trade you take.</p>
<p style="font-size:13px;color:#a8a290;line-height:1.7;margin:0 0 20px 0;">Until then we'll keep it to launch news and the occasional update. Nothing else.</p>
<table width="100%" cellpadding="0" cellspacing="0" style="border-top:1px solid #2a2b28;margin:0 0 4px 0;"><tr><td style="padding-top:20px;">
  <p style="font-size:11px;font-weight:700;letter-spacing:2.4px;text-transform:uppercase;color:#c9a84c;margin:0 0 8px 0;">Founder access</p>
  <p style="font-size:13px;color:#a8a290;line-height:1.7;margin:0 0 12px 0;">Founder access is open now, at a rate locked for as long as you stay. If you want in before the doors open, reach out:</p>
  <p style="font-size:13px;color:#a8a290;line-height:1.9;margin:0;">
    X &mdash; <a href="https://x.com/TSDR_Trading" style="color:#e8e6df;">@TSDR_Trading</a> or <a href="https://x.com/Braczyy" style="color:#e8e6df;">@Braczyy</a><br>
    Email &mdash; <a href="mailto:patrick@uctintelligence.com" style="color:#e8e6df;">patrick@uctintelligence.com</a><br>
    Call or text &mdash; <a href="tel:+16127300632" style="color:#e8e6df;">(612) 730-0632</a>
  </p>
</td></tr></table>
<p style="font-size:13px;color:#c9a84c;text-align:center;font-weight:500;margin:24px 0 0 0;">Navigate the market, effectively.</p>""")
    return send_email(email, "You're on the list — UCT Intelligence", html)


def send_broker_reconnect_email(email: str, display_name: str, brokerage: str) -> bool:
    """One-per-incident nudge when a member's brokerage connection breaks —
    the only broker-sync email members ever receive (transient failures never
    email; see journal_two/broker/notifications.py)."""
    greeting = display_name or "there"
    url = "https://uctintelligence.com/settings"
    html = _wrap_html(f"""\
<h1 style="font-size:20px;font-weight:600;color:#e8e6df;text-align:center;margin:0 0 4px 0;">Reconnect your brokerage</h1>
<p style="font-size:14px;color:#a8a290;text-align:center;margin:0 0 24px 0;">Hey {greeting}, your {brokerage} connection stopped syncing and needs to be re-authorized.</p>
<p style="font-size:13px;color:#a8a290;line-height:1.6;margin:0 0 8px 0;">Your journal won't receive new trades until it's reconnected. It takes one click:</p>
{_button_html(url, "Reconnect in Settings")}
<p style="font-size:12px;color:#6b6a60;text-align:center;margin:16px 0 0 0;">This usually happens after a password change at your broker or an expired authorization. You can review your connections anytime in Settings.</p>""")
    return send_email(email, "Action needed: reconnect your brokerage — UCT Intelligence", html)


def send_support_reply_email(email: str, display_name: str, ticket_subject: str, reply_text: str, url: str,
                             label: str = "", fixed: bool = False) -> bool:
    """The team replied to a member's conversation. The reply's first lines are quoted so the member can read it in
    the email; the button opens the conversation. Everything the member or an admin typed is HTML-escaped.

    `label` is what the member's own pages call the conversation: its kind and number ("Report 1042", "Idea 1042",
    "Question 1042", "Message 1042": auth_service.member_label). ⛔ The email says that and never "ticket",
    "resolved" or "in progress": a member reads one name for it everywhere.

    It says each thing once: the heading names the conversation ("Report 1042: we replied"), the next line greets,
    the reply follows. The member's own first words are in the SUBJECT LINE only, cut the one way every subject
    made from words is cut (support_notices.subject_from_words). ⛔ No em dash in the subject or in anything
    written here. (The frame every email shares, _wrap_html, is not this function's to change.)

    `fixed` (Release 5): this reply closed the report as fixed. The subject line is then "Fixed: Report 1042"
    and the heading "Your report is fixed"; the reply's words, the button and the link are what they always are.

    ⛔ The log never carries this email's subject or the member's address (_LOGGED_AS): a line reads
    "Sent support reply (Report 1042) to s***@local.dev"."""
    import html as _html
    from api.services.support_notices import subject_from_words
    greeting = _html.escape(display_name or "there")
    plain_subject = subject_from_words((ticket_subject or "").removeprefix("[URGENT] "))
    label = (label or "").strip()
    heading = f"{_html.escape(label)}: we replied" if label else "We replied"
    if fixed:
        heading = "Your report is fixed"
    text = (reply_text or "").strip()
    excerpt = text if len(text) <= 600 else text[:600].rsplit(" ", 1)[0] + chr(0x2026)
    body = _html.escape(excerpt).replace("\n", "<br>")
    html = _wrap_html(f"""\
<h1 style="font-size:20px;font-weight:600;color:#e8e6df;text-align:center;margin:0 0 4px 0;">{heading}</h1>
<p style="font-size:14px;color:#a8a290;text-align:center;margin:0 0 24px 0;">Hey {greeting}, here is our reply.</p>
<div style="font-size:13px;color:#d8d5cc;line-height:1.65;background:#1c1d1b;border-radius:8px;padding:14px 16px;margin:0 0 8px 0;">{body}</div>
{_button_html(url, "Open the conversation")}
<p style="font-size:12px;color:#6b6a60;text-align:center;margin:16px 0 0 0;">Reply in the app. We don&rsquo;t read replies to this email.</p>""")
    if fixed:
        subject_line = f"Fixed: {label or 'your report'}"
    else:
        about = ": ".join(part for part in (label, plain_subject) if part) or "your message"
        subject_line = f"Re: {about}"
    # The number, when the label is one ("Report 1042"); a label of any other shape is not written to the log.
    numbered = f" ({label})" if _CONVERSATION_LABEL.fullmatch(label or "") else ""
    logged = _LOGGED_AS.set(("support reply" + numbered, (plain_subject, str(ticket_subject or "").strip())))
    try:
        return send_email(email, subject_line, html)
    finally:
        _LOGGED_AS.reset(logged)


def send_subscription_confirmation(email: str, display_name: str) -> bool:
    greeting = display_name or "there"
    html = _wrap_html(f"""\
<h1 style="font-size:20px;font-weight:600;color:#e8e6df;text-align:center;margin:0 0 4px 0;">Subscription confirmed</h1>
<p style="font-size:14px;color:#a8a290;text-align:center;margin:0 0 24px 0;">Hey {greeting}, your Pro subscription is now active.</p>
<p style="font-size:13px;color:#a8a290;line-height:1.6;margin:0 0 16px 0;">You have unlimited access to every tool in the dashboard. Manage your billing anytime from Settings.</p>
<p style="font-size:13px;color:#c9a84c;text-align:center;font-weight:500;margin:8px 0 0 0;">Welcome to the team.</p>""")
    return send_email(email, "Pro subscription confirmed — UCT Intelligence", html)
