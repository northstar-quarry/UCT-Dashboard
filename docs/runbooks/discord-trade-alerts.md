# Discord trade alerts: /entry, /exit, /trades

Code: `api/services/trade_alerts.py` (commands), `trade_alert_line.py` (a trade typed on one line),
`trade_alert_options.py` (option contracts),
`trade_alert_store.py` (the log), `trade_alert_chart.py` (the picture), `trade_alert_watch.py` (stops and the
after-the-close note). Tests: `tests/test_trade_alert*.py`. The commands run on `web`; the watch runs in web's jobs
process (`jobs_split` "trade_alert_watch"), or on the leader when there is none.

- The first answer to Discord is the finished alert text. The chart is added to the same message after it, drawn
  in the web process with Pillow. `chart-renderer` (the browser behind `/chart`) is not involved.
- If the text is not ready in `ANSWER_BUDGET_S`, the reply is deferred and turns into the alert when it is.

## What a trader can say

- **One line.** `/entry` has one box to fill, `trade`: the ticker alone, or all of it in any order, the way it is said in
  chat: `nvda 145c 1/15 stop 138 5% launchpad`, `bought 10% smh 245.30 with lod stop`. The picker reads it back with the
  live price, and its choice posts exactly what it shows. Without a date it lists the real contracts: a full date
  counts anywhere in the line, a loose one (`weekly`, `today`, `march`) only beside the strike. Words nothing else
  took become the note; `note` puts the rest of the line there. The other boxes still work, and a filled box wins.
- A number that belongs to nothing is refused, with the words it was in, and nothing is posted (`nvda stpo 138`). So are
  two stops, two contracts, a sold option, and a stop given as a place the bot cannot price (`stop 200 sma`).
- `/exit` takes a line too: `nvda half 3.10`, `nvda 145c 1/3 into strength`.
- **A stop** is a price, `LOD` or `HOD` (the regular session's low or high at that moment, on an option its stock's), or a
  distance from the price paid (`3%`). That holds wherever a stop is typed. Before the open there is no low of the day, and it says so.
  The vendor's own low and high run up to two minutes behind, so the last four minutes are read second by second (`fetch_day`).
- **The chart's timeframe** is `daily`, `1h`, `30m`, `15m` or `5m` (`hourly`, `30 min chart` and the like too), anywhere in
  the line. Unsaid, it is the one that trader chose last, in any server; Daily until they have chosen one. The read-back
  shows it. Under every private receipt (entry, add, exit, update) four buttons draw that alert's chart again in another one, with
  no new ping, and that choice is remembered too. Edit has it as a box. An exit or a redraw nobody chose a timeframe for goes one or
  more sizes up when the trade is too old to fit (`pick_tf`). Before the open the daily chart gets a flat candle for
  today at the price now. "held the daily 20ema" stays a note; `weekly chart` on its own is refused.
  Next to a comment it is still the chart ("half 30m into strength", "into strength 30m"); "held 30m" is not.
- **Post first, finish after.** The private receipt of an entry offers what the alert does not say yet: a setup and a size
  to pick, the trader's own first, and Set a stop. Each pick redraws the alert. Redraws of one alert run one at a time from
  the log, so two quick picks end with both on the picture.
- `contract` on `/entry` makes it an option: `145c 1/15`, `Jan 15 145 calls`, `435p weekly`, `80c next week`, `500p Mar`,
  or one picked from the list, which shows live prices. The entry, the exit and the result are the option's; the picture
  is the stock's chart, and `stop` is a price of the stock or of the option (below). Bought options only: a call is a bet up, a put a bet down.
  Spreads and sold premium are refused.
- **An option's stop** can be said both ways, and the number says which: `138` with NVDA at 140 is the stock's, `1.50` on a
  call bought at 2.35 is the option's, `50%` is half of what was paid. The picker reads it back ("stop 1.50 on the call")
  before anything is posted. In the log `stop_on` is `option` for the second kind, and empty for the first. Only a stop on
  the option gives a risk in money, so only that one gives an R multiple and a risk smaller than the size; only a stop on
  the stock is a line on the chart. A number that fits neither is refused with both prices. Before 2026-12-30 the option's
  own price was refused, so older option trades have a stop on the stock or none.
- An option left without a `price` is posted at the middle of its bid and ask. The trader is told privately when that
  market is wide, or when the options feed did not answer and the contract could not be checked.
- An expired option stays in `/trades`, marked, until its trader closes it. `/exit` with `price:0` is worthless.
- `setup` offers the trader's own labels, then the Model Book's list (`SETUPS`, held to `setupCatalog.js` by a test). Any
  other name can be typed.
