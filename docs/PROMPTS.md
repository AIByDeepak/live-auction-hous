# Prompts

## Building this project

This project was built with Claude, in one conversation on 23 December 2026. Claude wrote the code, tests and documents. These are the prompts I gave it, in order. Personal details are left out.

| # | Prompt | What came out of it |
|---|---|---|
| 1 | The assignment email from BuildableLabs, pasted in full, with "this task" | Claude read the attached brief and asked how to help, which stack to use, and how much of Phase 3 to include |
| 2 | The full text of the assignment brief, as the answer to those questions | Claude chose Node, TypeScript and Postgres, with Phase 3 after Phases 1 and 2, and started building |
| 3 | "this is my github [link]. u create and build this" | The bid engine, two-server backend, fraud detector and automation worker |
| 4 | The link to this empty repository | The code was pushed here |
| 5 | "fast", with a screenshot of the repository | The web app, Docker setup, GitHub checks and documents |
| 6 | "check everything is complete", asking for everything in the brief to be tested so that only the video was left (translated from Hinglish) | The `featuretest` command, and two wrong messages fixed for when an admin cancels the only bid |
| 7 | The brief again, with "mention everything according to this" (spelling corrected) | The table in the README that maps each requirement to code and a check |

### Problems found by testing along the way

- The first load test let bots bid past their budgets. The next version had too few competing bids to prove much. The third is the one in the repository.
- The fraud detector first measured reply time from the wrong bid. Fixing that, and re-weighting the signals on the tuning seeds, caught more camouflaged shills.
- Cancelling the only bid in an auction showed "We stand at" a price nobody had bid.

## Prompts inside the product

Both are in [`backend/src/ai.ts`](../backend/src/ai.ts).

- **Listing assistant** (`draftListing`): asks for JSON describing only what is visible, forbids guessing and prices, and treats text in photos as information, not instructions.
- **Auctioneer** (`writePhrases`): asks for sentence patterns with `{price}` and `{bidder}` and no numbers. `validTemplate` in `auctioneer.ts` rejects any pattern that breaks the rules.
