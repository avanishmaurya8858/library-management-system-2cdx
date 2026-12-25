# Ten Codex implementation prompts

Work in order. Ask Codex to implement a single numbered phase from this file. Each block can also be pasted directly. Use [AGENTS.md](AGENTS.md) for coding rules, [docs/design.md](docs/design.md) for the contracts and [PROGRESS.md](PROGRESS.md) for verified results. Record failures honestly and leave the next phase for a separate task.

## Phase 01 · Catalog that runs locally

**Goal** — Read six real rows from PostgreSQL over HTTP.

```text
Implement phase 01 only. Read AGENTS.md and docs/design.md. Check the
tools and working tree. Set up a private npm workspace with a lockfile,
strict TypeScript, Express, Jest, linting and one app, apps/catalog.
Create a small BookRepository backed by pg, validation, error handling,
request IDs, health checks and graceful shutdown. Use the exact reads
and local port from docs/design.md. Keep writes out of the public API.

Add Docker Compose for PostgreSQL, a versioned migration, a non-destructive
seed from fixtures/books.json and .env.example with local setup instructions.
Provide working root scripts for dev:catalog, db:migrate, db:seed, lint,
typecheck, build, test and test:integration. Use a separate test database.
Keep service startup and migrations explicit. Write exact clean-start and
shutdown commands in README.md. Preserve this build guide.

Run migrations and seed twice. Verify one row per book, pagination,
malformed parameters, unknown IDs and readiness with the DB down. Run
node tools/catalog-check.mjs against the real service. Report results,
show a curl command and trace GET /v1/books/b01 from Express to SQL.
Do not scaffold the other eight services.
```

**Check** — Two seeds still give six rows in the isolated demo catalog. The first title is *The Last Copy*. Stopping PostgreSQL makes readiness fail while liveness still responds.

## Phase 02 · Gateway, Auth and User

**Goal** — Log in, access a private profile and prove revocation works.

```text
Implement phase 02 only. Add gateway, auth and user as independently
runnable apps. Keep catalog reads working through the gateway. Follow
the REST contracts and port map. Add Redis to Compose.

Use a maintained password-hashing library, verified short-lived JWTs,
rotating opaque refresh tokens, hashed refresh records and a session
family. Rotate atomically. Reuse revokes the family. On logout reject
the session and denylist the access token ID in Redis with its remaining
TTL. Validate issuer, audience, signature, expiration and allowed algorithm.
Use local secrets from ignored configuration. Keep credentials redacted.
Document the failure behavior if Redis is unavailable.

Protect profile operations by subject. Allow profile creation on first PUT.
Provide a local seed process for a librarian. Reject role escalation
on registration. Add librarian-only catalog create and update operations.
Use timeouts and correlation IDs. Document the new startup commands.

Test login, expired tokens, refresh replay, concurrent refresh, logout,
missing tokens, role enforcement and isolation between two members.
Show the HTTP flow without printing secrets. Record the results.
```

**Check** — Reusing a rotated refresh token invalidates the family. An ordinary member cannot modify the catalog or read another member's private data.

## Phase 03 · Borrow and return safely

**Goal** — Two members request one copy. Only one gets the book.

```text
Implement phase 03 only. Add apps/borrowing and the gateway routes in
docs/design.md. Seed fixtures/copies.json separately. Store copies, loans
and idempotency records in Borrowing's schema. Use a transaction and
the partial unique index in the design. Enforce one active loan per copy
even across processes. Copy the member ID from verified identity.
Provide a librarian-only way to add copies for existing book IDs.

Scope idempotency keys by member and operation. Compare the target and
payload using canonical request data. Handle simultaneous identical keys
atomically, replay the saved success, and reject a changed request with
409 IDEMPOTENCY_MISMATCH. Map only the open-copy conflict to 409
COPY_UNAVAILABLE. Keep remote calls outside transactions. Authorize
returns by owner, update the loan once and use a testable UTC clock.

Run node tools/loan-race.mjs with the real gateway and database. Add a
separate Jest integration test with 20 different members and independent
database connections starting together. Assert one success, 19 conflicts
and exactly one active row in PostgreSQL. Test two different copies of
the same title, simultaneous identical keys, wrong-owner return, duplicate
returns and reborrowing. Explain why a SELECT followed by INSERT alone
is unsafe. Record results and reproducible commands.
```

