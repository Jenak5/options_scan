# Options Edge Scanner

Read-only scan-and-alert tool for a small personal options account ($5,000, max loss $875 per trade). It reads flow, quotes, positions, and balances, and it can send a Telegram message.

**This app never places orders.** There is no order or transaction write endpoint. Schwab is used for Market Data Production only. The Tastytrade OAuth application must use a read-only scope.

## Data sources

Permanent rule: **Tastytrade (REST API + DXLink/DXFeed) is the primary market-data source** for the whole scanner. That covers flow alerts, Scorecard pricing, AVWAP paper, calls paper, and the upcoming unusual-flow screener. **Schwab is the automatic backup only.** This is the owner's decision.

`MARKET_DATA_PRIMARY` is `tastytrade` or `schwab`. When the variable is unset, the default is `tastytrade`. Rollback is one environment change: set `MARKET_DATA_PRIMARY=schwab`. No code change. The next invocation uses it. Schwab keeps working either way. `DATA_SOURCE` is the older name of the same switch and applies only when `MARKET_DATA_PRIMARY` is unset, so a leftover `DATA_SOURCE=schwab` still forces Schwab until you clear it or set `MARKET_DATA_PRIMARY`.

The provider reads market data only: option chains, quotes, price history and candles, open interest, volume, and Greeks. It does not place orders and it does not call account-write or transaction endpoints. Each call tries Tastytrade first. On a 401, a timeout, an empty book, or any other error, that call uses Schwab and records the reason. If the Tastytrade client id, secret, and refresh token are missing, the scanner uses Schwab and does not call Tastytrade.

`GET /api/health` and `GET /api/brief` include `marketData` (health also repeats it as `dataSource`): the active provider for each data type, the fallback count, the last error with secrets removed, the time of the last successful Tastytrade call, and `tradeSideDataAvailable` (`yes` or `no`).

DXLink subscriptions are Quote, Greeks, Summary (open interest), and Candle. TimeAndSale supplies per-trade size, price, and aggressor side. Vercel functions are short-lived, so each chain holds the TimeAndSale socket for one bounded window and then closes it. The default window is 3 seconds per symbol batch (`TT_TRADE_WINDOW_MS`, capped at 8 seconds). A chain is one batch. A quiet window can still report `yes` when the feed accepted TimeAndSale. `no` means the feed was not reached or it rejected TimeAndSale. This is not a full-session tape.

Tastytrade access tokens last 15 minutes. The scanner caches the access token in the existing private Blob store, encrypted with `SESSION_SECRET`, and reuses it until shortly before expiry. A 401 drops that token, refreshes once, and retries the request once. A second 401 falls back to Schwab. The refresh token is not rotated and is not written back. The token request is `POST https://api.tastyworks.com/oauth/token` with `Content-Type: application/json`, a `User-Agent`, `grant_type=refresh_token`, `client_secret`, and `refresh_token`. `client_id` is sent when `TASTYTRADE_CLIENT_ID` is set.

## What it shows

| Tab | Source | What it does |
|-----|--------|--------------|
| Flow | Tastytrade, Schwab backup | Estimated flow from volume and open interest. Not sweeps. |
| Unusual flow | Same chains | Bullish and bearish presets. Stored flags, no Telegram. |
| Gate | Tastytrade, Schwab backup | Live chain check. Overall PASS only if every rule passes. |
| Research | Grok (xAI) | Chat grounded in the scanner's current data |
| Alerts | Telegram | Test a Telegram alert; scheduled scans run from cron |
| Alert Report | Saved alerts | Checklist grade at send time, then midpoint checks |

## Gamma 0DTE breaks (paper)

Separate paper book for SPX (SPXW 0DTE), QQQ, SPY, and TQQQ. It does not place orders and does not add to the AVWAP totals. A new entry buys one same-day call or put at the broken wall. In `paper` mode that entry and its exit each send one plain Telegram message through the scanner's existing bot. `off` and `proof` do not send. Recorded debit spreads stay as stored. The stored mode is `off`, `proof`, or `paper` in `schwab/gamma-0dte-book.json`. A new book starts `off`. Change it with `POST /api/gamma-0dte` and `{ "mode": "paper" }` using the same bearer as `/api/health`. Proof rows are left out of the totals.

SPX, QQQ, and SPY levels come from each symbol's own same-day chain on the Tastytrade feed the book already uses (nested chain, then Greeks and open interest). TQQQ is read the same way. Its same-day chain is Monday, Wednesday, and Friday, and at a price near $47 the strikes inside 3% of spot are far fewer than the book's 20-strike rule, so that chain does not make its own walls. On those days TQQQ still has a row: the QQQ walls and shelves are scaled by 3 times the percent distance from the QQQ spot onto the TQQQ spot, labeled `qqq-mapped`. That is not TQQQ gamma. A wall is traded only when a listed same-day TQQQ strike sits within half a strike of the scaled price. The option is one long call or put.

`GET /api/gamma-0dte?day=YYYY-MM-DD&include=sets,events,bars` returns that day's level sets, scored events, trades, and archived 3-minute bars. The scanner page and `/gamma` show the same book.

The scan calls the book on the existing 5-minute cron, before the AVWAP-only pause, inside its own try/catch. Builds are 9:45 AM and 12:00 PM New York. The day settles on the 3:55 PM and 4:00 PM New York fires.

Replays: `app/lib/gamma0dteReplay.ts` holds SPY and TQQQ results for Dec 8 to Dec 10, 2026, replayed on Dec 10 with these same rules from the feed's open interest and 3-minute bid/ask candles. They show on the page as `replay (backfilled Dec 10)`, are not stored in the book, send no Telegram, and are not in the paper totals.

Fees follow Tastytrade's schedule fetched 2026-12-07. One SPX contract is $2.44 round trip before SEC: $1.00 commission, $0.20 clearing, $0.04 ORF, $1.20 Cboe. One QQQ, SPY, or TQQQ contract is $1.24 before SEC and the $10 commission cap: $1.00 commission, $0.20 clearing, $0.04 ORF. SEC is charged on the sale. FINRA TAF starts 2027-01-01. SPXW uses the published SPX Cboe fee. That mapping, the rounded ORF, and the SEC charge on index sales are marked TODO in `app/lib/gamma0dteFees.ts`.

A dry check after deploy, with the book still `off`, is `GET /api/cron?manual=true` with `Authorization: Bearer $CRON_SECRET`. The log line is `Gamma 0DTE: off (PAPER ONLY)`. Then `GET /api/gamma-0dte?day=2026-12-08&include=sets,events` with the health bearer. Dec 8 is eligible and tagged `firstLiveDay`. Set mode to `paper` only after that read works.

## Schedule

Vercel cron calls `GET /api/cron` every 5 minutes from **13:30 through 21:00 UTC**, Monday–Friday. That span covers the US cash session in both Central Daylight Time and Central Standard Time. This team is on the Pro plan, so that schedule is allowed. A finished run writes one info log line: outcome, tickers scanned, alerts saved, and shadows opened, marked, and closed.

A GitHub Actions workflow (`.github/workflows/market-scan.yml`) calls the same production URL on the same clock. It is the backup for a slot Vercel does not deliver. If a scan already ran in this 5-minute slot, or one is still unfinished, the route exits without reading Schwab, so the two callers do not double the request budget.

Jena: add one GitHub Actions secret or that backup exits before it calls the scanner.

- Secret name: `CRON_SECRET`
- Where: the GitHub repo → **Settings** → **Secrets and variables** → **Actions** → **New repository secret**
- Value: the same `CRON_SECRET` already stored in Vercel. Do not paste it into the repo or a pull request.

