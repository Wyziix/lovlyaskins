# Skinport Deal Scanner

Tampermonkey userscript for skinport.com (CS2 market). It reads listings as they arrive,
hides everything that isn't a deal, sounds an alarm on deals, and can auto-buy only
"sure" deals. Profit is calculated for **reselling on Skinport** (you keep the item in
your Skinport inventory and relist it).

Status: built and tested on a fake Skinport-like page (`tests/`). **Not yet confirmed on
the real skinport.com.** First run: keep it in DRY-RUN and check the panel's health box.

## Install

1. Install Tampermonkey (Chrome, Edge, Firefox or Brave).
2. Chrome/Edge: open the extension's details page and turn on **Allow User Scripts**
   (or Developer mode on older versions). Without it, no userscript runs.
3. Tampermonkey icon → **Create a new script** → delete the template → paste the whole
   `skinport-deal-scanner.user.js` → **Ctrl+S**.
4. Open the Skinport CS2 market, turn on **ОНЛАЙН / Live** and sort by **newest**. Reload once.
5. Click **ARM SOUND** in the panel (bottom right). Browsers block sound until you click
   on the page once per session.

Keep the Skinport tab open and visible, ideally in its own window. Chrome slows down
hidden tabs. The alarm sound keeps playing in the background, but buying needs the
page in front.

**Updating:** open the install link again. Tampermonkey shows an *Update* page; your
settings and log are kept. If it still shows the old version, wait a few minutes
(GitHub caches the file).

**Several Skinport tabs:** only one market tab is the *scanning* tab. It alarms, opens
tabs, sends Telegram messages and buys. Other market tabs show **STANDBY**, still add
badges and hide cards, and offer **Scan in this tab**. ACKNOWLEDGE in any tab silences
the alarm everywhere. Item pages and other Skinport pages don't show the panel.

## How it works

1. **Reading listings.** The script hooks the page's `fetch`, `XMLHttpRequest` and
   `WebSocket` before Skinport's code loads. It decodes socket.io frames (JSON text and
   MessagePack binary) and picks out every object with a market hash name, a price and a
   sale id. If that fails, it falls back to reading the cards' text. Cards are found by
   their links to `/item/<name>/<saleId>`. A MutationObserver plus a 2-second rescan
   keep up with new cards.
2. **Prices.** Every 5–15 min it downloads two bulk files from Skinport's public API
   (`/v1/sales/history` and `/v1/items`, EUR) and caches them in Tampermonkey storage.
   No Steam requests and no per-item rate limits.
3. **Resale reference** = the lowest of: 7-day median sale, 24h median sale (when there
   were enough sales), the cheapest other listing of the same item, and the median of the
   item's **latest sales** (see below).
4. **Net profit** = (reference − undercut) − Skinport seller fee − buffers − what you pay.
   All maths runs in whole cents.
5. **Tiers.** Each card gets a badge; non-deals are hidden. See the rules below.
6. **Alerts.** SURE deals and buy stops: looping alarm until you click ACKNOWLEDGE.
   DEAL alerts: 3 short beeps (or looping, if you turn that on). Also a desktop
   notification, flashing tab title, red pulsing card, the item opened in a background
   tab, and an optional Telegram message.
7. **Buyer.** Only for SURE deals, only within your limits, and only in the mode you chose.

### Worked example (default settings)

Buy at €10.00, resale reference €18.00 (cheapest other listing):
list at €17.64 (2% undercut) → fee 8% = €1.41 → €16.23 → 2% buffer → €15.91.
Net profit €5.91, margin 59.1%. At default settings, a 15% margin needs a price about
23% under the reference, but nothing alerts or gets bought unless it is at least 28% under.

## Tiers

**SURE (auto-buy)**: every rule must pass:
- price at least *Min discount %* (28; Battle-Scarred 34) under the resale reference
- price at least *Skinport minimum order* (€5): Skinport refuses checkouts under €5
- net margin ≥ *Min net margin %* and net profit ≥ *Min net profit*
- Skinport sales in 7 days ≥ *Min Skinport sales in 7 days*
- price between *Min price* and *Max price*
- not falling: 7-day median at most *Max drop %* under the 30-day median
- trade lock ≤ *Max trade-lock days*
- name not on *Never auto-buy* or *Blacklist*
- listing data came from the network (has the English market name), and the price on the
  card matches the data

**DEAL (alert)**: not sure, but the price is at least *Min discount %* under the
resale reference (e.g. volume below the auto-buy rule, or under €5). The item also needs at least *Min Skinport sales in 7 days for
an alert*, because items that almost never sell have unreliable medians.
If listing data couldn't be read from the network, a card can still alert on Skinport's
own shown discount (*Page-only alert at Skinport discount %*), after a 6-second wait.

**Everything else**: hidden. **Show all** in the panel shows them dimmed, with the reason
in the badge tooltip.

Safety: while sales data is missing, or card prices can't be read, nothing is hidden.

## Latest sales

