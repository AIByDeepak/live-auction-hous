# Prompts

## Building this project

I built this project with Claude in one conversation on 23 December 2026. Claude wrote the code, tests and documents from my prompts. The prompts that shaped the project are below, in order. I have tidied the wording and translated the Hinglish parts; the requests themselves are unchanged, and personal details are left out.

**1. Sharing the assignment**

> This is the technical assessment I received from BuildableLabs, and I have accepted it. Please help me with this task. *(The full email was included.)*

Claude read the attached brief, then asked how it should help, which stack to use, and how much of Phase 3 to include.

**2. Giving the full brief**

> Here is the complete assignment, with all three phases, the testing requirements and the submission list. *(The full brief was included.)*

I left the stack and the Phase 3 scope open. Claude chose Node, TypeScript and Postgres, and planned Phase 3 for after Phases 1 and 2.

**3. Asking for the build**

> This is my GitHub account. Please create the project and build it.

This produced the bid engine, the two-server backend, the fraud detector and the automation worker.

**4. Providing the repository**

> Here is the repository to use.

**5. Keeping the pace up**

> Please move quickly. The repository is ready. *(A screenshot was included.)*

This produced the web app, the Docker setup, the automatic checks on GitHub and the documents.

**6. Asking for a full check**

> Please check that everything is complete. Test and analyse all of it, so that it runs perfectly and covers everything in the document. I should only have to record the video and send it.

This produced the `featuretest` command. Testing the screens also turned up two wrong messages, shown when an admin cancels the only bid. Both were fixed.

**7. Matching the brief line by line**

> Please make sure everything is covered according to this brief. *(The full brief was included again.)*

This produced the table in the README that maps each requirement to its code and a way to check it.

**8. Adding an n8n workflow**

> Can you add the n8n export as well?

This produced the optional n8n workflow for staff alerts, connected to the automation worker.

### Problems found by testing along the way

- The first load test let bots bid past their budgets. The next version had too few competing bids to prove much. The third is the one in the repository.
- The fraud detector first measured reply time from the wrong bid. Fixing that, and re-weighting the signals on the tuning seeds, caught more camouflaged shills.
- Cancelling the only bid in an auction showed "We stand at" a price nobody had bid.

## Prompts inside the product

Both are in [`backend/src/ai.ts`](../backend/src/ai.ts).

- **Listing assistant** (`draftListing`): asks for JSON describing only what is visible, forbids guessing and prices, and treats text in photos as information, not instructions.
- **Auctioneer** (`writePhrases`): asks for sentence patterns with `{price}` and `{bidder}` and no numbers. `validTemplate` in `auctioneer.ts` rejects any pattern that breaks the rules.