Opening the Flow tab reads Tastytrade (Schwab if that call fails) and shows grades on the screen. That used to be display-only: an A or a B on the page was not saved, so Scorecard and Learning mode stayed empty unless the scheduled scan also ran. During Central market hours (weekdays, 8:30–15:00) a Flow load saves a new A or B (same daily cap and one-setup-per-day rule), opens its shadow, marks that shadow from the chain it already read, stores the learning snapshot, and runs the next-day open-interest check. It does not add a Schwab request for the mark. Outside those hours, and on a full-day NYSE holiday, the page still shows the chain, and it does not save alerts, open or mark shadows, store a learning snapshot, or run that check. After-close quotes are often wide, so they are not used for stops or targets. The scheduled scan still runs on its own clock, except on a full-day holiday, when it does not run at all. A page load does not take the cron slot, so the two do not block each other. Each Flow request writes the same one-line scan log, with the reason `Flow page`, or `Flow page, market holiday` when the save is skipped for a holiday.

`GET /api/health` is a read-only check for a monitor that calls it about once an hour during market hours. It reads the shared scan record, not a copy kept in the server process, so a scan that finished on the cron shows up on the next check. A failed write of that record logs `Scan health could not be written`. Send `Authorization: Bearer <HEALTH_TOKEN>`. If `HEALTH_TOKEN` is not set in Vercel, the same header may carry `CRON_SECRET` instead. A signed-in browser session is not enough. The JSON has the last scan time and outcome (the newer of the scheduled scan and a Flow page load), whether Schwab is connected, and `tastytradeEnabled` (true when Tastytrade is the market-data primary, its OAuth credentials are set, and it has served data — not the account-tab `TASTYTRADE_ENABLED` flag), alerts saved today, open shadows, the last shadow mark time, learning snapshots saved today, resolved shadows, and the rules version. It also has `candlesLastRun`, `candleAlertsCovered`, `candleErrors`, and `candleErrorSample` from the after-close 1-minute candle job. `candleErrorSample` is Tastytrade's OAuth `error` and `error_description` when the token request failed, and null when it succeeded. It never includes the refresh token or client secret. It also has `marketDay`. On a full-day NYSE holiday that is `false` and `reason` is `"holiday"`, so a missing scan is expected. `unusualFlow` counts today's bullish and bearish flags, how many still need a 1, 3, or 5 trading-day mark, and the time of the latest flag. Those flags are not Telegram alerts. On any other day `reason` is null. It does not include tokens or account numbers, and it does not place an order. `marketData` is the provider status from Data sources, also repeated as `dataSource`.

Jena: add `HEALTH_TOKEN` in Vercel if the monitor should not reuse the cron secret.

- Name: `HEALTH_TOKEN`
- Where: Vercel project **options-scan** → **Settings** → **Environment Variables** → Production. Store it as Sensitive.
- Value: a long random string, different from `CRON_SECRET`. The monitor sends it as `Authorization: Bearer <HEALTH_TOKEN>` to `https://options-scan.vercel.app/api/health`.
- Until that variable exists, the monitor can send the existing `CRON_SECRET` the same way.

`GET /api/brief` is a read-only packet for Jena's market updates: pre-market, midday, and the close. It uses the same bearer check as `GET /api/health`. Send `Authorization: Bearer <HEALTH_TOKEN>`. If `HEALTH_TOKEN` is not set, the same header may carry `CRON_SECRET` instead. A signed-in browser session is not enough. The monitor can call `https://options-scan.vercel.app/api/brief` with the header it already uses for `/api/health`. No new secret.

The JSON times are ISO. It includes:

- Today's saved A and B alerts, and the previous trading day's (weekends and full-day NYSE holidays skipped; early closes still count). Each row has the ticker, grade, contract (call or put, strike, expiry, and calendar days to expiration from the New York date), estimated flow premium (volume × mid × 100), bid, ask, last, likely side, opening or closing check, rules version, and the time it was saved. A missing last, premium, or rules version is null. An alert saved before the opening check says so, instead of a pending result.
- Open scorecard shadows (A and B only; the 43–60 day test, the 1–13 day test, Earnings in window, the VWAP rejection puts, and the 60-minute time stop are left out). Each row has the ticker and contract, entry price and time, the latest stored mark and its time, `markSource: "stored"`, the percent change from that entry, the distance still left to the +40% target and the -25% stop, days held, and the flat-day count. That mark is the one the 5-minute scan saved. This route does not refresh it. The flat-day count is how many Chicago trading days the shadow has been held while the latest mark is still inside the $1 flat band. It is 0 when the latest mark is outside that band, and null when no mark is stored. A missing mark is not called flat.
- Shadows resolved today, and shadows resolved this week (Monday through today, Central). Today's closes are in both lists. Each row has the exit reason and the percent result from entry to exit. A result that was not stored is null.
- Paper trades. Open positions, this week's realized P&L in dollars (Monday through today, Central), that P&L compared with the weekly drawdown warning ($1,250 at the $5,000 account), and today's loss streak for the two-losses-in-a-row stop. Each open position is quoted from Schwab in one batched quotes request (not a chain per trade), with a 5-second timeout. The row has bid, ask, mid, and the quote time. The headline mark is the bid. P&L and the distance to the +40% target and the -25% stop are given at the bid and at the mid. During the Central regular session that quote is current (`quoteSession: "regular"`). Outside that session it is the latest quote Schwab returned (`quoteSession: "latest"`). If the quote does not arrive, the row falls back to the stored scorecard mark and says so: `markSource: "stored"` and `markAsOf`, with a note that names the age and why the quote was missing. A quote uses `markSource: "quote"`. The route does not write that quote back onto the trade, the shadow, or an alert. If the trade log is empty, open positions are an empty list and the P&L, the close count, and the loss streak are zeros, with a note that those zeros are not estimates. No open paper trade means no Schwab quote.

`unusualFlow.top` is up to five unusual-flow flags saved today, highest premium first. Each row has the preset, contract, premium, volume/open interest, ask share, and whether a sweep-like burst was estimated. No Telegram alert is sent for them. `paperTrade` on a shadow is true when a logged trade shares that alert, or an open paper trade is the same contract, so a brief does not count the same idea twice. `scan` is the last scan summary and has the same fields as `GET /api/health`, including `marketData`. The body has no tokens, secrets, or account numbers. Open paper quotes go through the same provider as the scan, so a live brief can read Tastytrade and fall back to Schwab. It does not place an order.

The cron handler then checks the New York calendar. On a weekend or a full-day NYSE holiday it returns `{skipped: "market holiday"}` before it reads Schwab, the shadow book, alerts, or learning snapshots. `?manual=true` does not override that. On a market day it checks **America/Chicago** and exits immediately outside **8:30–15:00 Central**, except for a short close check. A run can pass `?manual=true` to skip that hours check. That flag is not a secret. The request still needs the bearer token. Early closes (the day after Thanksgiving, Christmas Eve) are market days and still run.

`/unusual` lists stored unusual-flow flags. Unusually Bullish is calls and Unusually Bearish is puts. A flag needs volume/open interest of at least 3, at least 60% of the contracts added since the prior scan at the ask, $50,000 of premium (volume × midpoint × 100), 7 to 60 days to expiration, and 0 to 15% out of the money. The universe is SPY, QQQ, IWM, and the watchlist the scan already uses. Those three are on the core list, so the default scan already reads them every run. A `FLOW_WATCHLIST` value that removes one of them removes it here too: this pass does not add a chain call to put it back. The cron scores the contracts after the AVWAP check and the other paper checks, from the chains that scan already fetched, and it does not run on a full-day NYSE holiday. Those chains come from the shared provider: Tastytrade first, Schwab if that call fails. Ask versus bid uses the DXLink TimeAndSale aggressor when `tradeSideDataAvailable` is yes. Otherwise it is an estimate from the last price versus the bid and ask. A sweep-like burst is a jump of at least 250 contracts between scans while the contract is at or above the ask. That is an approximation: this feed has no time-and-sales prints. Each flag stores the time, symbol, contract, metrics, and underlying price. Later scans of that symbol fill the underlying and option-mark change after 1, 3, and 5 trading days. These flags do not send Telegram and do not count against the A/B alert cap.

