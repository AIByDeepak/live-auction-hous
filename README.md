# Paddle: AI-powered live auction house

Sellers list items with AI help, bidders compete in real time across many auctions, and an AI auctioneer and fraud detector run alongside. Built for the BuildableLabs Wildcard Generalist Engineer assessment. All three phases are included.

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

Measured on a 2-core Linux machine with two backend processes, nginx and Postgres 16 running directly on the host. The same commands run in Docker Compose on every push (see the Actions tab).

### Load test: 200 bidders, one auction, two servers

| Run | Bids sent | Recorded | Accepted | Winners | Final price | Independently computed | Median | 95th percentile |
|---|---|---|---|---|---|---|---|---|
| 1 | 2,778 | 2,778 | 186 | 1 | $19871.73 | $19871.73 | 6 ms | 339 ms |
| 2 | 2,622 | 2,622 | 190 | 1 | $19753.46 | $19753.46 | 6 ms | 245 ms |
| 3 | 3,066 | 3,066 | 200 | 1 | $19860.79 | $19860.79 | 7 ms | 265 ms |
| 4 (server killed) | 2,906 | 2,906 | 200 | 1 | $19929.60 | $19929.60 | 8 ms | 265 ms |

All 12 checks passed in every run. In the last run, one server was killed with `kill -9` mid-auction and restarted ten seconds later. Most bids are refused because 200 bots race for the same next price; a refusal is recorded with its reason, like any other bid.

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

## Settings

Set these in `.env`.

| Setting | Default | Meaning |
|---|---|---|
| `AUCTION_DEFAULT_SECONDS` | 120 | Length of new auctions |
| `SNIPE_WINDOW_SECONDS` | 30 | Late-bid window, and how long a late bid buys |
| `SNIPE_CAP_SECONDS` | 300 | Most extra time in total |
| `OFFER_SECONDS` | 600 | How long the next bidder has to accept |
| `REQUIRE_CARD` | true | Card needed before bidding |
| `DEV_TOOLS` | true | Demo accounts, bots, load test. **Turn off anywhere public** |
| `SESSION_SECRET` | dev value | Signs sign-in tokens. Change it anywhere public |

## Known limits

- The seeded sale prices are invented, so price suggestions show the method, not real values.
- Bids can be cancelled only while an auction is live. After it ends, suspending the winner moves an unpaid item to the next bidder.
- All bids on one auction are handled one at a time. That is what makes the order certain, and it limits a single auction to what one row lock can handle. Separate auctions do not wait for each other.
- Suspended and new accounts are not linked: a banned person can register again.
