# Discord trade alerts: /entry, /exit, /trades

Code: `api/services/trade_alerts.py` (commands), `trade_alert_options.py` (option contracts),
`trade_alert_store.py` (the log), `trade_alert_chart.py` (the picture). Tests: `tests/test_trade_alerts.py`,
`tests/test_trade_alert_options.py`. Runs on `web`.

- The first answer to Discord is the finished alert text. The chart is added to the same message after it, drawn
  in the web process with Pillow. `chart-renderer` (the browser behind `/chart`) is not involved.
- If the text is not ready in `ANSWER_BUDGET_S`, the reply is deferred and turns into the alert when it is.

## What a trader can say

- `contract` on `/entry` makes it an option: `145c 1/15`, `Jan 15 145 calls`, `435p weekly`, `80c next week`, `500p Mar`,
  or one picked from the list, which shows live prices. The entry, the exit and the result are the option's; the picture
  is the stock's chart, and `stop` is a price of the stock. Bought options only: a call is a bet up, a put a bet down.
  Spreads and sold premium are refused.
- An option left without a `price` is posted at the middle of its bid and ask. The trader is told privately when that
  market is wide, or when the options feed did not answer and the contract could not be checked.
- An expired option stays in `/trades`, marked, until its trader closes it. `/exit` with `price:0` is worthless.
- `setup` offers the trader's own labels, then the Model Book's list (`SETUPS`, held to `setupCatalog.js` by a test). Any
  other name can be typed.
- **Edit**, on the alert, changes the setup, size, stop and note, and draws the card again. It cannot change a price: a
  wrong price is taken down with Undo.
- The card, top to bottom: brand and trader (with their Discord picture, or their initial when it cannot be loaded);
  stock, side and one big number (the price paid, or the result on an exit); the chart with volume and price tags; then
  six labels as a list. An entry lists entry, size, stop, risk, setup and time; an exit lists entry, exit, held, size,
  setup and time, with the R multiple beside the number when there was a stop. On an option's chart the price tags carry
  the ticker, because the prices on it are the stock's. The list is shaded green for a long or a gain and red for a short or a loss. On an exit, a faint box
  marks the trade from entry to exit.
- Risk on the card is position size x distance to the stop, as a share of the account. For an option it is its size.

After changing a command's options, register that command again in each server that has it.

## Settings (Railway variables on `web`; all optional)

| Variable | Unset | Set to |
|---|---|---|
| `TRADE_ALERT_ROLE_IDS` | ADMIN and Contributor may post | role ids, comma-separated; `*` = everyone |
| `TRADE_ALERT_VIEW_ROLE_IDS` | VIP (and anyone who may post) may open `/trades` | role ids; `*` = everyone |
| `TRADE_ALERT_CHANNEL_IDS` | alerts may be posted in any channel | channel ids; the first is the one people are pointed to |
| `TRADE_ALERT_PINGS` | nobody is pinged | `traderUserId:roleId,...`: the role notified by that trader's alerts |
| `TRADE_ALERTS_DB_PATH` | `/data/trade_alerts.db` | another file (tests) |

Server administrators, and everyone in the private dev server, may always post.

## Turning it on in a server

Deploying the code shows nobody a command. A person registers each one, per server:

    python tools/discord_chart_commands.py add entry --guild <GUILD_ID>     (then exit, then trades)

The app needs Attach Files in the channel, or alerts post without their chart. Pinging a role that is not
mentionable needs Mention Everyone.

## Turning it off

Delete the commands in that server (Discord: Server Settings, Integrations, UCT Intelligence, or the API). The log
is kept.

## Reading the logs

`[trade-alert] answered in N ms` is the text; `[trade-alert] entry NVDA chart=True in N ms` is the chart after it.
`answer took over 1.6s, deferring` means the price vendor was slow and that trader saw "thinking..." first.