From **15:00 through 15:20 Central** the same route only re-quotes alerts already sent that day. It does not send new Telegram alerts in that window. That quote is the same-day close. The 15-minute and 1-hour outcome checks still run on the regular in-session crons. Those checkpoints are not the scan spacing.

A separate cron, `GET /api/cron/candles`, stores 1-minute option candles after the close. Vercel calls it at **20:30 UTC** and **21:30 UTC** on weekdays. The route keeps the call that is **3:30pm America/Chicago** (20:30 UTC during CDT, 21:30 UTC during CST) and returns before Tastytrade or Blob on the other one. Weekends are not scheduled. A full-day NYSE holiday returns `{skipped: "market holiday"}` before any fetch. `?manual=true` skips the clock check and still needs `Authorization: Bearer <CRON_SECRET>`. Each call, including the 3:30pm cron, fetches at most 50 contracts and stops after about 240 seconds, short of the 300 second route limit. It saves that contract's day blobs and a done marker before the next contract, and the health fields update from that same index write. The JSON includes `processed` and `remaining`. Call it again until `remaining` is 0. A contract already marked done is not fetched again. Live scorecard exits are not recomputed.

`POST /api/candles/backfill` (GET works too) pulls candles from **2026-09-01** for every past alert and shadow that has a contract symbol. It uses the same bearer as `/api/health`. One call stores up to 50 contracts. The response `remaining` is how many are still waiting. Calling it again continues where the last call stopped and skips contracts that already finished. Each saved contract also gets one compact series file, `candles/series/<contract>.json`, so Learning does not read the per-day blobs.

`POST /api/candles/summaries` (GET works too) builds those series files from day blobs that were stored before the series file existed. Same bearer as `/api/health`. One call rebuilds up to 40 contracts, or stops after about 240 seconds, and returns `processed` and `remaining`. Calling it again skips a contract whose series already matches its day files. The Learning page reads only those series files, and only for paths the what-if includes. It stops after about 20 seconds and leaves the rest on 5-minute marks, so the page still renders. Replaying those candles across the what-if rows stops after about 45 seconds and finishes any paths still waiting on 5-minute marks, with the same 5-minute labels.

Vercel sends `Authorization: Bearer <CRON_SECRET>`. The route accepts that header only. It does not accept `?secret=` or `x-cron-secret`, because secrets in URLs end up in logs.

## Sign-in

`/login` checks `APP_PASSWORD` and sets an **httpOnly, Secure, SameSite=Lax** cookie signed with `SESSION_SECRET`. The cookie lasts 7 days. Lax is required so the cookie is sent when Schwab redirects the browser back to this app. Strict cookies are dropped on that cross-site GET, which used to bounce her to `/login` in a loop.

If a page needs a session and she is signed out, middleware sends her to `/login?next=<path>`. `next` is a same-origin path only (no other host, no protocol-relative URL, no `/login`). After a successful sign-in the browser returns to that path. `/api/schwab/connect` is one of those paths, so Reconnect Schwab resumes instead of dumping her on the dashboard.

Middleware requires that cookie, or `Authorization: Bearer <CRON_SECRET>`, on every page and `/api` route except:

- `/login` and `POST /api/auth/login`
- `POST /api/auth/logout`
- `GET /api/cron` (bearer check inside the route)
- `GET /api/cron/candles` (same bearer as `/api/cron`)
- `GET` or `POST /api/candles/backfill` (same bearer as `/api/health`)
- `GET /api/health` (bearer `HEALTH_TOKEN`, or `CRON_SECRET` when `HEALTH_TOKEN` is unset)
- `GET /api/brief` (same bearer as `/api/health`; a signed-in session is not enough)

`GET /api/schwab/callback` requires the app session. It is not a public route.

`/api/tastytrade` and `/api/alerts` check again in the route: app session or bearer. `/api/alerts` POST only forwards text to Telegram. It does not talk to the broker.

If `APP_PASSWORD`, `SESSION_SECRET`, or `CRON_SECRET` is missing, the check that depends on it fails closed.

Keep Vercel SSO on until you have signed in through `/login` and confirmed sign-in works.

## Environment variables

Set every secret in Vercel as a **Sensitive** variable. Do not leave them readable in the dashboard, and do not commit real values.

| Variable | Sensitive | Purpose |
|----------|-----------|---------|
| `CRON_SECRET` | Yes | Bearer token Vercel cron sends. Also accepted by `/api/health` and `/api/brief` when `HEALTH_TOKEN` is unset |
| `HEALTH_TOKEN` | Yes | Optional bearer for `GET /api/health` and `GET /api/brief`. When set, those routes accept this token and do not accept `CRON_SECRET` |
| `APP_PASSWORD` | Yes | Password for `/login` |
| `SESSION_SECRET` | Yes | Signs the session cookie and the Schwab OAuth state cookie |
| `TASTYTRADE_ENABLED` | No | Must be exactly `true`, and the account values below must be set, or the account tab stays off. The candle job does not read this flag |
| `TASTYTRADE_CLIENT_ID` | Yes | OAuth client id for 1-minute option candles. Required by the candle cron and the backfill |
| `TASTYTRADE_CLIENT_SECRET` | Yes | OAuth client secret. The account tab leaves it unused while Tastytrade is off. The candle job reads it whenever it is set |
| `TASTYTRADE_REFRESH_TOKEN` | Yes | OAuth refresh token. Shared by the account tab and the candle job |
| `TASTYTRADE_ACCOUNT_NUMBER` | Yes | Account to read |
| `TASTYTRADE_ENV` | No | `production` for the live account. `sandbox` is the cert API. The scanner's market data always uses the live API |
| `MARKET_DATA_PRIMARY` | No | `tastytrade` (default) or `schwab`. Schwab is the automatic backup. Set `schwab` to roll back without a code change |
| `TT_TRADE_WINDOW_MS` | No | How long one chain listens for TimeAndSale prints. Default 3000. Capped at 8000. `0` skips the print window |
| `TELEGRAM_BOT_TOKEN` | Yes | Bot token from @BotFather |
| `TELEGRAM_CHAT_ID` | Yes | Chat that receives alerts |
| `TELEGRAM_WEBHOOK_SECRET` | Yes | Secret Telegram sends on AVWAP acknowledgement callbacks. If unset, AVWAP open alerts send once and do not repeat |
| `TELEGRAM_MUTE_OTHER` | No | Set to `0` to force A/B, paper, and Schwab notices back onto Telegram. Any other value, or leaving it unset, keeps the stored mute setting. The default setting is muted |
| `SCAN_PAUSE_NON_AVWAP` | No | Set to `0` to force the full 5-minute scan on. Any other value, or leaving it unset, keeps the stored pause. The default is paused, so the scan runs AVWAP only |
| `XAI_API_KEY` | Yes | Grok API key for screening and research |
| `SCHWAB_CLIENT_ID` | Yes | Schwab Market Data app key |
| `SCHWAB_CLIENT_SECRET` | Yes | Schwab Market Data app secret |
| `SCHWAB_REDIRECT_URI` | Yes | Must match the callback URL registered on the Schwab app |
| `EDGE_CONFIG` or `GLOBAL_CONFIG` | Yes | Edge Config connection string. Vercel sets this when the store is connected to the project. Token reads use it. |
| `VERCEL_API_TOKEN` | Yes | Vercel API token used to write the Schwab token into Edge Config. Not the connection-string read token. |
| `VERCEL_TEAM_ID` | No | Team id that owns the Edge Config. The write URL needs it for a team store. |
| `KV_REST_API_URL` | Yes | Vercel KV REST URL. Used for the token when Edge Config is not configured and both KV variables are set. |
| `KV_REST_API_TOKEN` | Yes | Vercel KV REST token. Used for the token when Edge Config is not configured and both KV variables are set. |
| `UPSTASH_REDIS_REST_URL` | Yes | Upstash Redis REST URL. Used when Edge Config and the KV pair are not complete and both Upstash variables are set. |
| `UPSTASH_REDIS_REST_TOKEN` | Yes | Upstash Redis REST token. Used when Edge Config and the KV pair are not complete and both Upstash variables are set. |
| `BLOB_READ_WRITE_TOKEN` | Yes | Private Vercel Blob token. Document store for alerts, shadows, flow snapshots, the trade log, and scan health. Also the read fallback for a Schwab token that has not been copied to Edge Config yet, the encrypted Tastytrade access-token cache, and the market-data status record |
| `ALERT_MIN_PREMIUM` | No | Minimum estimated flow premium (volume × mid × 100) before a contract is considered for a Telegram alert. Default $50,000, the B floor. An A still needs $100,000 at grade time. |
| `ALERT_OTM_ONLY` | No | When `true`, alerts also require the contract to be out of the money |
| `ALERT_MAX_PER_DAY` | No | Max Telegram alerts per Chicago trading day. Default 5. Only 1–50 is accepted. |
| `FLOW_WATCHLIST` | No | Comma-separated tickers for the flow scan and cron. Optional. |
| `NEXT_PUBLIC_DEFAULT_WATCHLIST` | No | Browser-visible default tickers |
| `ACCOUNT_SIZE_DOLLARS` | No | Account size used for the weekly drawdown flag (25% of this). Default 5000. Empty, zero, or invalid keeps 5000. Not a secret. |
| `MAX_LOSS_DOLLARS` | No | Loss cap and grade cost ceiling for one contract. Default 875 (17.5% of the $5,000 account). The Gate, alerts, Grade my trade, and the paper trade log all read this. Empty or invalid keeps 875. |

