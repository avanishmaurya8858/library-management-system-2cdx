# Library Management System

This Node.js 24 and TypeScript project has nine HTTP services. Try the five-service checkout first, then add the event consumers, discovery, [streaming catalog answers](docs/catalog-answers.md) and monitoring. See the [service contracts](docs/design.md), [interview rehearsal and local Kubernetes instructions](docs/demo.md) and [verification history](PROGRESS.md).

```mermaid
flowchart LR
    Reader --> Gateway
    Gateway --> Auth --> Redis
    Gateway --> User
    Gateway --> Catalog
    Gateway --> Borrowing -->|eligibility| Fine
    Gateway --> Notification
    Gateway --> Report
    Gateway --> Search --> Elasticsearch
    Catalog -->|book outbox| RabbitMQ
    Borrowing -->|loan outbox| RabbitMQ
    RabbitMQ --> Fine
    Fine -->|fine outbox| RabbitMQ
    RabbitMQ --> Notification
    RabbitMQ --> Report
    RabbitMQ --> Search
```

Each stateful application has its own PostgreSQL schema and role. Search uses PostgreSQL for answer usage. Its Elasticsearch projection can lag Catalog. Auth verifies protected requests at Gateway and again at each destination.

## Quick start with containers

Use Node 24, Git, Linux containers, Docker BuildKit and a recent Docker Compose plugin supporting `!override` and `!reset` (tested with Compose 5.8.1). Run these commands in PowerShell from the repository root. In Bash use `export COMPOSE_PROJECT_NAME=library-demo-local` and `npm` in place of `npm.cmd`. Choose a fresh project name starting with `library-demo-` for isolated data and keep it in the same terminal throughout. Free port 3000 first.

```powershell
$env:COMPOSE_PROJECT_NAME = 'library-demo-local'
node tools/check.mjs
npm.cmd run local:setup
node tools/stack.mjs minimal up
node tools/stack.mjs minimal ps
curl.exe -fsS http://127.0.0.1:3000/v1/books/b01
docker compose -f compose.yaml -f compose.stack.yaml --profile minimal exec -T catalog node /library/tools/catalog-check.mjs
node tools/loan-race.mjs
```

Expect *The Last Copy*, one successful checkout, one conflict and both loans returned. Keep this project running to expand the demo.

```powershell
node tools/stack.mjs full up
node tools/stack.mjs full ps
node tools/identity-check.mjs
node tools/loan-race.mjs
node tools/demo.mjs
node tools/stack.mjs full down
```

The last demo temporarily stops RabbitMQ and Fine, replays a new synthetic loan event and simulates a late return. Only run it on a disposable project. Normal `down` stops the containers and keeps all three named data volumes. Keep the original ignored `.env` with the volumes. Use `minimal down` if ending after checkout. Run `full down` first when switching back to the smaller profile.

| Profile | Application processes | Infrastructure |
| --- | --- | --- |
| `minimal` | Gateway, Auth, Catalog, Borrowing, Fine and the Borrowing relay | PostgreSQL 17, Redis 7.4 and RabbitMQ 4.2.4 |
| `full` | All nine APIs, both relays and the Notification worker | The same three plus Elasticsearch 8.13.0, Prometheus and Grafana |

Minimal supports account registration, login, catalog, loans, returns and eligibility. Its Gateway readiness checks these dependencies. Omitted routes can return 503. Broker queues retain events for absent subscribers. Fine also runs its own consumer and relay. Full includes Search and Report consumers. Search and Report failures have independent readiness checks.

[The launcher](tools/stack.mjs) layers [container profiles](compose.stack.yaml) over [development infrastructure](compose.yaml). It builds from the [multi-stage Dockerfile](Dockerfile), waits for healthy dependencies, provisions database owners, runs [one migration container](deploy/migrate.mjs) with repeatable fixture seeds and waits for the APIs. The release task migrates all eight owners even on minimal. To explicitly rerun the task while the database is up use `node tools/stack.mjs full migrate`. Long-running applications only receive their required credentials.

Only Gateway (3000) and the full profile's monitoring endpoints (9090 and 3009) are published on loopback. Use `docker compose -f compose.yaml -f compose.stack.yaml --profile full logs --tail 50 search` to inspect an individual service. Keep resolved Compose configuration out of logs because it expands credentials.