**Check** — The supplied two-member test exercises the public API. The separate database test must independently check persisted rows.

## Phase 04 · RabbitMQ and the notification inbox

**Goal** — A committed checkout survives a broker outage and a retry creates one notification.

```text
Implement phase 04 only. Add a local single-broker RabbitMQ setup to Compose,
versioned contracts and an outbox in Borrowing. Write each loan event
inside the same transaction as the loan. Publish committed rows through a
relay that preserves per-loan order, uses stable event IDs, retries with
bounded backoff and marks delivery only after broker acknowledgement.

Implement apps/notification with an authenticated in-app inbox. Store
one inbox item per event and recipient. Acknowledge deliveries after
the durable effect. Provide a retry limit, dead-letter handling and
a documented replay procedure. Keep the demo local with no email or SMS.

Test rollback without an event, checkout during broker downtime, delayed
delivery after restart, and duplicate delivery after a simulated crash
between publishing and marking the row sent. Test invalid messages.
Trace one event by correlation ID from request to inbox. Use real RabbitMQ
and PostgreSQL for integration. Update the evidence.
```

**Check** — A stopped broker leaves a pending outbox row. Recovery delivers it. Replaying the same event leaves the inbox count unchanged.

## Phase 05 · Fines and dependency failure

**Goal** — Charge a late return once and keep returns available during a Fine outage.

```text
Implement phase 05 only. Add apps/fine. Consume LoanReturned.v1 using the
event timestamps and the sample policy. Use integer paise, a unique
assessment per loan, event deduplication and an outbox for FineAssessed.v1.
Deliver fine notifications through the existing inbox. Expose the member
fine list and a private eligibility endpoint.

Call Fine from Borrowing on new checkouts with a deadline and a circuit
breaker. Enforce the recorded balance policy. On timeout or open circuit,
return 503 with a retry hint. A normal 403 business rejection must not
count as a breaker failure. Returns never call Fine synchronously.
Replay completed idempotent requests before checking eligibility.

Test fee boundaries, replay, threshold, timeout, open, half-open,
recovery, and a successful return while Fine is stopped. Make breaker
timing deterministic in unit tests. Demonstrate eventual assessment on
recovery and document the lag between return and fee visibility.
```

**Check** — A return one second late yields a single ₹5 assessment after replay. A lost successful checkout response can be retried during an outage.

## Phase 06 · Search and GraphQL

**Goal** — Find a title through the gateway and explain why search can lag.

```text
Implement phase 06 only. Add apps/search and an optional local
Elasticsearch Compose profile. Publish BookUpserted.v1 via a Catalog
outbox. Bootstrap existing titles through a paginated Catalog API.
Use stable book IDs, source revisions and idempotent indexing to handle
overlap between backfill and updates. Provide an index rebuild command.

Expose keyword search with title and author weighting, validated filters
and bounded pagination. Add read-only GraphQL queries on the existing
gateway for book, books and searchBooks. Use REST clients, bounded query
cost, timeouts and batched lookups where needed. Keep mutations on REST.
Provide a precise degraded response if search is unavailable.

Test initial indexing of six titles, a librarian update appearing in
search, a stale event, pagination, malformed GraphQL, query limits and
Elasticsearch downtime. Confirm a direct book read still works. Add
sample queries and demonstrate a rebuild without duplicate documents.
```

**Check** — Author search for Nira Shah returns b01 and b05. Search never decides whether a physical copy can be borrowed.

## Phase 07 · Report, Prometheus and Grafana

**Goal** — Rebuild a report and see a service failure on a dashboard.

```text
Implement phase 07 only. Add apps/report with its own consumer group
and data store. Project loan and fine events into daily UTC counts of
loans and returns, and assessed totals in paise. Deduplicate by event
ID, handle reordered deliveries and support an isolated rebuild from
retained events. Document the retention limit. Provide a librarian-only
report route. No joins across service databases.

Expose Prometheus metrics for HTTP latency and errors, pending outbox
age, broker consumer lag, breaker state and consumer failures. Avoid
user IDs, request IDs and raw paths as metric labels. Add a local
monitoring profile with Prometheus scrape config and a provisioned
Grafana dashboard. Use structured logs to trace a single correlation ID.

Test authorization, duplicate events and replay into an empty test
projection. Compare report totals before and after. Trigger a local
Fine outage, show the metric change, and document recovery.
```