The Account tab stays **off** unless `TASTYTRADE_ENABLED` is exactly `true` and `TASTYTRADE_CLIENT_SECRET`, `TASTYTRADE_REFRESH_TOKEN`, and `TASTYTRADE_ACCOUNT_NUMBER` are all set. While that flag is off, the Account tab does not read positions or balances. Market data is separate: the scanner uses Tastytrade whenever `TASTYTRADE_CLIENT_ID`, `TASTYTRADE_CLIENT_SECRET`, and `TASTYTRADE_REFRESH_TOKEN` are set, unless `MARKET_DATA_PRIMARY=schwab`.

Tastytrade auth is the **OAuth refresh-token grant only**. Do not set a tastytrade username or password. Username/password session login was removed by tastytrade on 2026-02-11.

`TASTYTRADE_ENV` should be `production` for this account, and the OAuth scope must be **read-only**.

Generate the three app secrets locally, for example with `openssl rand -base64 32`, and paste them only into Vercel's Sensitive variable form. Trigger a cron run without putting the secret in the URL:

```bash
curl -H "Authorization: Bearer $CRON_SECRET" "https://<your-deployment>/api/cron"
```

## Account size

The account is **$5,000**. The most one trade can lose is **$875**, which is 17.5% of that account. Both numbers live in `app/lib/risk.ts`. Set `ACCOUNT_SIZE_DOLLARS` to change the account size and `MAX_LOSS_DOLLARS` to change the cap. An empty or invalid value keeps 5000 and 875. The weekly drawdown flag is 25% of the account (**$1,250** at the default). The Gate, the checklist, the alerts, Grade my trade, and the paper trade log all use the cap.

The old Kelly Lab assumed a **55%** win rate. That model and its tab are retired.

The Vol Arb, Account, and Kelly tabs were removed from the page. The `/api/vol` and `/api/tastytrade` routes stay: the cron Vol Arb line in Telegram alerts and the Research tab still use them.

## Schwab market data

Schwab is the real-time quote source for the Gate. The developer app should have the **Market Data Production** product only. This repo does not call the trader API, and it does not place orders, even if a trading product were turned on later.

Three variables, all **Sensitive** in Vercel:

- `SCHWAB_CLIENT_ID` — the app key
- `SCHWAB_CLIENT_SECRET` — the app secret
- `SCHWAB_REDIRECT_URI` — the callback, for example `https://<your-domain>/api/schwab/callback`

Set the same callback URL on the Schwab developer app. A mismatch is the usual reason connect fails.

OAuth is the authorization-code flow. The access token lasts about **30 minutes** and is refreshed on the server. The refresh token lasts **7 days**, so she re-authorizes in the browser about once a week. The dashboard banner has **Reconnect Schwab**. When fewer than **2 days** are left, the banner warns and Telegram gets a note (same sender as the other alerts). A failed refresh sends a Telegram note too. Neither message contains a token.

The same banner sits on every signed-in page. It says so when Schwab is disconnected, when the refresh token is near expiry (with a countdown), or when no successful scan has been recorded for more than 30 minutes during Chicago market hours. Outside those hours, and on a full-day NYSE holiday, a quiet market is not treated as a failed scan. A skipped cron run writes a warning to the log and sends the same Telegram channel used for A/B alerts, at most once every 30 minutes. The last successful scan and the last run outcome are stored with the other app records. Scorecard and Learning mode show the last scan time and the last shadow update. Tastytrade is checked on that cron run only when it is turned on (one login attempt, not a Schwab request). An HTTP 400 means the refresh token was rejected. Schwab quotes are separate.

Sign in to the scanner first, then use Reconnect Schwab. `/api/schwab/connect` stores a signed OAuth `state` in a short-lived **httpOnly, Secure, SameSite=Lax** cookie (`oes_schwab_oauth_state`, 10 minutes, HMAC-signed with `SESSION_SECRET`). Schwab sends the browser to `/api/schwab/callback`. That request must include both the app session and a `state` query value that matches the signed cookie. The code is exchanged on the server. Tokens are not put in the redirect, the page, or the status JSON.

Success redirects to the dashboard (`/?schwab=connected`) and the banner says **Schwab connected**. A failed check, a denied approval, or a token exchange error redirects to the dashboard with a readable error. The app does not send her back to Schwab on its own.

If the session cookie is missing on the callback, she goes to `/login?next=/api/schwab/callback?...` and returns there after sign-in. The state cookie is left in place so the check can still pass.

### Where the tokens live

The Schwab token is encrypted with a key derived from `SESSION_SECRET`. It does not live in Blob once Edge Config is configured.

| Store | Environment variables | Role |
|-------|------------------------|------|
| Vercel Edge Config | `EDGE_CONFIG` or `GLOBAL_CONFIG`, plus `VERCEL_API_TOKEN`. Team stores also need `VERCEL_TEAM_ID`. | Token read and write. Preferred. |
| Vercel KV | `KV_REST_API_URL` and `KV_REST_API_TOKEN` | Token, if Edge Config is not configured. Also the document store. |
| Upstash Redis | `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` | Same REST API as KV, used when the KV pair is incomplete. |
| Vercel Blob | `BLOB_READ_WRITE_TOKEN` | Alert book, shadows, flow snapshots, trade log, and scan health. Token read fallback at `schwab/tokens.json` until the first successful copy. |

This project does not have an Edge Config store or a KV/Upstash database yet. Blob is the document store. Create the token store like this. Do not invent the secret values, and do not commit them.

