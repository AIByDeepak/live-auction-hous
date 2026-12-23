# Decisions

Each section gives the choice, what else was considered, and what it costs.

## 1. A Postgres row lock decides bid order

**Choice.** Every bid runs `SELECT ... FOR UPDATE` on its auction row, decides, writes and commits. Two servers cannot both decide at once, so there is one order, one winner and one price. "Has the auction ended?" is also answered after the lock is held, using Postgres's clock.

**Considered.**
- *Redis with a Lua script:* faster, but the winner would live in memory while money lives in Postgres. A crash between the two is exactly the lost bid the brief forbids.
- *Optimistic updates with a version number:* fine for quiet auctions. With 200 people on one price, most attempts would fail and retry.
- *One owner process per auction:* highest throughput, but needs routing, failover and leader election.

**Cost.** Bids on one auction are handled one at a time. For a much larger room I would move to the owner-process design.

## 2. Every bid request goes in a ledger, including refused ones

**Choice.** `bid_requests` stores each request with its position, answer and reason. `bids` holds what the room sees.

**Why.** "No lost bids" can be checked rather than claimed. Cancelling a bid is also simple and correct: replay the ledger without it through the same engine. Subtracting one bid from a price that automatic bids depend on is easy to get wrong.

**Cost.** More rows, and replay time grows with the number of bids in that auction.

## 3. The client chooses a bid id, so retries are safe

If a connection drops, the browser cannot know whether its bid landed. It sends the same id again, possibly to the other server, and gets the original answer. nginx can therefore also retry bids on the other server. A repeated id with a different amount is refused.

## 4. Postgres LISTEN/NOTIFY instead of Redis pub/sub

**Choice.** The event row and its notification are part of the bid's transaction. Postgres delivers it only after commit, in commit order.

**Considered.** Redis pub/sub or Kafka. Publishing after commit can lose a message if the process dies in between, and publishing before can announce a bid that never happened.

**Cost.** Payloads are limited to 8 KB, and NOTIFY takes a global lock at commit, which would matter at high volume. Events have sequence numbers, so a client that notices a gap reloads the room.

## 5. The bid engine is a pure function

`engine.ts` has no clock, database or randomness. The same code handles live bids, replays and the fraud simulator, and 3,000 random auctions test it for rules such as "nobody pays more than their maximum".

Rules I had to choose:
- Equal maximums: the earlier one wins.
- A maximum that covers the reserve moves the price to the reserve.
- A plain bid is taken at its full amount. A maximum bid pays only what is needed.
- Raising your own maximum does not extend the auction.
- Money is whole cents, never decimals.

## 6. Countdown: server time measured against a stopwatch

**Choice.** The browser asks the server for the time over the WebSocket, keeps the sample with the shortest round trip, and measures from `performance.now()`. That counter ignores the device clock, so a wrong clock, or one changed mid-auction, does not move the countdown. Both servers also align to Postgres's clock.

**Considered.** Sending "seconds left" on every tick: more traffic, and wrong by the network delay. Computing `endsAt - Date.now()`: wrong whenever the device is.

The countdown is only a display. The server decides whether a bid was in time.

## 7. Anti-sniping has a cap

A bid in the last 30 seconds moves the end to 30 seconds from now, never later than the original end plus the cap. Without a cap, two bidders could keep an auction open forever.

## 8. Both servers run the scheduler

Each server checks for auctions to open or close every 250 ms, then checks again after taking the lock. Whoever is second finds nothing to do. There is no leader election, and either server can die. A unique index also prevents two open orders for one item.

## 9. The auctioneer's model never sees a number

**Choice.** Before an auction, one AI call writes sentence patterns such as `{price}, thank you {bidder}.` Any pattern with a digit, number word, currency sign or claim like "sold" is thrown away. The server fills in the price while committing the bid.

**Considered.** Asking a model to comment on each bid and checking its answer. That adds seconds of delay, uses up a free tier in one busy auction, and leaves the checker as the only protection.

**Cost.** Commentary is less spontaneous. "Going once", "Sold" and other outcomes always use fixed wording.

## 10. AI describes the item; sold data sets the price

A vision model identifies the item. The price is the weighted median of similar sold items, adjusted for condition, with the matches shown to the seller. A model asked for a price would give a confident number with no source. Matching uses Postgres `pg_trgm`; embeddings would handle synonyms better but need another model.

Gemini, Groq and Ollama are supported, so no single free tier is required. If none is available, the app says so instead of pretending to have looked at the photo.

## 11. Fraud detection is a weighted score, not a model

**Choice.** Shill bidding is about one bidder's relationship with one seller, so each pair is scored on eight signals: same device, shared address, loyalty to one seller, never winning, being outbid, leaving early, quick replies and finishing second.

**Considered.**
- *A trained classifier:* I have only simulated data, so it would learn my simulator. It would also be harder to explain to the person being accused.
- *Asking an LLM:* slow, different each time, and hard to measure.

**Threshold.** 0.70, chosen on separate seeds. A lower one catches more but buries the admin in honest collectors. Camouflaged shills are the weak spot, at about half caught.

**Alerts never punish automatically.** A false alarm costs an admin a minute; a wrongful suspension costs a customer.

## 12. A job table for money, n8n only for staff alerts

**Choice.** Jobs are written in the same transaction as their cause. A sale cannot commit without its charge job.

**Considered.** Running everything in self-hosted n8n. It is good for editing flows visually, but a webhook call can be lost between a sale and its charge.

**So n8n is optional and does what suits it:** alerts to the house team, which staff may want to change without touching code. The worker queues each alert as a job, so if n8n is down the sale is unaffected and the alert arrives later.

**Cost.** Changing a flow means changing code. Emails can very rarely repeat if the worker dies right after sending.

## 13. Payments

- Card details go straight to Stripe Checkout and never reach this app.
- Cards are confirmed by reading the session back from Stripe, because a laptop has no public address for webhooks. In production I would add webhooks as well.
- Each charge has an idempotency key, so a retry cannot charge twice.
- A declined card moves on to the next bidder. A Stripe outage retries instead, because it is not the buyer's fault.
- The next bidder is asked for their own highest bid and must accept before being charged.

## 14. Stack

Node 22 runs the TypeScript files directly, so the backend has no build step. React and Vite make a static app, because there is nothing to render on a server behind a sign-in. Photos are stored in Postgres so both servers can read them; at scale they belong in object storage.

## What I would do next

1. Stripe webhooks and saved-card re-authentication.
2. Rate limits on sign-in, sign-up and bidding.
3. Fraud tuning on real, labelled cases.
4. Embedding search for price matches.
