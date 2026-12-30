# Discord trade alerts: /entry, /exit, /trades

Code: `api/services/trade_alerts.py` (commands), `trade_alert_store.py` (the log), `trade_alert_chart.py`
(the picture). Tests: `tests/test_trade_alerts.py`. Runs on `web`.

- The first answer to Discord is the finished alert text. The chart is added to the same message after it, drawn
  in the web process with Pillow. `chart-renderer` (the browser behind `/chart`) is not involved.
- If the text is not ready in `ANSWER_BUDGET_S`, the reply is deferred and turns into the alert when it is.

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