1. Vercel dashboard → the team that owns **options-scan** → **Storage** → **Create** → **Edge Config** (Global Config). Name it `options-scan-tokens`.
2. Connect that store to the **options-scan** project for Production and Preview. Connecting it sets `EDGE_CONFIG` (or `GLOBAL_CONFIG`). Leave that value Sensitive.
3. Vercel → **Account Settings** → **Tokens** → create a token that can access this team. On the project, add Sensitive `VERCEL_API_TOKEN` for Production and Preview. This is not the read token inside `EDGE_CONFIG`.
4. Add `VERCEL_TEAM_ID` for Production and Preview. The value is the team id from **Team Settings** (it looks like `team_...`). The write calls `PATCH /v1/edge-config/{id}/items?teamId=`.

Until those three exist, token reads still try Blob, a warm instance keeps the access token in memory until it is within 90 seconds of expiry, and a Blob 429 does not throw. Reconnect cannot leave Blob until `VERCEL_API_TOKEN` is set. After it is set, Reconnect writes Edge Config, and a later read copies `schwab/tokens.json` once if Edge Config is still empty.

A warm function keeps the decrypted token in memory and does not read the store again until the access token is inside that 90-second window. That is also when the Schwab refresh runs. Alert books and the other JSON files stay on Blob. There is no `list()` call. Repeated reads of the same file inside one cron or Flow request are cached, and a put is skipped when the JSON is unchanged. Scan health is still read from the store so another instance's finished scan stays visible.

Process memory is only for local development, when `NODE_ENV` is not `production` and `VERCEL` is not `1`. A restart drops that token.

Status (`GET /api/schwab/status`, session required) reports connected, expired, and days left on the refresh token. It does not return the tokens.

Volume snapshots for the flow scanner use the same store, on a separate key. Redis uses `oes:flow:snapshots`. Blob uses the private pathname `schwab/flow-snapshots.json`. That file is small JSON of prior contract volume. It is not a token and it is not encrypted. The token envelope at `schwab/tokens.json` is unchanged.

Sent alerts use that same store again. Redis key `oes:alert:records`. Blob pathname `schwab/alert-book.json`, private. The file holds the checklist grade, the quote at send time, and later midpoint checks. It is not a token and it is not encrypted. No new environment variable. If none of the stores are set in production, alerts can still be sent, and the report stays empty.

The trade log uses that store too. Redis key `oes:trade:log`. Blob pathname `schwab/trade-log.json`, private. A paper trade copies an A or B alert: ticker, call or put, strike, expiration, grade, flow premium, the ask as the entry, one contract unless she changes it, the time, and the alert id. A hand-typed row is still allowed. It is not a token, it is not a broker fill, and nothing new has to be set.

## Estimated flow

`GET /api/flow` (session required) scores option contracts from the Schwab chains endpoint. It does not call Unusual Whales, and it does not place orders.

The label on the Flow tab is: estimated flow from Schwab volume/open interest, not true sweeps. Side is estimated by comparing the last price to the bid and ask. There is no sweep flag and no dark-pool tab.

Each contract gets:

- volume / open interest
- volume minus open interest
- flow premium, which is volume × midpoint × 100 (an estimate, not an exchange-reported sweep)
- distance out of the money, and days to expiration
- spread quality
- volume change since the previous same-day scan

The default watchlist keeps the original 15 names (SPY, QQQ, IWM, AAPL, NVDA, TSLA, AMD, AMZN, MSFT, META, GOOGL, PLTR, SOFI, NFLX, COIN) and adds liquid banks (JPM, BAC, GS, WFC, C, MS), aerospace and industrials (BA, LMT, CAT, GE), oil and energy (XOM, CVX, OXY, XLE), and other liquid names (XLF, GLD, TLT, SMH, DIS, UBER, MU, AVGO, CRM, V, WMT, COST, HOOD, MSTR). That is 43 names. `FLOW_MAX_WATCHLIST` is 48. Set `FLOW_WATCHLIST` to replace the built-in list. It does not add to it. If that variable is set on Vercel, the new default is not used until the variable is cleared. A ticker typed into the filter scans that symbol only: one chain, two price-history reads, and one earnings lookup.

The original 15 names, plus any ticker with an open shadow alert or an open paper trade, are scanned on every cron run (every 5 minutes). The 28 added names rotate in six groups, so each added name is scanned every 30 minutes. With nothing extra open, one pass is 20 names: 15 core plus 5 added.

Each scanned name is 1 chain, 2 price-history reads, and up to 2 earnings lookups on a cold start. Earnings lookups are not Schwab calls. A run can also do up to 8 follow-up chain reads, 20 alert checkpoint quotes, 16 shadow quotes, and 9 vol chain reads. That is 73 chain-style reads before the 2 research quote requests, 75 in `plannedCronBudget`, under the 100 per minute cap. Real A and B shadows are quoted first. A saved A or B tracked in Earnings in window keeps one of those regular slots. At most 4 of those 16 quotes are test shadows, shared by the 43–60 day test, the 1–13 day test, paper Earnings in window rows, and the VWAP rejection puts, and only when slots are left. The tests do not add a quote on top of the 16. The 60-minute time-stop row adds no Schwab quote. It uses the quote already fetched for that A or B. Earnings in window reads Tastytrade's expected report date once per scan, a read-only market-metrics GET, and uses the Yahoo date already on the row when that read has no date. That read is not a Schwab call, and it does not change the grade. One DXLink session for the core names' 1-minute underlying candles is not a Schwab call. Price-history reads for key levels are 40, under the 60 per minute cap in the level scan. Vol history is 9 reads on the vol scan's own 60 per minute cap.

The extra facts saved with an alert (trend versus VWAP and the 20-day average, SPY and QQQ direction, minutes since the open, IV versus the prior session, estimated aggressor, repeat flow, and a likely spread or hedge) do not add a Schwab request. The 20-day average uses the daily candles already fetched for levels. SPY and QQQ direction uses those names when they are already in the same scan. Repeat flow and recent IV use the volume snapshot already stored. A paired spread is read from the chain already in hand. Grade my trade asks for calls and puts together on that same chain request. The request caps are unchanged: 100 chain-style reads a minute, 60 price-history reads a minute, and a 300 second route limit.

The planning figure is about 800ms per request, so this pass is about 66 seconds. That is longer than the old 60 second route limit. `maxDuration` on the cron, alerts, and flow routes is 300 seconds. Fluid compute allows 300 seconds on Hobby and defaults to 300 seconds on Pro (Pro can go higher). 300 seconds covers this pass, a slower Schwab response, and one rate-limit wait. Reading all 43 names in one pass would go over the 60 per minute history cap. The planning math is in `plannedCronBudget`.

The Flow tab still asks for 9 names at a time so one browser request can finish. Search is one ticker. If many open names outside the core 15 fill the history budget, the added-name group gets smaller so the run still fits, and the cron log states that slower refresh. The normal book does not need that. The scan cron is every 5 minutes and is still 3 entries. Sub-daily cron jobs need a paid Vercel plan. This team is on Pro, and the scan schedule is still 3 entries, under the 100 cron jobs per project allowed on every plan. The cron, alerts, and flow routes ask for 3008 MB. A new A or B is opened as a shadow and marked in that same run, still inside the 16 shadow quotes. The scan keeps one chain per ticker instead of every follow-up copy.