**Check** — All nine application services now have a defined behavior to demonstrate. Replaying the same input yields the same totals.

## Phase 08 · Embeddings and recommendations

**Goal** — Retrieve by meaning and recommend a related book.

```text
Implement phase 08 only inside Search. Create an EmbeddingProvider
interface and a factory with a deterministic test adapter and a real
local or API-backed model adapter. Keep the provider configurable.
Default automated tests to the deterministic adapter. Do not send
data to a paid provider by default.

Embed only public title, author and summary. Cache by model version
and content hash. Map vector dimensions explicitly, use the same
model for queries and documents, and provide a safe reindex path
when model versions change. Add vector retrieval, recommendations
excluding the source book, and a keyword fallback. Expose the new
read operations through the existing GraphQL gateway.

Evaluate fixtures/questions.json, recording whether each expected
title appears among the top three, including both expected titles
for the multi-title case. Assess the unsupported questions separately.
Compare keyword with semantic results. Test stale embeddings, excluded
self, provider failure and unchanged documents. Label simulated results
clearly. If no real model is configured, leave real retrieval quality
unverified and give the smallest opt-in command to test it.
```

**Check** — Demonstrate the difference between matching a word and matching a concept using a measured example. A deterministic fake verifies plumbing only.

## Phase 09 · RAG answers streamed over SSE

**Goal** — Answer from the catalog, cite supporting books, abstain when evidence is missing and cap usage.

```text
Implement phase 09 only. Add a model adapter inside Search and a
POST /v1/ask route through Gateway. Retrieve a bounded set of relevant
public records. Treat excerpts as untrusted data. Answer only from
supported catalog facts, include validated book IDs and abstain when
the context does not support an answer. Never use private loan history.
Do not grant the model any tools or write access.

Use an SSE response with sources, delta and one terminal event, done
or error. Support a streaming fetch client, cancellation on disconnect,
backpressure, deadlines and proxy buffering control. Send a curl -N
example using a shell variable for the authorization header. Keep
provider keys server-side. Limit question size, retrieved context,
input tokens, generated tokens and per-member usage. Reserve the
budget before a call, account for concurrency and reconcile actual
usage. Record usage without logging prompts, tokens or secrets.

Implement an offline streaming test double and a real configurable
provider. Test a supported question, no evidence, malicious text inside
a catalog description, invalid citations, budget refusal, disconnect
and provider failure midstream. Use fixtures/questions.json. Report
live model tests separately and never count simulated text as real RAG.
```

**Check** — The browser-disconnect question should cite b03. The violin question should get an explicit lack-of-evidence answer. Show how usage stays bounded.

## Phase 10 · Containers, Kubernetes and final review

**Goal** — Reproduce the project from a clean checkout and demonstrate recovery.

```text
Implement phase 10 only. Build pinned, multi-stage, non-root images
for all nine applications. Provide Docker Compose startup profiles
for a minimal checkout demo and the full system. List the actual
dependencies for each. Include idempotent migrations, readiness waits,
clean shutdown and commands that preserve existing data.

Add Kubernetes Deployments and Services for the nine applications,
resource requests and limits, health probes, rolling updates, safe
configuration and secret references. Use a local disposable kind or
minikube cluster for verification if available. Document infrastructure
connectivity and run migrations once. Test rollout, a failed readiness
check and rollback. Never target an existing shared or cloud cluster.
If only manifests were validated, say which cluster tests remain.

Add CI for lint, typecheck, build, unit and integration tests and
the local API checks. Rehearse docs/demo.md from a clean checkout.
Update README.md with a service diagram, exact commands, troubleshooting
and limitations. Map each project claim to code, a test and its observed
result. Report outstanding gaps separately. Stop before publishing.
```

**Check** — A fresh checkout can reproduce the documented demo. A manifest validation alone leaves the live rollout unverified.