### Troubleshooting and limits

- If a health wait fails, check `node tools/stack.mjs full ps`, service logs and Docker memory. The full profile ran on an 8 GB Docker engine. Increase the available memory or start with minimal. Change `PROMETHEUS_PORT` and `GRAFANA_PORT` before startup for monitoring collisions.
- For a migration failure, restore the matching local credentials and rerun the launcher. Avoid resetting existing volumes. A version is recorded only when the owner's SQL transaction commits.
- The default providers simulate embeddings and answers. For local CPU inference prepare both model caches following [the guide](docs/catalog-answers.md) using the host Search profile for evaluation. Set `EMBEDDING_PROVIDER=local` and `ANSWER_PROVIDER=local` before `full up`. Only the two model directories are mounted read-only. The demo and CI require no paid service.
- The stack is for one trusted local machine. Single infrastructure instances, local credentials, ephemeral monitoring history, CPU limits and the absence of external TLS or backups constrain its use. See [kind verification and rollback](docs/demo.md#disposable-kubernetes-rehearsal) and [CI](.github/workflows/verify.yml). No image upload is required.

## 1. Start the local services

Use the following host-development alternative for Jest or for running individual services directly. Start it in a separate terminal after stopping the container demo. Use the default Compose project or another fresh name to keep the two configurations separate.

Use Node.js 24, npm, Git and Docker with Compose v2 or newer. Start Docker and run these commands in order from the repository root. They work for a new checkout and an existing Phase 01–08 volume. In PowerShell you can use `npm.cmd` if local script policy blocks `npm`.

```powershell
node tools/check.mjs
npm ci
npm run local:setup
docker compose up -d --wait --wait-timeout 125 postgres redis rabbitmq
npm run db:setup
npm run db:migrate
npm run db:seed
npm run db:seed:copies
npm run db:seed:librarian
```

- `local:setup` fills missing [.env.example](.env.example) settings in the ignored `.env`, generating local credentials without printing them. Keep the file private and reuse it with the volume. Changing a password in the file alone cannot rotate an existing database or librarian password.
- Compose binds PostgreSQL to loopback port 5433 and Redis to loopback port 6380. Change `CATALOG_DB_PORT` (shared by the eight database owners) or `REDIS_PORT` before startup if needed.
- [init.sql](apps/catalog/database/init.sql) creates the development and test databases and Catalog schema on a fresh volume. [db:setup](tools/setup-roles.mjs) uses the project container to add separate Auth, profile, Borrowing, Notification, Fine, Report and Search roles and schemas to both databases. Existing volumes need no reset.
- Each owner applies its numbered SQL migrations explicitly. Run migrations before seeding. The catalog seed preserves edits. The librarian seed skips an existing librarian and refuses to promote an existing member. A conflicting member email requires a different `LIBRARIAN_EMAIL`.
- The supplied Catalog check expects exactly six unmodified demo books. Exercise writes in the isolated integration tests to preserve this fixture set.

Run each command below in a separate terminal. Each server binds to `127.0.0.1`.

| Command | Port | Responsibilities |
| --- | --- | --- |
| `npm run dev:auth` | 3001 | Passwords, JWTs, sessions, refresh rotation and logout |
| `npm run dev:user` | 3002 | Profiles keyed by the verified Auth subject |
| `npm run dev:borrowing` | 3003 | Physical copies, checkout, returns and retry records |
| `npm run dev:catalog` | 3004 | Public book reads and librarian writes |
| `npm run dev:fine` | 3005 | Member fines, internal eligibility, return consumer and fine outbox relay |
| `npm run dev:notification` | 3006 | Authenticated inbox |
| `npm run dev:relay` | — | Borrowing outbox publisher |
| `npm run dev:consumer` | 3016 | Notification RabbitMQ consumer and worker metrics |
| `npm run dev:gateway` | 3000 | Public routes, authentication checks, read-only GraphQL and SSE forwarding |
| `npm run dev:report` | 3008 | Librarian reports and two independent RabbitMQ subscriptions |
| `npm run dev:catalog:relay` | — | Catalog outbox publisher for Search |
| `npm run dev:search` | 3007 | Keyword and vector retrieval, recommendations, catalog answers and RabbitMQ indexing |

For the base stack, start the first ten commands. For keyword search and catalog answers, enable the [Search profile](#phase-06-keyword-search-and-graphql) and run the last two commands as well. To use compiled JavaScript after `npm run build`, run `node apps/<service>/dist/server.js` for each service. Public Catalog reads also work independently with PostgreSQL and Catalog alone.

## 2. Try a request and run checks

Run these from another terminal. On macOS or Linux use `curl` in place of `curl.exe`.

```powershell
curl.exe -i http://127.0.0.1:3000/v1/books/b01
curl.exe "http://127.0.0.1:3000/v1/books?limit=2&offset=0"
curl.exe -i http://127.0.0.1:3000/health/ready
node tools/catalog-check.mjs
node tools/identity-check.mjs
npm run lint
npm run typecheck
npm test
docker compose --profile search up -d --wait --wait-timeout 165 elasticsearch
npm run test:integration
npm run build
```

The [identity check](tools/identity-check.mjs) logs in with the local librarian, creates a demo profile only if missing, reads it, rotates and replays a refresh token, and tests logout in a separate session. It prints HTTP statuses without credentials. Expect 401 for anonymous access, replay and access after revocation.

On a disposable development database with c01 available, run `node tools/loan-race.mjs`. It registers two accounts, races checkout through Gateway, checks retry and ownership, then leaves two returned loans.

### Gateway API

| Method and route | Input and result |
| --- | --- |
| POST `/v1/auth/register` | Only `email` and `password` (12–128 characters). Returns 201 and the assigned member ID and role. |
| POST `/v1/auth/login` | Same fields. Returns `accessToken` and `refreshToken`. |
| POST `/v1/auth/refresh` | Send `refreshToken` in the JSON body. Replace both tokens after success. |
| POST `/v1/auth/logout` | Send the access token as a bearer. Returns 204 on success. |
| GET and PUT `/v1/me` | Bearer required. PUT accepts only `displayName`, creates or replaces the caller's profile and returns 200. GET returns 404 before first PUT. |
| GET `/v1/books` and `/v1/books/:id` | Public. List defaults to 20 items at offset 0, ordered by ID. |
| GET `/v1/search` | Public keyword search, optional title and author filters and bounded pagination. |
| POST `/v1/ask` | Bearer and JSON `{question}`. Streams catalog sources, text and one terminal `done` or `error` event. |
| POST `/graphql` | Public read-only `book`, `books`, `searchBooks`, `semanticSearch` and `recommendations` queries. |
| POST `/v1/books` | Librarian bearer required. Send `id`, `title`, `author`, `summary`. Returns 201 or 409 for a duplicate ID. |
| PUT `/v1/books/:id` | Librarian bearer required. Send `title`, `author` and `summary`. The SQL update increments the internal revision. |
| POST `/v1/copies` | Librarian bearer. Send `{"id":"c08","bookId":"b01"}`. Catalog must recognize the book. Returns 201, 404 for unknown book or 409 for duplicate copy. |
| POST `/v1/loans` | Bearer and Idempotency-Key. Send `{"copyId":"c01"}`. Returns 201 with id, copyId and dueAt, or 409 COPY_UNAVAILABLE for an open loan. |
| POST `/v1/loans/:id/return` | Bearer and Idempotency-Key. Send `{}`. Owner receives 200 with id and returnedAt. Another member receives 403. |
| GET `/v1/reports/daily` | Librarian bearer. Optional `from` and `to` UTC dates. Returns daily loans, returns and assessed paise for up to 31 days. |
| GET `/v1/fines` | Bearer. Returns the caller’s `balancePaise` and `items` with `id`, `loanId`, `amountPaise` and `assessedAt`. |
| GET `/v1/notifications` | Bearer. Returns the caller's inbox in `items`, newest first. |
| GET `/v1/loans?active=true` | Bearer. Lists the caller's open loans in `items`. |

Generate a fresh UUID for each loan operation and send it as `Idempotency-Key`. If the response is lost, retry with the same key and request. Successful results replay even after the loan has been returned. Changing the copy or loan under a saved key for that operation returns 409 IDEMPOTENCY_MISMATCH. A second return with a fresh key returns 409 ALREADY_RETURNED.

Use UTF-8 JSON bodies and `Authorization: Bearer <accessToken>` for protected calls. Keep tokens out of URLs and logs. Match the response's `X-Request-Id` to JSON log entries across services.

Gateway forwards only selected headers to fixed routes. Gateway and the destination service independently check the bearer with Auth's private `/internal/session` route. This adds a second bounded Auth call, so direct calls to User, Borrowing, Fine, Notification or Catalog cannot bypass authorization. JWT verification pins HS256, issuer and audience, enforces expiration, and checks the subject, role and family against Auth's own database.

[Auth](apps/auth/src/repository.ts) stores Argon2id password hashes and SHA-256 digests of random 32-byte refresh tokens. A login creates a seven-day family. Access tokens last five minutes. A refresh locks the family row and conditionally consumes the old digest. Reuse commits revocation of that family, including previously issued access tokens. Serialize refresh attempts on the client. Retrying a consumed token after a lost response also requires a new login.

### Phase 04 delivery and recovery

**Switching from the older broker to RabbitMQ.** Pause loan writes, drain the previous relay and consumer, then stop those workers before switching. Messages marked sent are not transferred between brokers. Run the setup and migration commands above, keeping existing PostgreSQL data. The new migration preserves prior dead letters for replay. Start both new workers and resume writes.

RabbitMQ runs on loopback port 5672 (override `RABBITMQ_PORT` for Compose and workers together). The Borrowing and Notification workers are separate processes. Compiled entry points are `node apps/borrowing/dist/relay-worker.js` and `node apps/notification/dist/consumer-worker.js`. HTTP readiness covers serving requests, so check pending rows and worker logs separately.

Checkout and return write a [versioned event](packages/contracts/src/index.ts) in the loan transaction. The [relay](apps/borrowing/src/relay.ts) uses a PostgreSQL session lock to serialize publishers and skips events with an earlier unsent version for the same loan. It sends persistent messages to the durable topic exchange `library.loans.v1` using the loan ID as routing key. The publisher waits for a confirm and rejects mandatory returns. Both workers declare the durable queue `notification.library.loans.v1` and its `#` binding before use. Failure retains the original event and backs off from 250 ms to 30 s. The session holds a connection during publication, with no open SQL transaction. This trades throughput for simple ordering.

The [consumer](apps/notification/src/consumer.ts) uses a single active consumer with prefetch 1 and inserts once per recipient and event ID. It acknowledges each delivery after the insert or durable quarantine. A crash before marking a send or acknowledging delivery can redeliver the event safely. Invalid records go directly to PostgreSQL dead letters. Valid records get three storage attempts with 100 and 200 ms delays. If quarantine also fails the record remains unacknowledged. No external messages are sent.

**Outage demo.** Use a disposable stack with c02 available. Start all services and workers. In PowerShell supply a fresh member access token through the local environment variable `MEMBER_TOKEN`. Keep it private. Use a new request ID and idempotency key on each run.

```powershell
$trace = [guid]::NewGuid().ToString()
$headers = @{ Authorization = "Bearer $env:MEMBER_TOKEN"; "X-Request-Id" = $trace; "Idempotency-Key" = $trace }
$base = 'http://127.0.0.1:3000/v1'
docker compose stop -t 15 rabbitmq
$loan = Invoke-RestMethod "$base/loans" -Method Post -Headers $headers -ContentType application/json -Body '{"copyId":"c02"}'
docker compose exec -T postgres psql -U postgres -d library_dev -c "SELECT event_id,attempts,sent_at FROM borrowing.outbox WHERE event->>'correlationId'='$trace'"
docker compose up -d --wait --wait-timeout 125 rabbitmq
(Invoke-RestMethod "$base/notifications" -Headers $headers).items | Where-Object correlationId -eq $trace
```

Expect a loan with a pending row while RabbitMQ is stopped. Repeat the final read until the worker catches up. Match the request ID in gateway and Borrowing logs with correlationId in the relay, consumer and inbox. The event ID should match the pending row. Return the loan using `POST /v1/loans/{id}/return` with an empty JSON object and a fresh key.

**Dead-letter replay.** Inspect metadata locally with `docker compose exec -T postgres psql -U postgres -d library_dev -c "SELECT id,source,delivery_key,reason,replayed_at FROM notification.dead_letters ORDER BY id DESC LIMIT 20"`. Resolve storage issues first. Run `npm run notifications:replay -- 42` with the actual dead-letter ID. For malformed data, recover the verified original envelope from the source, preserve its event ID and recipient, and supply a private corrected file as the second argument, e.g. `npm run notifications:replay -- 42 corrected.json`. Never guess missing identifiers. The command validates the envelope, republishes with the loan or fine ID key and marks replay time after broker acknowledgement. Verify the inbox by event ID. Replaying a valid record again leaves its item count unchanged. Dead letters contain raw local messages and should stay private.

### Phase 05 fines and dependency failure

Run the setup commands above to add the Fine role, migrations and ignored local credentials. Start `npm run dev:fine` for both the API and its two background tasks. Restart the existing relay and consumer after upgrading. The Borrowing relay declares the durable `fine.library.loans.v1` queue even if Fine is offline. The queue receives new events from the time it is bound. Already delivered historical loans are not backfilled.

1. On return, Borrowing commits the loan change and `LoanReturned.v1` without calling Fine. The copy becomes available immediately.
2. [Fine](apps/fine/src/repository.ts) uses the event’s due and return timestamps. Each started 24-hour period late costs 500 paise. Exactly on time costs zero, one second late costs ₹5, exactly 24 hours late costs ₹5, and 24 hours plus one second costs ₹10. Processing delays do not increase the fee.
3. The transaction records the event and loan IDs. For a late return it also writes one ledger debit and one `FineAssessed.v1` outbox row. The relay publishes to `library.fines.v1` keyed by fine ID. Notification consumes from `notification.library.fines.v1`. Its inbox entry includes the loan ID, fine ID and amount in paise.
4. On a new checkout Borrowing calls private `POST /internal/eligibility` with the verified member ID and `FINE_SERVICE_TOKEN` before opening the loan transaction. Gateway has no route to this endpoint. A recorded unpaid balance of 5,000 paise (₹50) or more returns 403 `FINE_LIMIT_REACHED`. Only recorded debits count. A checkout can pass while an assessment is still queued. The inbox may lag the ledger in turn. Payment collection is outside this phase.

The [circuit breaker](apps/borrowing/src/eligibility.ts) is local to each Borrowing process. The one-second deadline includes reading the response body. Three consecutive failures open the circuit for five seconds. One request then probes Fine. A valid allowance or business refusal restores normal operation, while a failed probe reopens the circuit. During dependency failure, new requests receive 503 `FINE_UNAVAILABLE` and a numeric `Retry-After` header in seconds. Retry with the same key. Previously successful requests replay before the check.

**Threshold demo.** For a fresh disposable member, use the ID returned by registration. Run `npm run db:seed:fines -- <member-uuid> 5000` twice and check `GET /v1/fines` with that member’s bearer. The single seed debit has a null loan ID. Repeat on a different account with 4999 to demonstrate the allowed side of the threshold. The seed preserves any prior seed and adds to actual charges.

**Outage demo.** Use a separate eligible test member with a fresh token in `MEMBER_TOKEN` and available c02. Keep all the other processes running.

```powershell
$base = 'http://127.0.0.1:3000/v1'
$headers = @{ Authorization = "Bearer $env:MEMBER_TOKEN"; 'Idempotency-Key' = [guid]::NewGuid().ToString() }
$borrow = @{ Uri = "$base/loans"; Method = 'Post'; ContentType = 'application/json'; Body = '{"copyId":"c02"}'; Headers = $headers }
$loan = Invoke-RestMethod @borrow
```

Stop only the Fine terminal with Ctrl+C. Replay the checkout and then return the loan.

```powershell
(Invoke-RestMethod @borrow).id -eq $loan.id
$headers['Idempotency-Key'] = [guid]::NewGuid().ToString()
Invoke-RestMethod "$base/loans/$($loan.id)/return" -Method Post -Headers $headers -ContentType application/json -Body '{}'
$headers['Idempotency-Key'] = [guid]::NewGuid().ToString()
Invoke-RestMethod @borrow
```

Expect True, a successful return and a 503 on the fresh checkout. Restart Fine, wait for the retry interval, and repeat the last command. A prompt return incurs no fee. For an exactly one-second-late return, run `npm run test:integration -- --silent -t "assesses a delayed"` against the local stack. The [test](tests/integration/fine.test.ts) queues timestamped deliveries before starting the consumer and verifies one debit and one inbox item after replay. The [gateway tests](tests/integration/identity.test.ts) cover a stopped Fine listener, stalled response body, retry headers, ownership and recovery.

### Phase 06 keyword search and GraphQL

Start the optional Elasticsearch profile for search or the full integration suite. `ELASTICSEARCH_PORT` defaults to 9200. This single-node development instance has authentication disabled and binds to loopback. Keep it local.

```powershell
docker compose --profile search up -d --wait --wait-timeout 165 elasticsearch
```

With Catalog and Gateway running, start `npm run dev:catalog:relay` and `npm run dev:search` in separate terminals. Wait for Search readiness on port 3007. Try the following through Gateway.

```powershell
curl.exe "http://127.0.0.1:3000/v1/search?q=Nira%20Shah"
curl.exe "http://127.0.0.1:3000/v1/search?author=Nira%20Shah&limit=1&offset=1"
$body = @{
  query = 'query Browse($id: ID!) { book(id:$id) { title } books(limit:2) { total items { id title } } searchBooks(query:"Nira Shah") { total items { id author } } }'
  variables = @{ id = 'b01' }
} | ConvertTo-Json -Depth 4
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:3000/graphql -ContentType application/json -Body $body | ConvertTo-Json -Depth 8
```

The fixtures return b01 and b05 for Nira Shah. The second request returns b05 with total 2. Search gives title and author more weight than summary, breaking score ties by ID. Optional `author` and `title` filters match whole fields case-insensitively. REST uses `q`, GraphQL uses `query`. Search and GraphQL pages default to 20 rows, allow 1–100 rows and cap offset at 9,900.

The [gateway](apps/gateway/src/graphql.ts) accepts one read-only operation with up to 4,096 characters, 400 tokens, depth 3, 80 expanded selections, 10 root lookups and 200 requested records. It checks aliases, fragments and variables before making REST calls. Repeated book IDs share one batch per request. An unknown book returns null. Invalid queries return 400. All writes still use the existing REST endpoints.

**Rebuild and replay.** Each Catalog write stores the book and its revision snapshot in one PostgreSQL statement. The relay publishes `BookUpserted.v1` to RabbitMQ. At startup [Search](apps/search/src/server.ts) scans Catalog in ID order using the internal paginated API, then consumes updates. Elasticsearch accepts only a higher revision for the same book ID. A concurrent rebuild, duplicate delivery or late snapshot cannot undo an edit. Search can lag while RabbitMQ retries or Elasticsearch refreshes. Borrowing owns copy availability.

```powershell
npm run search:rebuild
npm run search:rebuild
curl.exe "http://127.0.0.1:3000/v1/search"
```

With an unchanged seeded index each run reports six scanned and zero applied. Total stays six. This in-place rebuild creates a missing index and repairs missing or older documents. It does not remove unrelated documents or change existing mappings. Catalog has no deletion route.

**Outage exercise.** Run `docker compose --profile search stop -t 15 elasticsearch` on a disposable stack. Repeat the mixed query above. GraphQL responds with HTTP 200, the Catalog results, a null `searchBooks` field and `errors[0].extensions.code` of `SEARCH_UNAVAILABLE`. REST search returns 503 with the same code. Direct book reads keep working. Restart Elasticsearch with the profile command above. The consumer reconnects and processes unacknowledged edits.

### Phase 07 reports and monitoring

Run `npm run local:setup`, `npm run db:setup` and `npm run db:migrate` on upgrades. Restart the updated relay and consumers. After starting Report, use `npm run report:rebuild` to compare an isolated reconstruction with the live daily totals.

```powershell
docker compose --profile monitoring up -d --wait --wait-timeout 150 prometheus grafana
```

Open [Library operations](http://127.0.0.1:3009/d/library-operations) in Grafana using `admin` and the generated `GRAFANA_ADMIN_PASSWORD` from the ignored local settings. See the [report and monitoring guide](docs/reporting.md) for a sample request, retention limits, correlation IDs, the Fine outage exercise and recovery.

### Phase 08 semantic search and recommendations

With Elasticsearch running, use `npm run search:evaluate` for a simulated check or `npm run search:evaluate -- --local` for real CPU inference. The local command fetches pinned MiniLM files on first use. Only the model files are downloaded. Questions and catalog text stay local.

The default `EMBEDDING_PROVIDER=deterministic` is a test double. See the [semantic search guide](docs/semantic-search.md) for the opt-in model, reindexing, GraphQL queries, keyword fallback and rollback. The [measured comparison](PROGRESS.md#phase-08-verification) covers all eight questions.

### Phase 09 streaming catalog answers

Follow the [catalog answers guide](docs/catalog-answers.md) for `curl -N`, the streaming fetch client, local FLAN-T5 setup and usage limits. With a fresh `MEMBER_TOKEN`, try `npm run ask -- "Which title deals with stopping work when a browser goes away?"`. The default answer provider is an offline test double. Use `npm run ask -- --check` with the real local provider to check the eight fixtures.

### Redis outage

Logout revokes the PostgreSQL session first, then stores the JWT ID in Redis until the JWT expires. While Redis is unavailable, login, refresh and authenticated reads and writes return 503 for otherwise valid requests. Registration and public Catalog reads remain available. A logout returning 503 may have already revoked the session. Retry with the same unexpired bearer to finish the Redis write. Redis recovery cannot reactivate a revoked session.

```powershell
docker compose stop -t 10 redis
curl.exe -i http://127.0.0.1:3000/health/ready
curl.exe -i http://127.0.0.1:3000/v1/books/b01
docker compose up -d --wait --wait-timeout 75 redis
```

Expect Gateway readiness 503 and the public book lookup 200 during the outage. Auth reconnects automatically. Wait for readiness 200 before running the identity check again.

### Test isolation

Jest uses `library_test`, a uniquely named Elasticsearch index, temporary RabbitMQ exchanges and queues, Redis DB 1, randomly generated identities and ephemeral HTTP ports. The Catalog suite rolls back its transaction. The identity suite uses committed transactions across independent connections to test concurrency and removes its own rows and Redis keys afterward. Test schemas and migration history remain. No development listeners are needed for Jest. The Borrowing race uses 20 independent PostgreSQL connections and removes its test records. The three HTTP checks above exercise the running development services.

### Reproduce a database outage

With Catalog running, stop only this project's PostgreSQL container. Expect 503 for readiness and the book lookup, and 200 for liveness. Restore PostgreSQL and check recovery without restarting Node.

```powershell
docker compose stop -t 10 postgres
curl.exe -i --max-time 6 http://127.0.0.1:3004/health/ready
curl.exe -i --max-time 6 http://127.0.0.1:3004/v1/books/b01
curl.exe -i --max-time 6 http://127.0.0.1:3004/health/live
docker compose up -d --wait --wait-timeout 75 postgres
node tools/catalog-check.mjs
```

If readiness stays at 503, check `docker compose ps`, confirm the port and credentials, and run `npm run db:migrate`. An empty migrated table can be ready. Run `npm run db:seed` to load missing demo rows.

### Shut down

Press **Ctrl+C** in each service terminal, starting with Gateway. The signal handlers close listeners, database pools and the Redis connection. Stop the project containers while preserving data.

```powershell
docker compose --profile search --profile monitoring stop -t 15
```

<details>
<summary>Original starter setup and first-phase prompts for reference</summary>

### Open the starter project

Extract the ZIP. Open the folder containing this file and [AGENTS.md](AGENTS.md) in your editor or Codex. Use a fresh folder for a new project. If you already have an implementation, ask Codex to map it to [BUILD.md](BUILD.md) before applying a phase. Preserve existing code and migrations.

For this plan use Git, Node.js 24 with npm, and Docker with the Compose plugin (v2 or later). Start Docker. RabbitMQ, PostgreSQL, Redis and Elasticsearch will run in containers as their phases arrive. You can start with the editor or use the terminal.

From the extracted project folder run these commands once for a new repository.

```bash
node tools/check.mjs
git init
git add .gitignore README.md AGENTS.md BUILD.md PROGRESS.md fixtures docs tools
git commit -m "Add library project plan and acceptance checks"
```

If Git asks for a name or email, set your own local Git identity. If the environment check reports a missing tool, the planning prompt still works. Resolve the missing prerequisite before relying on integration results.

**Terminal option.** If you already use Codex in your editor, skip this block. Otherwise install the CLI once with npm, run it from this directory and sign in when prompted.

```bash
npm install -g @openai/codex
codex
```

### Paste the first prompt

```text
Read AGENTS.md, BUILD.md, PROGRESS.md and docs/design.md.
Inspect this folder and run node tools/check.mjs. Plan phase 01 only.
Explain the request flow, schema, files, test cases and any setup gaps.
Give me a short plan I can review. Do not edit files yet.
```

Check that the plan includes a real database, a migration, repeatable seeds and a callable endpoint. Then send this message.

```text
Implement phase 01 only from BUILD.md. Write the files in this repository.
Start the local dependencies, migrate and seed twice, then run the automated
checks including node tools/catalog-check.mjs against the real service.
Fix failures within this phase. Update PROGRESS.md with the actual results.
Show the exact commands to reproduce the demo and explain one design trade-off.
Stop before phase 02.
```

The first visible result should be the title "The Last Copy" from the catalog. Run this in a second terminal while Catalog is running. On Windows PowerShell, use `curl.exe` for the same request.

```bash
curl http://127.0.0.1:3004/v1/books/b01
```

</details>

## 3. Review each change and keep learning

Use the review prompt below before committing each phase. In a new local Git repository, include new files in your own review as well as tracking changes to existing files.

```text
Review this phase against its acceptance checks in BUILD.md. Inspect new files
and the diff. Find actual correctness, security and maintainability problems.
Show the user-visible consequence, file, and a failing test for each important
issue. Separate verified findings from things you could not test. Do not edit.
```

Run the demonstration yourself. Ask Codex to reproduce and fix confirmed problems, rerun the checks and update the evidence. Review with git status and git diff, then stage the intended files, inspect git diff --cached and commit a small checkpoint. Keep private settings out of Git.

For the next phase send this prompt. You can also choose a specific phase number.

```text
Read AGENTS.md, PROGRESS.md, BUILD.md and docs/design.md. Inspect the code.
Find the first incomplete phase and implement only that phase. If a prior
check is blocked, finish that check first. Explain your plan briefly, then
write code, add tests and run the applicable checks. Fix failures.
Record the evidence and any unverified items. Walk me through the main
request or event, give me one failure to reproduce, and stop at this phase.
```

If a test fails, use this prompt.

```text
Reproduce the failure with the smallest test possible. Trace it to the first
incorrect assumption. Add a regression test, make the smallest fix, run the
original failing command and the related suite, then show the evidence.
Preserve the API contract. Tell me if a dependency or environment is missing.
```

For interview preparation after each commit, ask this.

```text
Use the code we just built. Ask me one SDE-2 interview question at a time.
Start with a failure scenario. Wait for my answer, challenge one assumption,
then use the relevant code and tests to show what I missed.
```

## 4. Know what you can demonstrate

| When | What to run or show |
| --- | --- |
| Before coding | `node tools/check.mjs` checks local prerequisites and sample data. |
| After 01 | `node tools/catalog-check.mjs` verifies real reads, pagination and a missing title on port 3004. |
| After 03 | `node tools/loan-race.mjs` calls the local gateway on port 3000. It creates two throwaway member accounts and two returned loans on success. Use a disposable development database with copy c01 available. |
| After 04–07 | Show a delayed event, a duplicate delivery, a blocked checkout during a Fine outage and the recovered report. |
| After 08–09 | Compare keyword and vector retrieval. Show a cited answer, an unsupported question and the token cap. Label provider simulations clearly. |
| After 10 | Walk through the live demo and the evidence in [docs/demo.md](docs/demo.md). |

**Keep it local.** Use synthetic records. No real member data, keys, external notifications or paid LLM calls are needed for the early phases. A real provider test is a separate, deliberate step later on. The project does not require a frontend.

### Reference links

- [Codex CLI and sign-in](https://developers.openai.com/codex/cli/) and [npm installation](https://github.com/openai/codex#installing-and-running-codex-cli)
- [Repository instructions](https://developers.openai.com/codex/guides/agents-md/) and [working with Codex](https://developers.openai.com/codex/learn/best-practices/)
