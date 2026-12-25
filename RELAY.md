# Setting up the relay (Pocket Casts and Hoopla)

You only need this if Earshot says **"Pocket Casts didn't let this site connect directly."**
Pocket Casts' servers may only answer requests from their own website. The relay is a
tiny free service you run that passes Earshot's requests along. It stores nothing, and
it only answers requests from your own Earshot site.

Takes about 2 minutes. A computer is easiest, but a phone browser works too.

1. Go to **https://dash.cloudflare.com/sign-up** and make a free account (or sign in).
2. In the left menu open **Compute (Workers)** → **Workers & Pages**, then click **Create** → **Create Worker**
   (the "Hello World" starter is fine).
3. Name it something like `earshot-relay` and click **Deploy**.
4. Click **Edit code**. Delete everything in the editor and paste in the contents of
   [`relay/worker.js`](relay/worker.js) from this repo.
5. Click **Deploy** again.
6. Copy the worker's address. It looks like `https://earshot-relay.YOURNAME.workers.dev`.
7. In Earshot: **Year** tab → **Pocket Casts** → **Relay (advanced)** → paste the address → **Connect**.

The same relay also serves Bedside's Hoopla import. If you set yours up before Hoopla
support was added, update it: open the worker, **Edit code**, replace everything with the
new `relay/worker.js`, and **Deploy**. Pocket Casts keeps working.

If you ever host Earshot somewhere other than `https://meander7.github.io`, change
`ALLOWED_ORIGIN` at the top of `worker.js` to match.
