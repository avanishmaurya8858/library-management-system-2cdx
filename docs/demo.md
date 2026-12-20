# Interview rehearsal

Start the isolated development stack and run the seed before the interview. Use a clean local database for the six-title check. Verify each command beforehand. Keep a log of the result and the commit you demonstrated.

| Time | Demonstration | Question to answer |
| --- | --- | --- |
| 0:00–0:45 | Show b01 in Catalog and c01 in Borrowing. | Why separate a title from a physical copy? |
| 0:45–2:00 | Run `node tools/loan-race.mjs`. Show the one-open-loan index and the stronger 20-client database test. | What if two API replicas both read available? |
| 2:00–3:00 | Show the successful retry and the stored response. | What if the checkout commits and the client times out? |
| 3:00–4:00 | Stop the local broker, check out another copy, show the outbox, recover the broker and replay an event. | Where can a duplicate be created? Where is it suppressed? |
| 4:00–5:00 | Trigger the late-return fixture and a Fine outage. Point to the circuit breaker and dashboard. | Which operations can continue, and why? |
| 5:00–6:30 | Ask for a recommendation, a supported catalog answer and violin-tuning advice. Show a citation and a budget refusal. | What quality does the embedding test actually establish? |
| 6:30–7:00 | Show the last successful test run and any deployment evidence. | What would you simplify for a small real library? |

## Evidence to collect

1. Link each of the nine processes to a start command, owner and health endpoint.
2. Keep the refresh replay test, Redis expiry check and permissions tests easy to find.
3. Save one example of a checkout, duplicate event, single inbox entry and correct fine. Exclude credentials and personal data.
4. Capture actual query results for keyword and semantic retrieval. Record the model version and sample size. The eight synthetic questions are a smoke test.
5. Record which calls used a real model, which used a fake and whether the stream stopped on cancellation.
6. Keep Compose validation, Kubernetes manifest validation and live local rollout results separate.

## What to put on a résumé

Use only demonstrated features. If the project is underway, label it in progress. After phase 03, a possible description is “Implemented a Node.js and TypeScript library checkout API with PostgreSQL concurrency controls and idempotent retries.” Add counts only when the relevant tests have run. Keep employer traffic metrics out of this personal project.