Skinport's item page has a *Latest sales* list (the last 10 sales: date, float, price).
When a deal shows up, the tab the scanner opens reads that list and hands it to the
scanning tab, which then recalculates the deal with the median of those sales. The Deals
list shows `last 10: med €X, low €Y`, and the badge tooltip shows median, low, high and
over how many days they sold.

With *Check latest sales before buying* on (default), auto-buy waits for that list (up to
20 s) and only buys if the deal still passes. If the item tab can't be read in time, the
deal is skipped and logged. Latest sales are reused for 12 hours.

## Auto-buy modes

| Mode | What happens |
|---|---|
| **dry** (default) | Nothing is clicked. A SURE deal that passes the limits is logged as `would-buy`. |
| **rehearsal** | Adds the item to the cart, opens the cart, finds the pay button, highlights it and **stops**. Nothing is paid. Remove the item from the cart afterwards. |
| **live** | Same steps, then clicks pay. Can only be turned on after one successful rehearsal, and asks you to confirm. |

The buyer stops and sounds a different alarm when anything is off:
- a captcha, Cloudflare check, 3-D Secure, bank or payment-provider frame, or a dialog
  asking to confirm, verify or enter a code
- the card price differs from the data, or the cart already has items
- a button isn't found, Skinport balance isn't shown as the payment method, or the pay
  button is disabled
- no success message within 25 s after paying

It never tries to get past a captcha or bot check.

**Kill switch**: the red **KILL AUTO-BUY** button or **Ctrl+Shift+K**. It turns auto-buy
off right away and saves that, so it stays off after a reload. Turn it back on in Settings.

**Limits**: hard max per item, daily budget, max buys per hour, same-item cooldown.
Live limits count every attempt that got an item into the cart, even if it was then
stopped. That's deliberate. Dry-run keeps its own counters, so dry logs show what live
would really have done.

**Purchase log**: panel → Purchase log. Shows would-buys, skips (with reason),
rehearsals, buys and stops. **Export CSV** has time, mode, result, item, price,
resale reference, expected profit, margin, sale id, link, note.

## Settings (panel → Settings → Save)

Settings saved by an older version are raised to the new minimums on first load
(min discount 28%, min prices €5). Values you set higher are kept.

### Resale math
| Setting | Default | Meaning |
|---|---|---|
| Skinport seller fee % | 8 | Fee Skinport keeps when your resale sells. |
| Undercut % | 2 | You list this much under the reference so it sells fast. |
| Safety buffer % | 2 | Haircut on what you get back, for price moves before it sells. |
| Extra buffer % per trade-lock day | 0 | Added per day of remaining trade lock. Raise it if locked items can't be relisted right away. |
| Buyer fee % | 0 | Extra you pay on top of the price. 0 for Skinport balance. |
| Payout fee % | 0 | Cost of cashing out balance, if you want it counted. |
| Reference: 7-day median sale | on | Median Skinport sale, last 7 days. |
| Reference: 24h median sale | on | Median Skinport sale, last 24 h. |
| Min 24h sales to use 24h median | 3 | Below this, the 24h median is ignored. |
| Reference: lowest other listing | on | Cheapest other listing of the same item. Refreshed every 5 min, so it can be a bit stale. |
| Reference: median of the latest sales | on | From the item page's *Latest sales* list. |
| Latest sales to use | 10 | |
| Reuse latest sales for (hours) | 12 | |
| Reference: Skinport suggested price | off | Skinport's "reference price" shown on cards. |

### What to show
| Setting | Default | Meaning |
|---|---|---|
| Min price to consider (€) | 5 | Cheaper listings are hidden. €5 is Skinport's minimum order. |
| Min discount % (alerts and auto-buy) | 28 | Nothing alerts or gets bought unless the price is at least this far under the resale reference. |
| Min discount % for Battle-Scarred | 34 | Very worn skins resell slowly, so they need more. |
| Min discount % for Well-Worn | 28 | Same for Well-Worn. The higher of this and the general minimum counts. |
| Min Skinport sales in 7 days for an alert | 3 | Cuts junk alerts on items that rarely sell. 0 = off. |
| Page-only alert at Skinport discount % | 28 | Only used when listing data couldn't be read from the network. |
| Blacklist | empty | Name parts separated by `\|`; matches are hidden completely. Example: `Sticker \|Graffiti`. |

### Auto-buy rules
| Setting | Default | Meaning |
|---|---|---|
| Min net margin % | 15 | After fee, undercut and buffers. |
| Min net profit (€) | 0.50 | Skips tiny wins on cheap items. |
| Min Skinport sales in 7 days | 7 | Liquidity check. |
| Min price / Max price (€) | 5 / 150 | Auto-buy price range. |
| Max drop of 7d median vs 30d % | 5 | "Not falling" rule. |
| Max trade-lock days | 8 | 0 = only instant items. |
| Check latest sales before buying | on | Waits for the item page's latest sales; buys only if the deal still passes. |
| Wait for latest sales (s) | 20 | Skipped if not read in time. |
| Never auto-buy | `Doppler` | Still alerts, never buys. Doppler phases share one market name, so their reference price is unreliable. |