Chain requests stay on the chains endpoint, with `range=NTM`, `strikeCount=6`, and a date window of 60 days. The extra days are the same one chain request per ticker, so a 43–60 day contract is in that response for the test shadows. It does not add a Schwab call, and it does not change the 14–42 day rule for an A or a B. Each ticker also gets two price-history reads: about a month of daily candles, and today's 5-minute candles with the extended session. Those history reads are cached per ticker for a few minutes. Schwab has no parameter for "how many expirations," so after the response the scorer keeps up to 24. Dates about 14 to 42 days out are kept ahead of the very short-dated ones, so a 2 to 6 week expiration is not dropped to make room for this week. Up to 4 expirations in the 43–60 day window, and up to 8 in the 1–13 day window, are kept from that same response even when nearer dates already filled the 24. 0 DTE is not kept for the test. A date past 60 days is not kept for the test. Chain results are cached for about 60 seconds.

Illiquid contracts are hidden by default: open interest at least 500, volume at least 100, and bid-ask spread at most 5% of the midpoint. A contract whose midpoint is $3 or less also has to have a spread of $0.10 or less. Those are the same bars as the Gate. The Flow tab has a checkbox to show the rest. Each row has **Check in Gate**, which opens `/gate` with the ticker, expiration, strike, call or put, and the midpoint as the planned entry.

If Schwab is not connected, the tab says so and links to Reconnect Schwab.

Cron still requires `Authorization: Bearer <CRON_SECRET>` before anything else. It considers contracts that pass those liquidity filters, and only when estimated flow premium is at least `ALERT_MIN_PREMIUM` (default $50,000). `ALERT_OTM_ONLY=true` also requires the contract to be out of the money. A Telegram alert is sent only for a checklist **TAKE** graded **A** or **B**. An A needs at least $100,000 of that flow premium. A B needs at least $50,000. C and D stay on the Flow tab and are not saved in the alert book. At most `ALERT_MAX_PER_DAY` alerts go out on a Chicago trading day (default 5), and an A is sent before a B. The same ticker, call or put, and expiration is not alerted again that day. The Telegram text says the flow is estimated and shows the flow premium plus the ask and the cost of one contract.

## Alert checklist and report

Every Flow row carries a checklist verdict: **TAKE**, **WATCH**, or **SKIP**, a letter grade **A–D**, and two to four plain reasons. Telegram and the Alert Report only receive **A** and **B**. Thresholds that are not already in `app/lib/risk.ts` live in `app/lib/alertConfig.ts`, including the 14 to 42 day window for an A or a B and the daily alert cap.

The checklist uses the Gate for open interest (at least 500), volume today (at least 100), and spread (at most 5% of mid, and $0.10 or less when the midpoint is $3 or under). A failed liquidity check is an automatic **SKIP**, and that letter stays **D**. It is never an A or a B. The ask has to be at least $0.50. One long contract (ask × 100) can cost up to $875 and still be an A or a B. Cheaper than $0.50, or more than $875, stays at C or lower and nothing is sent. $875 is also the loss cap. One contract over $875 names a debit spread in the reason, and it cannot be an A or a B. The scanner grades single long options. A debit spread's max loss is its width, and the Gate compares that width with $875.

Flow premium is estimated as volume × midpoint × 100 from the Schwab chain. It is not an exchange-reported sweep and not a separate field in the volume snapshot. Snapshots store volume (and recent quote points). The premium is computed when the chain is scored, and that same number is what `/api/flow` returns as `notionalPremium`. An A needs at least $100,000 of it. A B needs at least $50,000. Below $50,000 cannot be an A or a B. That A/B dollar split is an assumption. The other A checks still apply: at least 3 of the 4 flow signals, volume at least 2× open interest, and a close strike. Flow strength, days to expiration, and distance from the money decide TAKE versus WATCH. An A or a B also has to be about 2 to 6 weeks out (14 to 42 days). Under 14 days, or past 42 days, the letter stays at C or lower and nothing is sent. The message includes the flow premium, the ask, the cost of one contract, and how many contracts fit under $875 at the ask.

Support and resistance come from that Schwab price history plus high-open-interest strikes on the chain already fetched (a call wall and a put wall). Prior day high, low, and close, the pre-market range, the open, the session high and low so far, an open-range window, a candle VWAP when volume is present, recent swing highs and lows, and nearby round numbers are the other levels. VWAP is the volume-weighted typical price of the candles, not a tick print. The nearest support and resistance, and the distance to each, show on the Flow row, the Gate result, the Telegram alert, and the Alert Report. Those two levels are stored on the alert. No new environment variable.

A call is favored when price is above support with room to the next resistance. A put is the mirror. The grade drops when a call is tight under resistance, a put is tight on support, or the reward to the next level is poor compared with the distance the other way. The letter can be an **A** only when those levels were computed. If price history is unavailable, the grade still stops at **B** and the checklist says so. Round numbers alone do not lift that cap. This is still a rules checklist, not a prediction of profit.

The daily stop reads closed trades in the trade log for the Chicago day. Two losing closes in a row turn a TAKE into **STOP for today** for the rest of that day. A later win does not clear it. There is no weekly loss limit. A week down about 25% of the account ($1,250 at the $5,000 default) is a flag on the log and the Flow tab, and it does not change the checklist.

New alerts, shadows, and paper trades are stamped with a rules version so Learning mode can compare results before and after a checklist change. Older rows stay "Not stamped". Version 2 adds four quality filters. Version 3 also requires buyers for an A: the last price at or near the ask. That is an estimate from the last price, not a trade print. A last price at the bid, between the bid and ask, or missing cannot be an A. It can still be a B. These are filters to be checked on the scorecard. They are not a claim that the next trade makes money. The first 15 minutes after the Chicago open cannot be an A or a B. A likely spread or hedge (similar size on a neighboring strike or the opposite side, same expiration) cannot be an A. A trade that fights both the ticker's trend and SPY and QQQ cannot be an A. Unknown trend, market, or pairing does not change the grade. Earnings on or before expiration still drop the letter and name IV crush. An unknown earnings date still cannot be an A. A short-dated single with earnings today or tomorrow is still skipped unless it is a defined-risk spread. The $875 cap, premium-only risk, unknown-is-not-a-pass, and the two-loss daily stop are unchanged. Nothing places an order.

Each saved A or B stores the open interest and volume from the chain at alert time, plus bid, ask, last, mid, and the spread. On the first scan of the next Chicago trading day that already includes that ticker, the scanner compares the new open interest with those saved numbers. No extra chain call. Open interest up by at least half the saved volume is **Opening confirmed**. Flat, down, or a smaller rise is **Likely closing**. Until that chain is read, the alert says **Pending (checks tomorrow)**. If that next session passes without the contract in a fetched chain, it says the contract was not in the next day's chain. That label is recorded on the alert, the scorecard row, and Learning mode. It does not change the grade. Learning mode can compare confirmed-opening alerts with the others. Older alerts were not checked, and the page says so instead of inventing a result.

After a Telegram send for an A or a B, the cron stores the contract, the quote, the verdict, and the grade, then opens the shadow and marks it on that same run. Later runs re-read the Schwab chain and store the **mid** (not the last trade) and the underlying at about 15 minutes, 1 hour, and the close, plus the percent change in the option mid versus the alert mid. A missing quote or an expired contract is marked and skipped. The outcome label is **win** if the mid is up 20% or more at any of those checks, **miss** if the close mid is down 20% or more and nothing earlier won, and **flat** otherwise. Pending and unscored alerts are left out of the hit rate. That label is an estimate. It is not a fill and it is not trade profit or loss. A daily stop that turns a TAKE into STOP for today does not send a new alert.

Alert Report (session required, same as the other tabs) lists recent alerts and summarizes hit rate, average mid move at 1 hour and at the close, and the same numbers by ticker, by Gate liquidity, and by TAKE versus SKIP. The sample is small until many alerts are graded.

## Trade gate

`/gate` asks for the ticker, expiration, strike, call or put, contracts, and planned entry. It also asks for an underlying stop. The time stop and profit rule start from the exit defaults in `TRADE_RULES`, and she can edit the wording. The loss count is no longer typed. It comes from `/trades`.

