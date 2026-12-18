# lovlyaskins: Skinport deal scanner

Tampermonkey userscript for skinport.com (CS2). Work in progress, built in stages.
The full guide (install, every setting) comes with stage 1.

## Stage 0: capture real site data

`tools/skinport-capture.user.js` records what Skinport loads, so the scanner can
be built from real requests instead of guesses.

1. Tampermonkey → **Create a new script** → delete the template → paste the file → **Ctrl+S**.
   In Chrome, Tampermonkey also needs **Allow User Scripts** turned on in the extension's details page.
2. Open the Skinport CS2 market with **ОНЛАЙН** on and **Сначала новые** selected. Reload once.
3. Leave it running for 1–2 minutes. Scroll down once, open one listing, go back.
4. Click **Download capture** in the green box at the bottom left. You get `skinport-capture-<time>.json`.
5. Send that file. Turn the script off afterwards.

What it saves: fetch/XHR requests and responses, websocket frames, the rendered page
without CSS, and up to 6 example listing cards.
Values under names like token, csrf, email, session, steamid, tradelink or balance are
replaced with `[redacted]`. Your Skinport username and avatar can still be in the page HTML.
Binary websocket frames can't be scrubbed by name. Nothing leaves your browser
except the file you send.