### Buyer and limits
| Setting | Default | Meaning |
|---|---|---|
| Auto-buy enabled | on | Off = no buying and no dry-run log. The kill switch turns this off. |
| Mode | dry | dry / rehearsal / live (see above). |
| Skinport minimum order (€) | 5 | Skinport refuses checkouts under this. Cheaper items are never bought. |
| Hard max price per item (€) | 150 | Never buys above this. |
| Daily budget (€) | 100 | Per calendar day (your computer's time). |
| Max buys per hour | 3 | |
| Same item cooldown (min) | 60 | Never buys the same item name twice within this time. |
| Max age of price data (min) | 20 | No buying on older sales data. |
| Kill switch hotkey | Ctrl+Shift+K | |

### Buyer: button texts
The texts the buyer looks for on Skinport, separated by `|`, case-insensitive (Russian
and English by default). Edit these if rehearsal can't find a button: *Add to cart*,
*Checkout*, *Pay*, *Balance payment* (live mode only pays if this text is on the
checkout page), *Success message*.

### Alerts
| Setting | Default | Meaning |
|---|---|---|
| Sound volume | 0.5 | 0–1. |
| Repeat the alarm for DEAL alerts | off | Off = 3 short beeps per DEAL. SURE deals and buy stops always repeat until acknowledged. |
| Open the item in a new tab for | sure + deals | Opens the listing in a background tab next to the scanner. `sure` = only deals it would buy. `off` = never. |
| Max new tabs per 10 min | 5 | Stops a flood of tabs. |
| Desktop notifications | on | Click one to jump to the card. |
| Telegram bot token / chat id | empty | Create a bot with @BotFather, send it a message, get your chat id (e.g. from @userinfobot). Stored only in Tampermonkey storage. |
| Telegram on deals / on buys and stops | on / on | |

## Panel

- Pills: SCANNING / STANDBY / NO CARDS, ARMED / NOT ARMED / MUTED, DRY-RUN / REHEARSAL / LIVE / AUTO-BUY OFF,
  ALARM or NEW DEAL (click it to acknowledge).
- Buttons: ARM SOUND, ACKNOWLEDGE (all tabs), Mute/Unmute (all tabs, remembered), Show all, KILL AUTO-BUY.
  Clicking a desktop notification also acknowledges.
- **Health box**: red or yellow lines when something broke: no cards found, no network
  data, data that never matches a card, unreadable prices, sales data missing or stale,
  card price ≠ data price, recent errors. Green "Health: OK" when all is fine.
- Counters: cards shown/hidden, cards matched to network data, deals, sure, would-buy,
  spent today, network traffic seen.
- Tabs: Deals (last 40 alerts), Purchase log, Settings. In Deals, **open** opens the
  listing in a new tab and **find** scrolls to the card if it's on the current page.

## Known limits

- Skinport card links are `/item/<name>` without the offer id. Opened tabs use
  `/item/<name>/<sale id>` built from the network data. The opened tab shows a green banner
  when the deal price is on the page, a red one when it isn't (another seller's offer);
  then use **find** in the scanner tab. Deals with no known offer id say *(item page)*.

- Skinport locks `XMLHttpRequest`, so data the site loads that way can't be read. The
  live websocket feed and the page itself still work.
- **Not yet confirmed on the real site.** The network format, card links and button
  texts are based on Skinport's public docs and your screenshot. If the health box shows
  errors, run `tools/skinport-capture.user.js` (see below) and send the file.
- Float, pattern and stickers are ignored. The reference price is per market name. A
  low-float or sticker premium won't show as a deal; an expensive pattern can look like one.
- The cheapest-listing reference is up to 5 minutes old.
- Skinport's terms may not allow automated buying. Using live mode is your call and your
  account's risk.

## Tests

- `node tests/run-tests.js`: 62 unit tests (fees, reference, tiers, guards, decoding, CSV).
- `tests/test.html`: the same tests in a browser (open the file).
- `node tests/e2e-fake-site.js`: runs the script on a fake Skinport-like page (needs
  `npm i ws` and Playwright): hiding, badges, alerts, opened tabs, mute, dry-run,
  rehearsal, live success, captcha stop, non-empty cart, two tabs (standby + shared
  acknowledge), price API down, live mode locked until a rehearsal.

## Capture tool (for debugging)

`tools/skinport-capture.user.js` records Skinport's requests, websocket frames and page
HTML into one JSON file, so the scanner can be fixed against real data:

1. Turn the scanner off, then install the capture script the same way.
2. Open the market with ОНЛАЙН on, reload, wait 1–2 min, scroll once, open one listing,
   go back.
3. Click **Download capture** (bottom left) and send the file.

Values named like token, csrf, email, session, steamid, tradelink or balance are replaced
with `[redacted]`. Your Skinport username can still be in the page HTML.