`POST /api/gate` (session required) reads the live Schwab chain and runs the checks in `app/lib/gate.ts`:

- Open interest at the strike is at least 500
- Volume today is at least 100 contracts
- Bid-ask spread is at most 5% of the midpoint, and $0.10 or less when the midpoint is $3 or under
- Max loss is at most $875. A long option is `contracts × ask × 100`. A debit spread is `contracts × strike width × 100` (the most that spread can be worth). Leave the width blank for a single option.
- If one contract at the ask is already over $875, the result says so and suggests a debit spread
- The underlying stop, time stop, and profit rule have to be filled in. Time and profit start from the exit defaults: take half off at +40% of the debit, stop at -25% of the debit and never more than $875, and get out if the trade is still flat after 3 trading days. Be out before the last week to expiration. A debit spread uses those same percents on the net debit. Change `TRADE_RULES` to tune them. The 3:00pm Chicago checkpoint is only for grading an alert's midpoint, not for this exit.
- Two losing closes in a row, from the trade log, is a NO for the day. It is not a broker fill log.

`/grade` (session required) is Grade my trade. Enter a ticker, expiration, strike, and call or put. A planned entry and a short thesis are optional. `POST /api/grade` reads the live Schwab chain and grades that contract with the same checklist as the alerts (`gradeContract` in `app/lib/verdict.ts`). The page shows A, B, or Fail, one row per check (pass, fail, or unknown), the quote time, and the bid, ask, last, mid, spread, and likely side from that chain. A missing quote, no flow for that strike, a provider error, a closed market, or a stale quote is unknown, never a pass. An unknown on a required check cannot be an A. Save to Trade Log writes an open paper trade through the existing trade log, including the grade, the check rows, the entry, the thesis, and the quote time. One contract over the loss cap is refused, and so is a new paper trade while the daily stop is on.

`/trades` (session required) is the paper trade log. An A or B Telegram alert includes a Paper trade link that opens this page for that contract. The Flow card and the Alert Report have a Paper trade button that records the same simulated entry. The entry price is the ask (ask × 100 is the cost of one contract). One contract over $875 is refused, and so is a size whose total cost is over $875. Open trades show mark-to-market P/L from the Schwab midpoint when a quote is available. She can close at that midpoint or type an exit. Stats are split by grade A and grade B: win rate, average win, average loss, and total P/L. Two losing closes in a row stop new paper trades for the Chicago day. CSV is `GET /api/trades?format=csv`. Nothing on this page places an order.

`/scorecard` (session required) is the alert scorecard. Every A or B saved in the alert book is tracked as if one contract were bought at the alert ask, whether or not she paper-trades it. Cron marks open shadows with the same chain quote as the trade log (midpoint, or the bid when the midpoint is missing). Up to 16 unique contracts are quoted on a run, oldest mark first, so a long book continues on the next run. A shadow closes with the current exit rules: half off at +40% of the debit (one contract, so that is the whole trade), stop at -25% of the debit with the planned loss capped at $875, out if it is still flat after 3 trading days, and out before the last week to expiration. A full-day NYSE holiday does not count as one of those 3 days. An early close does. Those outcomes stay in their own private store record. An alert that is already a paper trade is left out of the scorecard totals so it is not counted twice. The page shows counts, win rate, average win, average loss, and total P/L for A and B, by ticker, and by call and put, plus a short table. Fewer than 30 resolved alerts is called out as too few to trust. The numbers are estimates from quotes, not fills. Open shadows are marked every 5 minutes and the chain is a snapshot, so an exit can show up late. CSV is `GET /api/scorecard?format=csv`. Nothing on this page places an order.

Alerts saved after research tracking shipped also keep a real quote path for 7 Chicago trading days after entry, or until expiration, whichever comes first. Weekends and full-day NYSE holidays do not count, and the path is not written outside the Central session or the 15:00–15:20 close window. For an A or B this continues after the live scorecard exit. The exit, P/L, and scorecard totals stay on that exit. An older A or B, saved before this tracking, is not backfilled and still stops the extra path once every what-if replay has an exit. C and D are not scorecard trades and are not sent. New C and D grades are not opened as research tracks. The scan does not add marks to C or D tracks already stored, and the 3:30pm candle cron does not fetch their candles. Those rows and any candles already saved stay in Blob. Exit what-ifs use stored 1-minute candles when that contract has them. These 5-minute marks are the fallback when it does not. Exit what-if includes stored C and D tracks only when Learning mode is asked for grades, for example `GET /api/learn?grades=C,D`. With no grades parameter the what-if stays on the scorecard paths. `/api/health` reports `trackedAlertsTotal`, `trackedAlertsActive` (still inside the 7-day window and not past expiration), and `trackedAlertsComplete` (the 7-day window has finished).

A separate scorecard section, labeled **Test: 43-60 DTE**, records contracts the scan already fetched that would pass the other alert rules except that they expire in 43 to 60 days. Each one is a one-contract shadow at the ask, with the same exits. They are not A or B grades, they are not sent, and they are left out of the A/B totals, the alerts, and the notifications. At most 2 are opened on a run and 4 on a Chicago day. The DTE tests, paper Earnings in window rows, and the VWAP rejection puts share at most 4 quotes, using leftover slots inside the existing 16. Fewer than 30 resolved test results is too few to consider widening the 14–42 day window. The 14–42 day rule is unchanged.

A second section, labeled **Test: 1-13 DTE**, does the same for 1 to 13 days. 0 DTE is not included. It has its own cap of 2 opens on a run and 4 on a Chicago day, so it does not use the 43–60 cap. Exits are plus 40%, minus 25%, and flat after 3 trading days. The last-week exit does not apply. The shadow closes at the 3:00 PM Central close on the trading day before expiration, or the same day when it was opened at 1 day. Weekends and full-day market holidays are not trading days. It is not an A or a B, it is not sent, and it is left out of the A/B totals and the 30-trade trust count.

A third section, labeled **Earnings in window**, tracks a saved A or B whose earnings date is 1 to 14 calendar days ahead and still before the last-week exit. Those rows use the same exits as A and B: plus 40%, the current stop, flat after 3 trading days, and out before the last week. A full-day NYSE holiday does not count as one of those 3 days. They stay in the alert book at the same grade and the Telegram alert is unchanged. They are left out of the A/B totals. A contract in the 14–42 day window that the earnings downgrade kept out of A and B can also be tracked here on paper, at most 2 on a run and 4 on a Chicago day. That paper row is not sent. The date comes from Tastytrade's expected report date first, then the Yahoo date already used for the grade. The earnings downgrade itself is unchanged.

A fourth section, labeled **Test: VWAP rejection puts**, paper-buys one put when a core ticker trades above its session VWAP and then closes a 1-minute bar back below it during the Central session. Session VWAP is the volume-weighted typical price of Tastytrade 1-minute underlying candles. The put is the strike nearest the stock, 7 or more days out, with an ask of at least $0.50 and a cost of $875 or less. The entry is the ask. Exits are plus 40%, minus 25%, and flat by the 3:00 PM Central close the same day. At most 2 are opened on a run and 4 on a Chicago day, and one per ticker that day. It is not an A or a B, it is not sent, and it is left out of the A/B totals and the 30-trade trust count. No order is placed.

