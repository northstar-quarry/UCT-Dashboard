# Sign-in screens in UCT Signature, with the living mark (design, 2026-12-05)

**Owner's pick:** gallery design **D5** (A2's Signature window + the compass mark huge on the left,
"focus pull" intro, then a prominent breath and a slow ring turn). Chosen by eye from a localhost
gallery of 52 options (`C:\Users\Patrick\uct-mockups\auth-signature`). Owner approved improvements
1-6 below and said to ship it: "sure lets do all of that and finalize it and make it live".

## Why
Members meet these screens first from launch (Jan 1 2027). Today they use the pre-Signature look:
a gold "UCT" text wordmark, a solid gold button, green links and focus rings, title-case words, and a
signup line promising a free account that no longer exists (no free pages since 2026-10-02).

## Scope
Every page that renders `AuthForm.module.css` and that a member sees: Login (and its two-factor step),
Signup, ForgotPassword, ResetPassword, VerifyEmail, VerifyPending, Subscribe. SmokeLogin (admin-only)
keeps working on the same stylesheet but gets no shell. Out of scope: the intro animation
(`components/intro`), the Notebook tours, Subscribe's offer content and pricing copy.

## Design
- **Shell** (`components/auth/AuthShell.jsx`): the page, the background mark, the Signature window
  (lockup = compass mark + "Uncharted Territory"), a quiet Terms · Privacy line under the window.
- **Window** (UCT Signature, `docs/uct-signature-style.md`): panel `#111214`, 1px `#383b41`,
  radius 12, window shadow; inputs in `#0f1012` wells, radius 7; labels 12.5/600 `#c9c6be`;
  heading 22/700 `#f8f7f3`; hints faint; primary action a **solid white** button (`#f8f7f3`, dark
  ink); text links `#ededed`; errors a quiet red card. **No gold anywhere** on these screens.
  Sentence case everywhere ("Log in", "Create account", "Send reset link").
- **Mark**: the real geometry (UTMark), full colour, about a quarter strength, in three layers:
  the ring (turns), the points and candle (hold), wrapped in a breathing layer.
  - Intro (D5 "focus pull"): out of a soft blur, slightly large and dim, into sharp focus (1.8 s),
    then each arc flares once in turn.
  - Idle: a 6 s breath (strength and a 5% swell) and the ring turning once every 120 s.
  - Success (owner item 6): on a correct login the mark swells and brightens for ~0.35 s, then the
    app opens.
- **Form upgrades**: Show/Hide on passwords; the "At least 8 characters" soft square ticks live on
  Signup and Reset; the cursor starts in the first field; a spinner + "Logging in…" while working;
  Signup's Terms/Privacy line; reset asks for the new password twice as before.
- **Copy**: Signup subtitle "It takes a minute. You'll choose your plan next."; Login "Welcome back /
  Log in to UCT Intelligence."; footers "New to UCT? Create an account" (pre-launch still "Join the
  launch list", unchanged logic).

## The five approved improvements
1. **The intro plays once per visit** (sessionStorage). Moving between the sign-in screens keeps
   the mark idling; it never replays.
2. **Cheap to run**: the idle uses only `transform` and `opacity` on whole layers (the ring is its
   own layer, so turning it does not repaint the SVG). Blur and brightness are used only in the one
   intro.
3. **Never in the way**: the form is usable from the first frame; motion is decoration only.
   `prefers-reduced-motion` shows the mark still, with no intro and no success flare delay.
4. **Sizes**: logo left and window right only on wide landscape screens (>= 1100px); everything
   narrower (phones, tablets, small laptops) centres both. The mark's size is capped on very wide
   monitors.
5. **Always dark**: the screens define their own Signature colours, so the light theme does not
   change them (`color-scheme: dark`).

## Approaches considered
- **Restyle the shared stylesheet only** (no shell): least code, but the mark would be duplicated in
  seven pages and the intro could not be shared. Rejected.
- **A shared shell component (chosen)**: one place for the mark, the once-per-visit rule and the
  layout; pages keep their own logic untouched.
- **One route with nested screens** (so the mark never remounts): smoothest, but it rewrites the
  routing and the guards (`PublicOnly`, `PreLaunchGate`) around sign-in. Not worth the risk.

## Rails
- `AuthForm.contrast.test.js` is rewritten for the new look: the primary button, links and text clear
  4.5:1 on the window, and the touch-tier 44px floors stay. (Its "gold pair" rail is retired with the
  gold button, by owner choice of a white primary.)
- Login tests keep passing unchanged in substance (routing on `paid_equiv`, the two-factor step).
- New: the shell plays the intro only once per visit; reduced motion renders no intro; Show/Hide.
