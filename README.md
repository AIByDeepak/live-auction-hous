# Paddle: AI-powered live auction house

Sellers list items with AI help, bidders compete in real time across many auctions, and an AI auctioneer and fraud detector run alongside. Built for the BuildableLabs Wildcard Generalist Engineer assessment. All three phases are included, and [every requirement is mapped below](#every-requirement-in-the-brief).

## Start it

You need Docker. Nothing else, and no keys.

```
docker compose up --build
```

| Open | What it is |
|---|---|
| http://localhost:8080 | The auction house, through the load balancer |
| http://localhost:8025 | Every email the system sends (Mailpit) |

Sign in with one click from the demo accounts on the sign-in page. All demo passwords are `demo1234`.

| Account | Use it to |
|---|---|
| asha@demo.test, ben@demo.test | Bid against each other (use a second browser or a private window) |
| declined@demo.test | Win an item and have the payment fail |
| seller@demo.test | List items |
| admin@demo.test | Review fraud alerts, cancel bids, suspend accounts |

To wipe everything and start fresh: `docker compose down -v`.

### Optional: real AI and Stripe test mode

Copy `.env.example` to `.env`, add keys, and run `docker compose up -d` again.

- **AI (free tier):** set `GEMINI_API_KEY` or `GROQ_API_KEY`, or point `OLLAMA_URL` at a local model.
- **Payments:** set `STRIPE_SECRET_KEY` to an `sk_test_` key. Live keys are refused.

To check the AI connection: `docker compose exec backend-1 node tools/aitest.ts`.

### Optional: n8n workflow

n8n is not needed to run the project. To add it:

```
docker compose -f docker-compose.yml -f docker-compose.n8n.yml up -d --build --wait
```

It imports and switches on [`automation/n8n/auction-operations.json`](automation/n8n/auction-operations.json), which emails the house team when an item is sold, paid for, not sold, or offered to the next bidder, and when a payment fails. Those emails go to operations@paddle.test in [Mailpit](http://localhost:8025). To see the workflow, open http://localhost:5678 and create a local owner account.

### Without keys

Without an AI key, the listing assistant says so and drafts only from the seller's note; the auctioneer uses built-in lines. Without a Stripe key, payments are simulated.

## Architecture

```
 browser ── nginx :8080 ──┬── backend-1 ──┐
   HTTP + WebSocket       └── backend-2 ──┴── Postgres ── automation worker ── Mailpit
```

| Folder | Contents |
|---|---|
| `/app` | React web app |
| `/backend` | API, WebSockets, bid engine, AI, fraud detection, test tools |
| `/automation` | Worker for charges, next-bidder offers, invoices, payouts, relisting |
| `/nginx` | Load balancer |

Postgres orders every bid by locking the auction row. The reasons are in [DECISIONS.md](DECISIONS.md).

## Test commands

Run these while the stack is up.

| Command | What it does |
|---|---|
| `docker compose run --rm tools featuretest` | Walks through every feature in the brief and checks each result |
| `docker compose run --rm tools loadtest` | 200 bidders on one auction across both servers, then 12 checks |
| `docker compose run --rm tools fraudtest` | Generates auctions with planted shills, prints caught and false alarms |
| `docker compose run --rm tools verify-auctioneer` | Checks every announcement ever made against recorded bids |
| `docker compose run --rm tools demo` | Sets up a failed payment, so Asha has an offer waiting on her account page |
| `docker compose run --rm tools bots` | Creates a 2-minute auction and sends bots to it |
| `docker compose run --rm tools test` | Unit and property tests |

Options go after `--`:

```
docker compose run --rm tools loadtest -- --bidders 200 --duration 60
docker compose run --rm tools bots -- --auction AUCTION_ID --count 10 --max-low 50 --max-high 800 --timing mixed
docker compose run --rm tools bots -- --count 5 --timing snipe --snipe-seconds 5 --duration 60
docker compose run --rm tools fraudtest -- --markets 100 --seed 5000 --verbose
```

Bot timing is `steady`, `burst`, `snipe` or `mixed`. `--pause` sets seconds between bids and `--use-max` the share of bots that use maximum bids.

## Measured results

Runs 1 to 4 were measured on a 2-core Linux machine with two backend processes, nginx and Postgres 16 running directly on the host. The Mac and GitHub runs use Docker Compose, which is the setup you get from this README. Docker Desktop on a laptop is slower, so expect times like the Mac's. The same commands run on every push (see the Actions tab).

### Load test: 200 bidders, one auction, two servers

| Run | Bids sent | Recorded | Accepted | Winners | Final price | Independently computed | Median | 95th percentile |
|---|---|---|---|---|---|---|---|---|
| 1 | 2,778 | 2,778 | 186 | 1 | $19871.73 | $19871.73 | 6 ms | 339 ms |
| 2 | 2,622 | 2,622 | 190 | 1 | $19753.46 | $19753.46 | 6 ms | 245 ms |
| 3 | 3,066 | 3,066 | 200 | 1 | $19860.79 | $19860.79 | 7 ms | 265 ms |
| 4 (server killed) | 2,906 | 2,906 | 200 | 1 | $19929.60 | $19929.60 | 8 ms | 265 ms |
| Docker Desktop, on a Mac | 3,849 | 3,849 | 199 | 1 | $19797.92 | $19797.92 | 138 ms | 1,108 ms |
| Docker, on GitHub | 2,395 | 2,395 | 191 | 1 | $19945.55 | $19945.55 | – | – |

All 12 checks passed in every run. In run 4, one server was killed with `kill -9` mid-auction and restarted ten seconds later. Most bids are refused because 200 bots race for the same next price; a refusal is recorded with its reason, like any other bid.

The final price is recomputed by separate logic inside the load test, and bids sent are compared with what each bot remembers sending, not with the server's own totals.

### Fraud detection: 40 simulated markets, seeds 1000 to 1039

2,804 auctions, 56,397 bids, 151 planted shill accounts.

| | Result |
|---|---|
| Caught | 135 of 151 (89.4%) |
| Missed | 16 |
| False alarms | 28 of 11,183 honest seller-bidder pairs (0.3%) |
| Precision | 82.8% |

| Shill type | Caught |
|---|---|
| Same device as the seller | 28 of 28 |
| Separate identity | 31 of 31 |
| Ring of two accounts | 60 of 62 |
| Camouflaged (slower, and bids elsewhere too) | 16 of 30 |

All 28 false alarms were honest people who resemble shills: loyal collectors (13), low-budget fans of one seller (12) and housemates of a seller (3). A same-device rule alone catches 28 of 151 with no false alarms.

Weights and the threshold were chosen on seeds 1 to 30; these seeds were not used for tuning. **The bidders are simulated, and the simulator and detector were written together, so expect worse numbers on real data.** That is why an alert asks a person to decide and never suspends anyone by itself.

## Try each feature

1. **Live bidding.** Sign in as Asha, then press "Start a 2-minute demo auction". Open the same link as Ben in a private window and bid back and forth.
2. **Maximum bids.** As Asha, set a maximum of 500. As Ben, set 300. Asha stays ahead at one increment above 300.
3. **Many bidders.** Run the `bots` command with the auction id from the address bar.
4. **Anti-sniping.** Bid with less than 30 seconds left. The clock returns to 0:30. Extra time stops at the cap (5 minutes by default).
5. **Reserve price.** The seeded Leica has a reserve (live for 15 minutes after first start; after that, list an item with a reserve as the seller). The room shows "Not met yet", and it does not sell below it.
6. **Wrong device clock.** In an auction room, open "Developer: wrong device clock" and choose "2 minutes fast". The countdown shown stays right, next to the one a naive app would show. Changing your computer's real clock works too.
7. **Two servers.** The room shows which server it is connected to. Run `docker compose stop backend-1` during an auction: the room reconnects and bidding carries on.
8. **Listing assistant.** As the seller, add a photo and press "Draft the listing from photos" (needs an AI key). Suggested prices come from the seeded sold items, which are listed.
9. **Auctioneer.** Announcements appear under the paddle. "Hear the auctioneer" reads them aloud.
10. **Fraud alerts.** As the admin, open Fraud alerts. The seed data includes planted shills. Open Evidence, then suspend the bidder.
11. **Cancel a bid.** As the admin, open Auctions and bids, then Review bids on a live auction. The price is worked out again without that bid.
12. **Payment fails.** Have Asha bid, then outbid her as `declined@demo.test` and let the auction end. Asha gets an offer on her account page. Accept it, then read the emails in Mailpit.
13. **Relisting.** Let a reserve auction end below its reserve. The seller sees suggested prices and a Relist button.

With Stripe test mode, `4242 4242 4242 4242` succeeds. `4000 0000 0000 0341` saves but fails when charged, which triggers the next-bidder offer.

## Every requirement in the brief

`featuretest` means `docker compose run --rm tools featuretest`, which checks each result automatically. "Step" numbers refer to [Try each feature](#try-each-feature).

### Seller, bidder and admin

| Brief | Where it is built | How to check it |
|---|---|---|
| Upload photos, AI drafts title, description, category and starting price | [`app/src/Sell.tsx`](app/src/Sell.tsx), [`backend/src/ai.ts`](backend/src/ai.ts) | Step 8 (needs a free AI key) |
| Review and edit before publishing | [`app/src/Sell.tsx`](app/src/Sell.tsx) | `featuretest`, step 8 |
| Schedule an auction | "Starts in" on the Sell page | `featuretest` |
| Seller sees live bids and the final result | [`app/src/AuctionRoom.tsx`](app/src/AuctionRoom.tsx), "Your listings" | Open any listing as the seller |
| Browse upcoming and live auctions | [`app/src/Pages.tsx`](app/src/Pages.tsx) | Home page |
| Join a room, place bids, set a maximum | [`app/src/AuctionRoom.tsx`](app/src/AuctionRoom.tsx) | Steps 1 and 2 |
| Countdown, price and bid history live | [`backend/src/realtime.ts`](backend/src/realtime.ts) | Step 1, in two windows |
| Admin reviews fraud alerts with explanations | [`app/src/Admin.tsx`](app/src/Admin.tsx) | Step 10 |
| Admin cancels bids or suspends accounts | [`backend/src/bidding.ts`](backend/src/bidding.ts) | `featuretest`, steps 10 and 11 |

### Phase 1: live bidding

| Brief | Where it is built | How to check it |
|---|---|---|
| Multiple auctions live at once | Each auction has its own row lock | `featuretest` |
| Bid increments by price range | `INCREMENTS` in [`backend/src/engine.ts`](backend/src/engine.ts) | `featuretest` |
| Automatic max bidding, two maximums resolve correctly | `resolve` in [`backend/src/engine.ts`](backend/src/engine.ts) | `featuretest`, `test`, step 2 |
| Bid in the last 30 seconds extends, with a cap | `extendedEnd` in [`backend/src/engine.ts`](backend/src/engine.ts) | `featuretest`, step 4 |
| Reserve not met means no sale | [`backend/src/scheduler.ts`](backend/src/scheduler.ts) | `featuretest`, step 5 |
| Countdown matches when device clocks are wrong | `ServerClock` in [`app/src/api.ts`](app/src/api.ts) | Step 6 |
| Server decides bid order and winner, on two instances | `placeBid` in [`backend/src/bidding.ts`](backend/src/bidding.ts) | `loadtest`, step 7 |
| 200 bidders, no lost bids, one winner, correct price | [`backend/tools/loadtest.ts`](backend/tools/loadtest.ts) | `loadtest` |

### Phase 2: AI

| Brief | Where it is built | How to check it |
|---|---|---|
| Listing assistant, with a seeded dataset of sold items | [`backend/src/ai.ts`](backend/src/ai.ts), [`backend/src/pricing.ts`](backend/src/pricing.ts), [`backend/src/seed.ts`](backend/src/seed.ts) | Step 8 |
| Auctioneer never says a wrong price or invents a bid | [`backend/src/auctioneer.ts`](backend/src/auctioneer.ts) | `verify-auctioneer`, `test`, step 9 |
| Flags shill bidding and suspicious patterns | [`backend/src/fraud.ts`](backend/src/fraud.ts) | Step 10 |
| Planted shills, caught and false alarms reported | [`backend/src/simulate.ts`](backend/src/simulate.ts), [`backend/tools/fraudtest.ts`](backend/tools/fraudtest.ts) | `fraudtest` |

### Phase 3: payments and automation (bonus)

| Brief | Where it is built | How to check it |
|---|---|---|
| Save a card before bidding, with Stripe test mode | [`backend/src/server.ts`](backend/src/server.ts), Account page | Account page (Stripe needs a test key, otherwise simulated) |
| Charge the winner when the auction ends | [`automation/src/worker.ts`](automation/src/worker.ts) | `featuretest` |
| Payment fails, next-highest bidder gets an offer | `offer_next` in [`automation/src/worker.ts`](automation/src/worker.ts) | `featuretest`, step 12 |
| Winner notice, invoice, payout summary | [`automation/src/templates.ts`](automation/src/templates.ts) | `featuretest`, then Mailpit |
| Relisting suggestion for unsold items | `suggest_relist` in [`automation/src/worker.ts`](automation/src/worker.ts) | `featuretest`, step 13 |

### Make it testable

| Brief | How |
|---|---|
| One command, seed data, two instances, load balancer | `docker compose up --build` |
| Configurable auction length | "Length" on the Sell page, or `AUCTION_DEFAULT_SECONDS` |
| Bot script with count, max bids, timing and last-second bids | `bots`, with `--count`, `--max-low`, `--max-high`, `--timing`, `--snipe-seconds` |
| Load test that checks its own results | `loadtest` |
| Setting that shifts a client's clock | "Developer: wrong device clock" in any auction room |
| Command that generates fraud tests and prints results | `fraudtest` |
| Steps to reproduce each feature | [Try each feature](#try-each-feature) |

### Submission

| Brief | Where |
|---|---|
| Repo with `/app`, `/backend`, `/automation` | This repository |
| Setup, test commands, measured results | This file |
| Decisions, options, trade-offs | [DECISIONS.md](DECISIONS.md) |
| Prompt sharing | [docs/PROMPTS.md](docs/PROMPTS.md) |
| n8n export | [`automation/n8n/auction-operations.json`](automation/n8n/auction-operations.json), an optional workflow for staff alerts. Charges, offers and customer emails use a job queue, for the reasons in [DECISIONS.md](DECISIONS.md) section 12 |
| Demo video | Sent with the submission |

### Free tools only

Postgres, nginx, Node, React and Mailpit are open source. AI uses the Gemini or Groq free tier, or local Ollama. Payments use Stripe test mode. Nothing needs a paid key.

## Settings

Set these in `.env`.

| Setting | Default | Meaning |
|---|---|---|
| `AUCTION_DEFAULT_SECONDS` | 120 | Length of new auctions |
| `SNIPE_WINDOW_SECONDS` | 30 | Late-bid window, and how long a late bid buys |
| `SNIPE_CAP_SECONDS` | 300 | Most extra time in total |
| `OFFER_SECONDS` | 600 | How long the next bidder has to accept |
| `GEMINI_MODEL`, `GEMINI_FALLBACK_MODEL` | gemini-3.5-flash-lite, gemini-3.8-flash | The second is used if the first is slow or fails |
| `AI_TIMEOUT_SECONDS` | 25 | How long to wait for each AI attempt |
| `REQUIRE_CARD` | true | Card needed before bidding |
| `DEV_TOOLS` | true | Demo accounts, bots, load test. **Turn off anywhere public** |
| `SESSION_SECRET` | dev value | Signs sign-in tokens. Change it anywhere public |

## Known limits

- The seeded sale prices are invented, so price suggestions show the method, not real values.
- Bids can be cancelled only while an auction is live. After it ends, suspending the winner moves an unpaid item to the next bidder.
- All bids on one auction are handled one at a time. That is what makes the order certain, and it limits a single auction to what one row lock can handle. Separate auctions do not wait for each other.
- Suspended and new accounts are not linked: a banned person can register again.