A separate section, labeled **JG-VWAP paper test**, follows the J.G. backtest. Trend is prior-day EMA8/EMA21 agreeing with the last completed week. The entry is the first 5-minute retest of an hourly pivot break between 9:45 and 14:30 ET, with close×volume VWAP still on that side. Implied move is the prior close times VIX over 100 over sqrt(252). QQQ and SPX both use VIX. A missing VIX close or a daily history that does not reach the 2018-05-01 EMA seed is no trade. It is not an A or a B, it is left out of the A/B totals, and its Telegram message is labeled PAPER TEST - JG-VWAP 0DTE or PAPER TEST - JG-VWAP 1DTE. Both go out through the same Telegram send and stay outside the daily A/B cap. Each message includes ATR used and a suggested size. 0DTE expires that day and is $250 when the 14-day ATR ratio is known. 1DTE uses the next trading day's expiry (weekends and full-day NYSE holidays are skipped) and is $875 when ATR used is from 0.41 through 0.67 and $300 otherwise. Both are closed the same day, at the implied-move stop or at 3:45 PM ET. A missing ATR is $300 for both. If the next-day expiry is not in the chain, that 1DTE entry is skipped and the scan log says so. Scored contracts are floor(suggested size / (ask × 100)), and a size that buys zero contracts is not scored. `JG_VWAP_BUDGET_DOLLARS` ($875) stays as a comparison column and as a line on the cumulative P/L chart, which also splits 0DTE and 1DTE. A contract above $875 is logged as 1 contract on that comparison, flagged over budget, and kept in the SPX over-budget bucket. No order is placed.

A fifth section, labeled **Test: 60-minute time stop**, keeps a second result for each A or B saved from that point on, including one tracked in Earnings in window. Older alerts are left as they are. The saved scorecard row still uses the live exits. This row uses the same entry and exits at plus 40%, minus 25%, or 60 minutes after entry, whichever comes first. The price comes from the live quote and, once a 1-minute option series is stored, from those candles. A minute that trades through both the stop and the target is a stop. It is not an A or a B, it is not sent, it adds no quote, and it is left out of the A/B totals. No order is placed.

`/learn` (session required) is Learning mode. It reads resolved shadows and closed paper trades and breaks them into factors: grade, rules version, flow premium, flow signals, volume versus open interest, days to expiration, moneyness, spread, implied vol, volume jump, distance to the next level, earnings, side of the quote, likely side, opening or closing, trend alignment, SPY and QQQ, a likely spread or hedge, flow repeated from the prior session, minutes since the open, IV versus the prior session, call or put, ticker, time of day, and day of week. A paper trade saved from Grade my trade keeps its per-check results, and those checks appear here after the trade is closed. The 43–60 day test, the 1–13 day test, and Earnings in window are their own days-to-expiration buckets so they can be compared with 14–42. They are left out of the other factors. Earnings in window does not change the earnings downgrade. The VWAP rejection puts, the 60-minute time stop, and the JG-VWAP paper test stay on the scorecard and are left out of Learning mode. Each bucket shows count, win rate, average win, average loss, and total P/L. Factors are ranked by how far the win rates sit apart. A bucket or a factor with fewer than 30 resolved results is labeled too few to trust. The short summary is filled in from those counts. It is not a model, and it does not call a pattern proven. Suggestions, when a bucket has at least 5 results and more losses than wins, are suggestions only. They do not change a grade, a threshold, or the $875 cap. A row can be opened to see why it ended (target, stop, time stop, or expiration) and the best and worst stored marks. New alerts save those grading inputs at send time. Older alerts are filled in only from numbers already on the alert. Implied vol, delta, and the same-day volume jump stay unknown when they were not stored, and that factor leaves them out. Exit what-ifs replay the stored 5-minute quote path under other take-profit, stop, time-stop, and trailing-stop rules. They are estimates for comparison. They do not change the live exits. Older shadows that stored only the best and worst price are left out. A what-if with fewer than 30 resolved paths says so. CSV of the per-alert table is `GET /api/learn?format=csv`. With nothing resolved yet, the page says so and does not invent results. Nothing on this page places an order or reads a new chain.

The result also shows the checklist grade for that contract. The Gate's own PASS or NO is unchanged.

Each check is PASS or FAIL. Any FAIL makes the overall result **NO**. Quotes Schwab marks as delayed are a FAIL, because this account needs real-time data.

The checks are pure functions. `npm test` runs them against fixture chains and does not call Schwab.

## Telegram setup

1. Message @BotFather → `/newbot` → copy the token.
2. Start a chat with the bot and send `/start`.
3. Open `https://api.telegram.org/bot<YOUR_TOKEN>/getUpdates` once and copy `chat_id`. That URL contains the bot token, so do not share it or commit it.
4. Store `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` as Sensitive variables.
5. After you are signed in, use **Send test Telegram alert** on the Alerts tab.
6. To repeat AVWAP trade-open alerts until they are acknowledged, also store `TELEGRAM_WEBHOOK_SECRET` as a Sensitive variable. Pick any long random string and do not commit it. If that variable is unset, an AVWAP open alert is sent once and is not repeated.
7. After the secret is saved, sign in and POST `/api/telegram/setup` once. That registers the Telegram webhook for the Got it button and for replies. POST `/api/telegram/avwap-test` sends a labeled test alert through the same path. It does not open a paper trade. GET `/api/telegram/avwap-status` lists the last 20 pending and recent AVWAP alerts without the message text.
8. Non-AVWAP Telegram alerts are muted by default. AVWAP trade-open alerts, including the AMD, MSFT, and AMZN paper trial opens, and a scanner-failure warning still send. Sign in and POST `/api/telegram/mute` with `{"muted": false}` to turn the other alerts back on, or `{"muted": true}` to mute them again. The Alerts tab shows the same switch. No redeploy is required.

The AMD, MSFT, and AMZN trial is a separate paper book on the AVWAP page and at `GET /api/avwap-trial`. It does not change the nine-name AVWAP book. It runs in the existing 5-minute scan after that book is saved. No extra cron. Trial exits are not sent to Telegram.

Two shadow paper books run in that same AVWAP pass and are shown on the AVWAP page and at `GET /api/avwap-shadow`. They use the signal and the quote the live book already loaded. Tastytrade stays primary. Schwab is still only the automatic backup, and a shadow book does not call Schwab on its own. Skip Monday ignores a signal bar whose New York date is Monday. Skip before 9:45 ignores a signal bar that closes before 9:45 AM New York. A bar that closes at 9:45 is kept. Each book has its own one-position-per-ticker slot, so a skipped signal leaves that book free for a later signal. Exits match the live book: sell at the bid at +50%, otherwise on the expiry-day final scan (3:55 PM New York, or 12:55 PM New York on an early close). There is no stop. Shadow opens and exits do not send Telegram and do not change the live book, the trial, or the AVWAP-only scan pause. Each shadow trade stores the entry bid, ask, and spread, the bid and ask at each scan until the exit, and the exit reason. Every fresh AVWAP signal is logged with the ticker, side, New York weekday, signal bar time, gap size and direction, distance from VWAP, and the entry bid and ask, including signals a book skips. The shadow log is its own blob, `schwab/avwap-shadow-book.json`, on the same store as the live book.

The 5-minute scan can be limited to AVWAP. The default is paused. GET and POST `/api/scan/pause` with `{"paused": true}` or `{"paused": false}` while signed in or with the cron bearer. The Flow, Alerts, Trade Log, Scorecard, and EOD Flow pages show the banner. EOD flow, GEX, candles, the daily note, and the AVWAP repeat cron are separate and are not paused by this switch. `SCAN_PAUSE_NON_AVWAP=0` forces the full scan on.

## Deploy notes

Do not deploy from this branch until the owner checklist on the pull request is done. Production deploys stay on `main`.

## Security

- The app never places orders and never submits broker transactions.
- API keys stay on the server.
- The cron secret is not accepted from a URL.
- Do not commit `.env.local`.

## Disclaimer

Educational and research use only. Not financial advice. Options involve a significant risk of loss.