- **Edit**, on the alert, changes the setup, size, stop, chart and note, and draws the card again. It cannot change a price: a
  wrong price is taken down with Undo. A stop may be moved into profit: it is checked against the price now.
- **Update**, on the alert and in the after-the-close message, posts a new card about a trade that is still on: the result
  at the price now, how much is on, how long, the stop, and a link to the entry. The form takes a new stop, a note, or
  both; left blank it posts how the trade stands. `breakeven` (or `b/e`) is what the trade cost, its average after an add.
  Only a new stop pings the trader's role, and it also redraws the entry's card. A stop named in the note with its own box
  left empty moves nothing, and the trader is told so privately. Undo takes the card down and puts the former stop back,
  unless the stop has moved again since. It changes no result and is not in anyone's record (`trade_alert_updates`). It
  always uses the live price: with none, nothing is posted. A member can post ten in 24 hours, counted apart from entries.
- **Add**: a second `/entry` in something the trader already holds (same stock or contract, same side), or the Add button,
  joins that trade. The card shows the new average. 2% added to 5% is 2/5 of the money, so the shares depend on the
  price; when a size is missing or in words, each buy counts as the same number of shares and the card says "if equal
  shares". An exit already posted keeps its result. R stays measured in the first stop, not a raised one.
- The card is the UCT Signature Style on white (owner, 2026-12-30). Top to bottom: the company's logo, the ticker and what
  was done, with the trader and their Discord picture across from it (their initial when it cannot be loaded); one big
  number (the price paid, or the result, with the R multiple beside it when there was a stop), with the brand across
  from it; the chart with volume and price tags; then one line of facts. An entry has stop, size, risk and setup; an
  add has average, size, stop and setup; an exit has size and setup; an update has its stop, and its size or how much is
  still on. An option's exit and update start with its own two prices, because the tags on its chart carry the
  ticker and the stock's prices. What was not given is left out, except a stop: "Stop not set". With no
  facts at all (a quick exit) the chart takes their place. Neither the picture nor the words above it say when it was posted
  or how long the trade was held (owner, 2026-12-30): Discord shows the time, and `/trades` how long each has been on.
  "Long" is green, "Short" red, an option's name black. A gold dot marks where the trade began, and on an exit or an update
  a dotted line leads from it to the price now. A line that is too long loses its small grey words first, then gets smaller.
- The logo is the site's own (`ticker_logos`). One the site does not have yet is looked up for the next card; a card never
  waits more than 0.2 s for it (`LOGO_WAIT_S`) and goes out without it. An index, and a fund used to short a stock, have
  none: what the logo source returns for those is often another company's mark.
- **`/trades`** groups the open trades by who posted them (by Discord account, never by name): yours first, then whoever
  traded last. It is a message for the whole channel where alerts are posted (`TRADE_ALERT_CHANNEL_IDS`,
  `TRADE_ALERT_MEMBER_CHANNEL_IDS`, the dev server), when who asks may write there; anywhere else only they see it, because
  open trades are paid content and other channels may be free ones. Never list a channel there that free members can see.
  A menu under it shows one person's: whoever asked turns the shared board, anybody else gets a private copy. When it is too much for one message, the first people are shown in
  full and everyone else keeps a line with their tickers, so nobody with a trade on is missing.
- **`/trades who:@Sam`** is one person's page, a trader's or a member's: their open trades, their record and the last five
  they closed. A name in the board's menu leads to the same page. Members are not in that menu: they are looked up by name.
  Shown to everyone or only to who asked by the same rule as the board; without VIP only your own page answers.
- **The record** (`trade_alert_record.py`) counts closed trades, shares and options apart, with a win rate and averages from
  five on. Every alert's market price is logged when it goes up (`market` column); a typed price that was better than that by
  more than 1% (10% for an option) is measured at the market's instead, and the page marks it. The alert keeps what was
  typed. Alerts from before 2026-12-30 have no market price and count as typed. Not handled: a stock split while a trade
  is on (its percentages are then wrong on the board, the exit card and the record).
- Risk on the card is position size x distance to the stop, as a share of the account, so it needs both. An option can lose
  its whole size, which the card says already: it has a risk of its own only when its stop is a price of the option.

## Members in the main chat (off until `TRADE_ALERT_MEMBER_CHANNEL_IDS` is set)

