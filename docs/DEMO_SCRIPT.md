# Demo video, under five minutes

Before recording: `docker compose down -v`, `docker compose up --build -d`, add an AI key to `.env`, and have a real photo ready. Open one normal window (Asha), one private window (Ben), Mailpit, and a terminal.

| Time | Show | Say |
|---|---|---|
| 0:00 | `docker compose ps`, then the home page | One command starts two servers, a load balancer, Postgres, the worker and a mailbox |
| 0:25 | Seller: add a photo, draft, publish for 2 minutes | AI describes the item. The price comes from sold items, not from the model |
| 1:05 | Asha and Ben bid; Asha sets a maximum | The room updates live. Asha's maximum answers Ben automatically |
| 1:35 | Developer panel: 2 minutes fast | The countdown ignores the device clock |
| 1:55 | Bots with `--timing snipe` on the auction | A late bid extends the auction, up to a cap |
| 2:20 | "Going once", "Sold" | The model writes the wording; the server fills in every price |
| 2:35 | `loadtest` output (start it beforehand) | 200 bidders, two servers, nothing lost, and the price is checked independently |
| 3:15 | `fraudtest` output, then admin alerts and evidence; suspend | Show the misses and false alarms too |
| 3:55 | Declined card auction, Asha's offer, Mailpit | Payment fails, the next bidder is offered it, invoice and payout follow |
| 4:35 | DECISIONS.md | One trade-off: a row lock gives certain order and limits one auction's speed |
