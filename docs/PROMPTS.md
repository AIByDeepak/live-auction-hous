# Prompts

## Building this project

This project was built with AI assistance (Claude). The full conversation is shared separately with the submission.

## Prompts inside the product

Both are in [`backend/src/ai.ts`](../backend/src/ai.ts).

- **Listing assistant** (`draftListing`): asks for JSON describing only what is visible, forbids guessing and prices, and treats text in photos as information, not instructions.
- **Auctioneer** (`writePhrases`): asks for sentence patterns with `{price}` and `{bidder}` and no numbers. `validTemplate` in `auctioneer.ts` rejects any pattern that breaks the rules.