- In those channels every member who can see them may use `/entry` and `/exit`. Anywhere else they are pointed there.
- Their card says **Member trade** where a trader's has the brand, and the text says `Name · Member`. It never pings.
- What a member posted can be undone for 15 minutes (`CORRECTION_S`), so a loss cannot be taken off their record. A trader's
  Undo has no limit.
- `/trades` stays the traders' board, for whoever could see it before. A member's own trades are only
  for them on it: in a private note under a shared board, first on a private one. Others look a member up by name (`who`).
- A member can post 10 entries (adds included) in 24 hours (`MEMBER_POSTS`). Exits and edits are never limited.
- A UCT trader posting there is still a trader: the usual card, and their ping if they have one.

## What the bot says by itself

- **A stop is reached.** Every 10 seconds in the regular session (early closes included) one vendor call prices the stocks
  that have a stop. The bid and ask decide, so it is told within about ten seconds; a touch too short to be seen that way
  is told when that minute's candle comes, up to a minute and a half later. The trader gets one private message per stop, with Exit now, Exit at my price, Move my stop and Still
  in. Nothing is posted or closed until they press. An option's stop is watched on what it is a price of: its stock, or the
  option's own bid and ask (the middle, or the ask when they are far apart; one vendor call per strike). A stop reached before the open
  or after the close is told at the next open, if the price is still there.
- **After the close.** Five minutes after the bell, one private message to each trader with something still on: expired
  options first, then the rest with their prices, and two lists: one to post
  an exit from, and one to post an update from (expired options are not in that one). Nothing is posted until the trader
  sends the form.
- A trader who does not take direct messages gets the stop alert in the trade's channel instead, naming only the ticker.
  The after-the-close note is never posted in a channel.
- Those buttons are the only thing this app answers outside our servers (`from_our_dm`), and each acts only on the
  presser's own trade.
- A stock split is not adjusted for: the trader has to move the stop, or it will look reached.

After changing a command's options, register that command again in each server that has it. `/entry`'s first box was called
`ticker` until 2026-12-29; a server still registered with that name keeps working.

## Settings (Railway variables on `web`; all optional)

| Variable | Unset | Set to |
|---|---|---|
| `TRADE_ALERT_ROLE_IDS` | ADMIN and Contributor may post | role ids, comma-separated; `*` = everyone |
| `TRADE_ALERT_VIEW_ROLE_IDS` | VIP (and anyone who may post) may open `/trades` | role ids; `*` = everyone |
| `TRADE_ALERT_CHANNEL_IDS` | traders may post in any channel | channel ids. `channelId:userId` is one trader's own channel, where nobody else's alerts go; a channel alone is open to every trader. Anywhere else they are pointed to theirs (the dev server is exempt) |
| `TRADE_ALERT_MEMBER_CHANNEL_IDS` | members cannot post | channel ids where every member can post their own trades |
| `TRADE_ALERT_PINGS` | nobody is pinged | `traderUserId:roleId,...`: the role notified by that trader's alerts, in whichever channel; `*:roleId` for a trader with no role of their own (never by a member's, nor on the dev server) |
| `TRADE_ALERT_WATCH` | stops are watched and the note is sent | `off` stops both; `DISCORD_BOT_TOKEN` unset does too |
| `TRADE_ALERTS_DB_PATH` | `/data/trade_alerts.db` | another file (tests) |

Server administrators, and everyone in the private dev server, may always post.

## Turning it on in a server

Deploying the code shows nobody a command. A person registers each one, per server:

    python tools/discord_chart_commands.py add entry --guild <GUILD_ID>     (then exit, then trades)

`--admins-only` shows a command to the server's administrators alone. Add it again without that to open it to everyone.
To open it to one role instead, leave it administrators-only and add the role in Discord: Server Settings, Integrations,
UCT Intelligence, the command, Add Roles or Members. Whoever is not an administrator also needs Use Application Commands
in the channel.

In each channel the app's own role needs Send Messages, Embed Links and Attach Files (without the last, alerts post
without their chart), and Mention Everyone to ping a role that is not mentionable.

## Turning it off

Delete the commands in that server (Discord: Server Settings, Integrations, UCT Intelligence, or the API). The log
is kept.

## Reading the logs

`[trade-alert] answered in N ms` is the text; `[trade-alert] entry NVDA chart=True in N ms` is the chart after it.
`answer took over 1.6s, deferring` means the price vendor was slow and that trader saw "thinking..." first.
`refused: ...` is what a trader was told when a command did not go through. `stop reached on NVDA: told=True` and `day notes: 3 of 3 traders` are the watch, in the jobs process's log lines.
