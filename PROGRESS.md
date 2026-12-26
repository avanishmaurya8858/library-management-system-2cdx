# Build evidence

Start with phase 01. Use Planned, In progress, Blocked or Verified. For partial checks, name exactly what ran. If a provider or cluster was simulated, state that explicitly.

| Phase | Outcome | Status | Commands and observed results |
| --- | --- | --- | --- |
| 01 | Working catalog | Verified | [42 passing Jest tests and live API checks](#phase-01-verification) |
| 02 | Member identity and gateway | Verified | [62 passing tests, live gateway and Redis outage](#phase-02-verification) |
| 03 | Safe checkout and return | Verified | [73 passing tests and live loan race](#phase-03-verification) |
| 04 | Reliable RabbitMQ events and notification inbox | Verified | [80 tests, outage and replay](#phase-04-verification) |
| 05 | Late fees and circuit breaker | Verified | [99 tests, live Fine outage, recovery and replay](#phase-05-verification) |
| 06 | GraphQL and keyword search | Verified | [125 tests, two rebuilds and live Elasticsearch recovery](#phase-06-verification) |
| 07 | Reports and monitoring | Verified | [140 tests, matched replays and measured Fine outage](#phase-07-verification) |
| 08 | Semantic search and recommendations | Verified | [160 tests, live model change and eight retrieval checks](#phase-08-verification) |
| 09 | Grounded catalog answers via SSE | Verified | [201 tests and eight live local-model checks](#phase-09-verification) |
| 10 | Deployment and final demonstration | Verified | [205 Jest tests, two Compose profiles and live kind rollback](#phase-10-verification) |

## Evidence format for each phase

- Commit or working tree and date
- What now works, with a link to the implementation and test
- Actual commands, observed results and one demonstrated failure case
- Remaining gaps, simulated components and the next action

A local integration test proves the specific case it covers. Only claim a live deployment, a real model integration or a performance result when the supporting run is recorded.

## Phase 01 verification

**2026-12-20 · Local working tree on master.** The [Catalog API](apps/catalog/src/app.ts), [SQL repository](apps/catalog/src/books/book.repository.ts), [migration](apps/catalog/migrations/001_create_books.sql) and [seed](apps/catalog/src/database/seed.ts) ran against a dedicated PostgreSQL 17 Compose volume. See the [runbook](README.md#1-start-the-local-services), [unit tests](apps/catalog/tests/unit/book.test.ts) and [integration tests](apps/catalog/tests/integration/catalog.test.ts).

| Command or check | Observed result |
| --- | --- |
| `node tools/check.mjs` | Passed with Node 24.12.0, npm 11.6.2, Git 2.52.0, Compose 5.8.1 and Docker 29.10.2. Fixture checks found 6 titles, 7 copies and 8 questions. |
| `npm ci` | Installed 495 packages from the final lockfile. |
| `docker compose up -d --wait --wait-timeout 75 postgres` | Healthy on loopback port 5433. Existing host PostgreSQL on 5432 was left alone. |
| `npm run db:migrate` and `npm run db:seed`, twice each | Both passes succeeded. A direct psql query on library_dev found one migration and one row per ID b01 through b06. |
| `npm run lint`, `npm run typecheck`, `npm run build` | All passed. |
| `npm test` | 23 unit tests passed. |
| `npm run test:integration` | First run passed 18 tests. After adding a logging regression test, `npm run test:integration -- --silent` passed 19. Direct inspection found zero tables left in the library_test catalog schema after rollback. |
| `npm run dev:catalog` and `curl.exe -i http://127.0.0.1:3004/v1/books/b01` | HTTP 200, The Last Copy by Nira Shah, JSON and an X-Request-Id header matching the request log. |
| `node tools/catalog-check.mjs` | Passed against the running service before and after a real database outage. Verified the fixture fields, six ordered titles, three pages, 404 for b99 and 400 for a negative limit. |
| `docker compose stop -t 10 postgres` during API operation | Readiness went from 200 to 503, liveness returned 200 and the b01 lookup returned 503. Restarting PostgreSQL with the Compose command above restored readiness to 200 in the same Node process. |
| Compiled server shutdown | After a real 200 lookup, an in-process SIGINT event triggered server.stopping and server.stopped, then Node exited with code 0. Stopped the project container with its seeded volume intact. |

**Limitations and resolved setup issues.** The restricted terminal initially blocked Docker and the Node user lookup in tsx. The commands passed with local access. The terminal did not forward Ctrl+C to the npm child, so that process was stopped separately. The shutdown handler was verified in-process only. No required Phase 01 checks remain blocked.

`npm audit --omit=dev` found zero production advisories. The full audit still reported 18 moderate findings in the Jest development dependency tree involving glob and minimatch after `npm audit fix --package-lock-only --ignore-scripts --no-fund`. No forced major-version overrides were applied.

At the end of Phase 01, only Catalog was implemented.

## Phase 02 verification

**2026-12-22 · Local working tree on master.** Added [Gateway](apps/gateway/src/app.ts), [Auth](apps/auth/src/app.ts), [User](apps/user/src/app.ts), [librarian routes](apps/catalog/src/books/book.controller.ts), [shared contracts](packages/contracts/src/index.ts) and [Redis](compose.yaml). See the [startup and outage instructions](README.md#1-start-the-local-services), [token tests](apps/auth/tests/unit/tokens.test.ts), [setup test](tests/unit/setup.test.ts), [identity integration suite](tests/integration/identity.test.ts) and [Catalog suite](apps/catalog/tests/integration/catalog.test.ts).

| Command or check | Actual result |
| --- | --- |
| `node tools/check.mjs`, `npm ci --no-fund --no-audit`, `npm audit --omit=dev` | Prerequisites passed after starting Docker Desktop. Installed 529 packages from the lockfile. Zero production advisories reported. |
| `npm run local:setup`, `docker compose up -d --wait --wait-timeout 75 postgres redis` | Generated missing ignored settings. Existing Phase 01 volume reused. Both PostgreSQL 17 and Redis 7.4 healthy. |
| `npm run db:setup`, `npm run db:migrate`, `npm run db:seed`, `npm run db:seed:librarian` | Ran twice successfully. Direct development database checks returned one librarian and six books. |
| `npm run lint`, `npm run typecheck`, `npm run build` | Passed. All four apps and two workspace packages compiled. |
| `npm test` | 32 tests passed, including JWT algorithm, signature, issuer, audience and expiration checks and repeatable configuration setup. |
| `npm run test:integration -- --silent` | 30 tests passed across two suites. Used real loopback servers, PostgreSQL library_test and Redis DB 1. Direct counts after cleanup found zero accounts, sessions, profiles and books. |
| `node tools/catalog-check.mjs` and `node tools/identity-check.mjs` | Both passed with separate TypeScript processes on ports 3000, 3001, 3002 and 3004, then passed again with compiled JavaScript. Direct Catalog checks verified six ordered titles and 400/404 responses. The Gateway demo verified a public read, 401 without credentials, login, first profile PUT, GET, refresh, replay rejection and logout. The seeded librarian's demo profile remains in development. |
| `docker compose stop -t 10 redis`, followed by `docker compose up -d --wait --wait-timeout 75 redis` | With the live services running, Gateway readiness and a previously authorized profile read returned 503, public book read returned 200, and logout returned 503. After automatic reconnection, the same bearer was rejected with 401. Retrying logout returned 204. |

**Why the race matters.** Two simultaneous refreshes with one opaque token produced one 200 and one 401. [Auth's repository](apps/auth/src/repository.ts) locks the family, consumes a digest exactly once and commits family revocation before returning a replay error. Both the winning access token and its new refresh token were then rejected. An independent login survived replay of another family. Redis expiration matched the JWT expiration. Two member profiles remained isolated, forged identity headers had no effect, and member writes failed with 403 at both Gateway and Catalog.

**Trade-off.** Both Gateway and the destination verify protected requests through Auth. The extra bounded HTTP call protects direct service routes and increases latency and dependence on Auth. There are no remote calls inside SQL transactions. Redis failure closes protected access while public Catalog reads continue.

**Setup limitation.** Automatic approval review rejected repeating the original setup command against the existing private configuration over a possible credential overwrite. Setup now only appends missing settings. A disposable configuration test verified that existing settings survived and a second invocation left the file unchanged. The final helper was not rerun on the existing development configuration. No required phase checks remain blocked. The full development dependency audit was not repeated.

The local service processes and the two project containers were stopped after verification. The seeded volume is preserved.

## Phase 03 verification

Verified 2026-12-25 with Node 24.12.0, PostgreSQL 17 and Redis 7.4. Docker was initially offline. After Docker Desktop started, `node tools/check.mjs` passed. No Phase 03 checks remain blocked.

For an isolated repeat, set the same fresh Compose project name and free ports in every terminal before following the [startup and test commands](README.md#1-start-the-local-services). This run used `COMPOSE_PROJECT_NAME=library-p03-5cp3fwld`, `CATALOG_DB_PORT=25433` and `REDIS_PORT=26380`. The existing development volume was untouched.

| Commands | Observed result |
| --- | --- |
| `npm run local:setup`, `npm install --package-lock-only --ignore-scripts --no-audit --no-fund`, `npm ci --no-fund --no-audit` | Added missing local settings and installed the workspace. npm reported glob deprecation warnings. |
| `docker compose up -d --wait --wait-timeout 75 postgres redis`, `npm run db:setup`, `npm run db:migrate` | Both containers healthy. All four owners migrated. |
| `npm run db:seed`, `npm run db:seed:copies` twice, `npm run db:seed:librarian` | Six titles and seven copies. Repeating the copy seed succeeded. |
| `npm run lint`, `npm run typecheck`, `npm run build` | All passed. |
| `npm test -- --silent`, `npm run test:integration -- --silent` | 39 unit tests and 34 integration tests passed. After cleanup the test database had zero copies, loans and idempotency records. |
| `node apps/<service>/dist/server.js` for catalog, auth, user, borrowing and gateway | All five readiness endpoints returned 200. |
| `node tools/catalog-check.mjs`, `node tools/identity-check.mjs`, `node tools/loan-race.mjs` | All passed. Gateway returned one 201 and one 409 for c01. The retry preserved the loan ID, the wrong owner received 403, and the second member borrowed after return. SQL confirmed two returned loans and zero open loans. |

**Concurrency.** The [Jest race](tests/integration/borrowing.test.ts) verified 20 distinct PostgreSQL backend IDs. Twenty members started together and produced one 201, nineteen 409 COPY_UNAVAILABLE results and exactly one persisted open loan. Other cases covered simultaneous retries, changed targets, two copies of one title, concurrent returns, unchanged return time and reborrowing.

**Why the database decides.** Two transactions can both read an available copy before either inserts. The [partial unique index](apps/borrowing/migrations/001_loans.sql) arbitrates inserts across processes. The [repository](apps/borrowing/src/repository.ts) serializes identical member, operation and key combinations with a transaction advisory lock, then checks the full scope and validated request. It commits the success response with the loan change. This costs a database round trip and retained response storage. A lost response is recoverable by repeating the same request and key. A row lock prevents competing returns from overwriting the first timestamp.

Stopped the five processes and removed only the disposable verification project and its volume. Phase 04 was still planned at this point.

## Phase 04 verification

Reimplemented the Phase 04 transport with RabbitMQ 4.2.4 and amqplib 0.10.9 on 2026-12-25. The HTTP API, loan event payloads, transactional outbox and inbox uniqueness rule are unchanged. The [migration](apps/notification/migrations/002_rabbitmq.sql) retains earlier dead letters. Drain previously published messages before switching brokers. See [startup](README.md#1-start-the-local-services) and [outage and replay](README.md#phase-04-delivery-and-recovery).

Verified in isolated Compose project `library-rmq-e925clbk` with PostgreSQL on 25433, Redis on 26380 and RabbitMQ on 25673.

| Checks | Results |
| --- | --- |
| `node tools/check.mjs`, `npm run local:setup`, lockfile update and `npm ci --no-audit --no-fund` | Passed. npm warned about deprecated glob versions. |
| `docker compose up -d --wait --wait-timeout 120 postgres redis rabbitmq`, `npm run db:setup`, `npm run db:migrate`, `npm run db:seed`, `npm run db:seed:copies`, `npm run db:seed:librarian` | All three dependencies healthy. Setup, migrations and seeds passed. |
| `npm run lint`, `npm run typecheck`, `npm run build`, `git diff --check` | Passed. |
| `npm test -- --silent`, `npm run test:integration -- --silent` | 43 unit and 37 integration tests passed. Real RabbitMQ tests verified durable queueing before consumer startup, publisher confirms, mandatory return for a missing binding, duplicate delivery after a simulated post-confirm failure, ordered opening and return, invalid message quarantine and manual acknowledgement. |
| `node tools/catalog-check.mjs`, `node tools/identity-check.mjs`, `node tools/loan-race.mjs` | Passed with all six compiled services and both workers. |
| `docker compose stop -t 15 rabbitmq` and `docker compose up -d --wait --wait-timeout 120 rabbitmq` | Checkout of c02 returned 201 offline with a pending outbox row and empty inbox. After restart both workers recovered, the relay confirmed publication and the member received the item. |
| `node apps/notification/dist/replay.js 1` | Replayed a staged dead letter with the original payload. The consumer logged a duplicate. After return the inbox held one opening and one return. |

Request `9a6ee93d-cb14-4d73-8310-6eb6b69866ed` mapped to event `2fc7f05e-db5e-4d60-8416-54ef0b54d3ac` through outbox, confirmed publish, inbox and replay. One active consumer with prefetch one favors ordering over throughput. The local broker has no replica redundancy. No required checks remain blocked.

### Superseded Phase 04 verification history

Verified 2026-12-25 on Node 24.12.0 with PostgreSQL 17, Redis 7.4 and real single-broker Kafka 3.9.1. Used disposable Compose project `library-p04-ybt9xeps` with `CATALOG_DB_PORT=25433`, `REDIS_PORT=26380`, `KAFKA_PORT=29092`. To repeat, use a fresh project name in `COMPOSE_PROJECT_NAME` and the same port settings in every terminal. Follow [startup](README.md#1-start-the-local-services) and the [outage and replay steps](README.md#phase-04-delivery-and-recovery).

| Command or check | Result |
| --- | --- |
| `node tools/check.mjs`, `npm run local:setup`, `npm install --package-lock-only --ignore-scripts --no-audit --no-fund`, `npm ci --no-fund --no-audit` | Passed. Appended missing local settings and installed KafkaJS 2.2.4. npm reported glob deprecation warnings. |
| `docker compose up -d --wait --wait-timeout 125 postgres redis kafka`, `npm run db:setup`, `npm run db:migrate`, `npm run db:seed`, `npm run db:seed:copies`, `npm run db:seed:librarian` | Healthy dependencies, five service schemas migrated, demo data ready. |
| `npm run lint`, `npm run typecheck`, `npm run build`, `git diff --check` | Passed. |
| `npm test -- --silent`, `npm run test:integration -- --silent` | 43 unit and 36 integration tests passed across nine suites. Includes member isolation, retry exhaustion, quarantine failure and the existing 20-member race. |
| `node tools/catalog-check.mjs`, `node tools/identity-check.mjs`, `node tools/loan-race.mjs` | Passed against six compiled services and both workers. Two loans and two returns produced four notifications. |
| `docker compose stop -t 15 kafka` then `docker compose up -d --wait --wait-timeout 120 kafka` | Gateway checkout of c02 returned 201 while offline. SQL showed a pending row, the inbox was empty and the relay retried. After restart the row was marked sent and the authenticated member received the item without restarting either worker. |
| `node apps/notification/dist/replay.js 1` | Replayed a deliberately staged dead letter containing the delivered event. Consumer logged a duplicate. After return, the member had one opened and one returned item. |

**Trace.** Gateway and Borrowing logged request `35eb63cb-9436-44f5-8ac8-223141633607`. The outbox, relay and inbox used this correlation ID and event ID `468562b6-e72d-4484-ae7a-731cd1a53b7a`. The relay logged retries then delivery. Notification logged creation then deduplication on replay.

**Failure tests.** [Jest](tests/integration/events.test.ts) forced a PostgreSQL error on the final idempotency insert. Neither loan nor event persisted. A simulated failure immediately after a real Kafka acknowledgement left the event pending. Resending it, publishing the return and sending malformed JSON produced two ordered inbox items, one dead letter and committed next offset 4 on a temporary topic. The consumer retry-limit unit test used simulated database errors.

**Trade-offs and limitations.** The relay serializes publication using a session lock, holding a connection while waiting for Kafka. Delivery is at least once. The recipient and event ID constraint makes reprocessing safe. The single broker has no replica redundancy. Node 24 reported a nonfatal `TimeoutNegativeWarning` traced with `NODE_OPTIONS=--trace-warnings` to KafkaJS's request queue. The integration rerun passed. No required checks remain blocked.

After testing, the test outbox, inbox and dead-letter tables each had zero rows. Stopped the local processes and removed only the disposable project and its volumes. Phase 05 was still planned at the end of Phase 04.

## Phase 05 verification

**2026-12-25 · Local working tree on master.** Added the [Fine ledger and outbox](apps/fine/migrations/001_fines.sql), [return assessment](apps/fine/src/repository.ts), [consumer and relay](apps/fine/src/workers.ts), [private eligibility and member API](apps/fine/src/app.ts), [Borrowing circuit breaker](apps/borrowing/src/eligibility.ts) and [fine inbox delivery](apps/notification/src/consumer.ts). See the [startup commands](README.md#1-start-the-local-services) and [outage demo](README.md#phase-05-fines-and-dependency-failure).

Verification used Docker Compose project `library-p05-noudrpkt` with `CATALOG_DB_PORT=25433`, `REDIS_PORT=26380` and `RABBITMQ_PORT=25673`. This isolated the run from existing development data. PostgreSQL 17, RabbitMQ 4.2.4, Redis 7.4 and Node 24.12.0 were real local processes.

| Checks | Observed results |
| --- | --- |
| `node tools/check.mjs`, `npm run local:setup`, `npm install --package-lock-only --ignore-scripts --no-audit --no-fund`, `npm ci --no-audit --no-fund` | Passed. Added the Fine workspace and missing local settings. npm warned about deprecated glob versions. |
| `docker compose up -d --wait --wait-timeout 125 postgres redis rabbitmq`, `npm run db:setup`, `npm run db:migrate` twice, `npm run db:seed`, `npm run db:seed:copies`, `npm run db:seed:librarian` | All dependencies healthy. All six database owners migrated twice successfully. |
| `npm run db:seed:fines -- <test-member-uuid> 4999` twice | One seed row totaling 4,999 paise. A separate member seeded twice with 5,000 paise received four 403 responses. An eligible member could still check out immediately afterward. |
| `npm run lint`, `npm run typecheck`, `npm run build`, `git diff --check` | Passed. |
| `npm test -- --silent`, `npm run test:integration -- --silent` | 57 unit tests and 42 integration tests passed in 11 suites. The [policy and breaker tests](tests/unit/fine.test.ts) use a controlled clock and simulated lookup failures. The [gateway tests](tests/integration/identity.test.ts) cover member isolation, the private route, 4,999 vs 5,000 paise, a stopped Fine listener and a deliberately stalled HTTP response body. |
| [Real database and broker tests](tests/integration/fine.test.ts) | A return exactly one second late produced one 500-paise ledger entry and inbox item after duplicate delivery. On-time returns were free. Concurrent duplicates, a different event ID for the same loan, transaction rollback, fine publication and replay all passed. |
| `node tools/catalog-check.mjs`, `node tools/identity-check.mjs`, `node tools/loan-race.mjs` | All passed against the seven compiled services, Borrowing relay and Notification worker. Fine runs both its workers in the API process. |

**Live failure and recovery.** Stopped only the Fine process. The original checkout replayed with 201, a changed request returned 409, and four fresh attempts returned 503 with Retry-After. The circuit opened after the third failure. Backdated only the newly created disposable test loan to model an overdue return. The gateway accepted it with 200 while Fine was stopped, 1,068 ms after the adjusted due time. The loan event was published with no fee yet recorded. Replayed that event, restarted Fine and replayed its assessment. The half-open probe succeeded and a new checkout and return completed.

Request `756ff13b-e8a3-477a-ac6a-0f327a2fbbe0` produced return event `6f52f5e5-3328-43a6-ad99-c651f08e8220` and fine event `164ef942-bb66-4fec-8825-cf10489ce5e2`. PostgreSQL confirmed one loan debit of ₹5, one fine notification and zero pending fine events. The isolated test ledger, processed returns, fine outbox and inbox were empty after cleanup. Stopped the local processes and removed only the disposable Compose project and its volumes.

**Trade-off.** Returns remain available during a Fine outage. Until a queued assessment commits, an eligibility check can allow checkout against the older recorded balance. Inbox visibility can lag the ledger. Each Borrowing process has its own breaker. No payment collection or historical backfill is included. No required Phase 05 checks remain blocked. Phase 06 is planned.

## Phase 06 verification

**2026-12-25 · Local working tree on master.** Added the [Catalog outbox](apps/catalog/migrations/002_book_outbox.sql), [atomic writes](apps/catalog/src/books/book.repository.ts), [Catalog relay](apps/catalog/src/relay-worker.ts), [Search service](apps/search/src/server.ts), [revision-aware index](apps/search/src/index-store.ts), [rebuild command](apps/search/src/rebuild.ts) and [read-only GraphQL gateway](apps/gateway/src/graphql.ts). See [startup and sample queries](README.md#phase-06-keyword-search-and-graphql), [unit tests](tests/unit/search.test.ts), [integration tests](tests/integration/search.test.ts) and [Catalog rollback test](apps/catalog/tests/integration/catalog.test.ts).

Used a disposable Compose project with PostgreSQL, Redis, RabbitMQ and Elasticsearch on loopback ports 25433, 26380, 25673 and 29200 respectively. The live checks used all eight compiled HTTP services on ports 3000–3007 and the three standalone workers.

| Commands or exercise | Observed results |
| --- | --- |
| `node tools/check.mjs`, `npm ci --no-audit --no-fund`, `npm run local:setup` | Passed on Node 24.12.0. Local settings prepared without printing credentials. |
| `docker compose --profile search up -d --wait --wait-timeout 165 postgres redis rabbitmq elasticsearch`, `npm run db:setup`, `npm run db:migrate` twice, `npm run db:seed` twice, `npm run db:seed:copies`, `npm run db:seed:librarian` | Four healthy dependencies. Six Catalog books and six initial outbox entries. Without the profile, `docker compose config --services` listed PostgreSQL, Redis and RabbitMQ only. |
| `npm run lint`, `npm run typecheck`, `npm run build` | Passed after correcting search validation types and a fixture assertion. |
| `npm test -- --silent`, `npm run test:integration -- --silent` | 70 unit tests in seven suites and 55 integration tests in six suites passed. Covered malformed GraphQL, aliases, variables, fragments, cost limits, batched reads, paging, initial indexing, duplicate and stale RabbitMQ deliveries, stale backfill, incomplete startup and rollback when an outbox insert fails. |
| `node tools/catalog-check.mjs`, `node tools/identity-check.mjs`, `node tools/loan-race.mjs` | Passed against live services. One checkout returned 201 and one returned 409. Replay, ownership and both returns passed with zero active loans. |
| `GET /v1/search?q=Nira%20Shah` and `npm run search:rebuild` twice | First startup scanned and indexed six books. Author search returned b01 and b05. Both CLI reruns scanned six and applied zero changes. Total remained six. |
| Librarian login and `PUT /v1/books/b06` through Gateway | Revision 2 changed the title to Sunflowers. GraphQL keyword search found b06 after RabbitMQ delivery. |
| `docker compose --profile search stop -t 15 elasticsearch` and `docker compose --profile search up -d --wait --wait-timeout 165 elasticsearch` | During the outage Gateway readiness and direct b01 reads returned 200. REST search returned 503 SEARCH_UNAVAILABLE. GraphQL returned 200 with b01, null search and the error code on that field. Restored the original b06 title during the outage. Revision 3 reached the index after recovery without a Node restart. The Catalog check passed again. |
| Post-run SQL, Elasticsearch and queue inspection | Zero test books or Catalog test events remained. The development database had six books, eight events and zero pending. The sole library index held six documents. All four service queues were empty. Removed only the disposable project and its volumes afterward. |

The integration suite stubs session verification for the search edit and uses a closed endpoint for its network failure case. Live checks used the real Auth service and stopped the actual Elasticsearch container. The first live verification script lost its HTTP connection after the rebuild commands. Repeating with fresh client connections passed the full sequence.

**Trade-off.** Search is eventually consistent. The rebuild replays current Catalog snapshots in place. It preserves concurrent edits and does not purge unrelated documents or replace mappings. Only local, single-node behavior was exercised. No Phase 06 checks remain blocked.

## Phase 07 verification

**2026-12-26 IST · Local working tree on master.** Added [Report](apps/report/src/app.ts) on 3008, [durable subscriptions](apps/report/src/consumer.ts), [event storage and daily totals](apps/report/src/repository.ts), [isolated replay](apps/report/src/rebuild.ts), [metrics](packages/runtime/src/metrics.ts), [Prometheus configuration](monitoring/prometheus.yml) and a [provisioned Grafana dashboard](monitoring/dashboards/library.json). See the [runbook](docs/reporting.md) for commands, retention, tracing and recovery.

| Command or exercise | Observed results |
| --- | --- |
| `node tools/check.mjs`, `npm run local:setup`, `npm ci --no-audit --no-fund` | Node 24.12.0, Docker 29.10.2, Compose 5.8.1. The sandbox could not reach Docker. The host check passed. Installed 546 packages with the maintained Prometheus client. |
| `docker compose --profile search up -d --wait --wait-timeout 175 postgres redis rabbitmq elasticsearch`, `node tools/setup-roles.mjs`, `npm run db:migrate`, `npm run db:seed`, `npm run db:seed:copies`, `npm run db:seed:librarian` | All seven database owners prepared and migrated in the disposable project. Seeds passed. |
| `docker compose --profile monitoring up -d --wait --wait-timeout 150 prometheus grafana`, `docker compose --profile monitoring exec -T prometheus promtool check config /etc/prometheus/prometheus.yml` | Both monitoring containers healthy. Valid configuration. Eleven targets up across nine HTTP services, Notification worker and broker. All eight provisioned panels returned data through Grafana's Prometheus proxy. |
| `npm run lint`, `npm run typecheck`, `npm run build` | Passed. |
| `npm test -- --silent`, `npm run test:integration -- --silent` | 80 unit and 60 integration tests passed in 15 suites. An initial teardown failed when deleting an actively consumed queue closed its connection. Separate publishers and readers fixed cleanup. Zero test event or daily rows remained. |
| [Report tests](tests/integration/report.test.ts), [authorization](tests/integration/identity.test.ts), [metric and range tests](tests/unit/report.test.ts) | Verified 401, 403 and librarian success at Gateway and Report. Real RabbitMQ and PostgreSQL covered a UTC year boundary, return before opening, duplicate events, 500 paise assessed once, concurrent deliveries, invalid event handling, two empty-table replays and detection of intentional drift. |
| `node tools/catalog-check.mjs`, `node tools/identity-check.mjs`, `node tools/loan-race.mjs` | Passed against nine running services. Keyword search for Nira Shah still returned two books. The loan race returned one 201 and one 409 with zero loans left open. |
| `npm run report:rebuild` | Empty database produced zero days and zero mismatches. After the live exercise, two runs each compared one day with zero mismatches. Eight retained events yielded four loans, four returns and zero paise before and after replay. |

### Observed Fine outage

The samples below use **2026-12-25 UTC**, which was already December 26 in India. Stopped only the disposable Fine process. A return succeeded and appeared in Report while three fresh checkouts returned 503. Restarted Fine and completed a fresh checkout and return.

| UTC | Fine up | Breaker | Fine queue messages |
| --- | ---: | --- | ---: |
| 18:59:50 | 1 | 0 closed | 0 |
| 19:00:04 | 0 | 1 open | 2 |
| 19:00:09 | 0 | 2 half-open | 2 |
| 19:00:14 | 1 | 0 closed | 2 |
| 19:00:18 | 1 | 0 closed | 0 |

Grafana showed three Borrowing 5xx responses. All six service queues drained and all three outbox ages reached zero. Trace `fc1531c9-43fd-4eff-9726-16ec19be1590` connected Gateway and Borrowing request logs with `outbox.sent`, `daily.updated` and `inbox.created`.

**Scope and limits.** Report is eventually consistent. Replay covers retained facts since the queue bindings began. The comparison never replaces live totals. Verified locally on Docker Desktop using separate infrastructure ports and volumes. Removed the disposable Compose project and its volumes after verification. No production-scale or native Linux bridge tests were run. No Phase 07 checks remain blocked.

## Phase 08 verification

**2026-12-26 IST · Local working tree on master.** Added [provider selection and caching](apps/search/src/embeddings.ts), [local CPU inference](apps/search/src/local-model.ts), [model-specific Elasticsearch indexes](apps/search/src/index-store.ts), [Search reads](apps/search/src/app.ts), [GraphQL fields](apps/gateway/src/graphql.ts) and an [isolated evaluator](apps/search/src/evaluate.ts). See the [setup, example queries and reindex procedure](docs/semantic-search.md).

| Commands or exercise | Verified result |
| --- | --- |
| `node tools/check.mjs`, `npm ci --no-fund --no-audit`, `npm run local:setup` | Node 24.12.0, Docker 29.10.2 and Compose 5.8.1. Clean install completed with 592 packages. |
| `docker compose --profile search up -d --wait --wait-timeout 180 postgres redis rabbitmq elasticsearch`, `npm run db:setup`, `npm run db:migrate`, `npm run db:seed`, `npm run db:seed:copies`, `npm run db:seed:librarian` | All dependencies healthy in a disposable stack. Setup, migrations and seeds passed. The first librarian seed overlapped the clean install and failed on a missing module. It passed after installation finished. |
| `npm run lint`, `npm run typecheck`, `npm run build` | Passed after fixing a query construction error, cleanup lint failure and a test helper incompatible with the ES2023 target. |
| `npm test -- --silent`, `npm run test:integration -- --silent` | 96 unit and 64 integration tests passed in 17 suites. [Unit coverage](tests/unit/embeddings.test.ts) includes field selection, cache reuse, invalid vectors, deadlines, top-three scoring and GraphQL limits. [Real Elasticsearch tests](tests/integration/semantic.test.ts) cover an older embedding finishing last, version and dimension changes, failure, same-revision repair, self-exclusion, missing IDs and public-only results. Automated tests use offline adapters. |
| `node tools/catalog-check.mjs`, `node tools/identity-check.mjs`, `node tools/loan-race.mjs` | Passed against the running local services. Checkout still produced one 201 and one 409, with both returns and zero open loans. |
| `npm run search:rebuild` with `EMBEDDING_PROVIDER=local` | Built six local-model documents while the simulated index continued serving. Restarted Search with MiniLM. Startup scanned six and applied zero. A real librarian changed b06 to an astronomy title and restored it. RabbitMQ delivered revisions 2 and 3. GraphQL ranked b06 first for astronomy after the edit and gardening after restoration. A repeat rebuild applied zero. The Catalog check passed again. |

### Top-three retrieval results

Ran `npm run search:evaluate` for simulated feature hashing and `npm run search:evaluate -- --local` for **real CPU inference** using quantized MiniLM, 384 dimensions, revision `751bff37182d3f1213fa05d7196b954e230abad9`. Both runs used Elasticsearch, six books and all eight unchanged [questions](fixtures/questions.json). Each cell lists IDs in rank order. A full hit requires every expected ID within the first three.

| Supported question | Expected | Existing keyword | Simulated hash | Real MiniLM | Real expected ranks |
| --- | --- | --- | --- | --- | --- |
| 1 · Lending desk | b01 | None | b01, b05, b04 | b01, b05, b02 | 1 |
| 2 · Worker restart | b02 | None | b02, b01, b03 | b02, b03, b04 | 1 |
| 3 · Browser goes away | b03 | None | b03, b04, b06 | b03, b02, b01 | 1 |
| 4 · Related titles | b04 | None | b01, b04, b05 | b04, b01, b05 | 1 |
| 5 · Concurrent claims | b01 and b05 | None | b05, b04, b06 | b01, b04, b05 | 1 and 3 |
| 6 · Indoor herbs | b06 | None | b01, b06, b02 | b06, b01, b05 | 1 |
| **All expected in top three** | | **0/6** | **5/6** | **6/6** | |

The existing keyword query uses AND on the full question. It requires all terms to match in a field. For a literal control, `PostgreSQL` returned b05 and b01. For `gardening` keyword search returned no books while MiniLM returned b06, b02 and b04. The first result describes growing herbs without using that exact word. Real recommendations for b01 returned b05, b02 and b04, excluding b01 itself.

### Unsupported questions

| Question | Keyword | Simulated hash | Real MiniLM |
| --- | --- | --- | --- |
| 7 · Violin tuning | None | b04, b05, b02 | b04, b01, b06 |
| 8 · Private phone number | None | b05, b01, b04 | b01, b04, b02 |

Neither question has supporting material. Both returned unrelated nearest neighbours for both vector providers. These results are excluded from the six supported cases. The simulated adapter verifies plumbing only. The real results describe this small fixture set and the existing strict keyword baseline. They do not establish general retrieval quality or evidence sufficiency.

**Trade-off and scope.** Keeping separate indexes uses additional space. A missing vector causes keyword fallback across that index until a rebuild repairs coverage. Only public title, author and summary are embedded for books. No paid inference or external content submission was used. Verification found two model indexes of six documents each, no leftover test or evaluation indexes and zero Catalog test rows or events. The temporary Compose stack was removed. The pinned weights remain under ignored `.local` for reuse. No Phase 08 checks remain blocked.

## Phase 09 verification

**2026-12-26 · Local working tree.** Added authenticated [Gateway streaming](apps/gateway/src/ask.ts), the [Search answer route](apps/search/src/ask/route.ts), [evidence checks](apps/search/src/ask/evidence.ts), [model adapters](apps/search/src/ask/model.ts), [usage reservations](apps/search/src/ask/usage.ts), [SSE contract](packages/contracts/src/ask.ts) and [fetch client](apps/gateway/src/ask-client.ts). See the [run guide](docs/catalog-answers.md) for local model setup, the curl example and the budget policy.

Verification used the disposable Compose project `library-p09-b3mtq8f` with PostgreSQL on 25433, Redis on 26380, RabbitMQ on 25673 and Elasticsearch on 29200.

| Command | Observed result |
| --- | --- |
| `node tools/check.mjs`, `npm run local:setup`, `npm install --package-lock-only --ignore-scripts --no-fund --no-audit`, `npm ci --no-fund --no-audit` | Passed on Node 24.12.0. Local setup added missing Search settings. |
| `docker compose --profile search up -d --wait --wait-timeout 180 postgres redis rabbitmq elasticsearch`, `npm run db:setup`, `npm run db:migrate`, `npm run db:seed`, `npm run db:seed:copies`, `npm run db:seed:librarian` | Four healthy dependencies. Search received its own database role and [usage table](apps/search/migrations/001_ask_usage.sql). Migrations and seeds passed. |
| `npm run lint`, `npm run typecheck`, `npm run build`, `git diff --check` | Passed. All nine services and both packages compiled. |
| `npm test -- --silent` | 119 tests passed in 10 suites. [Unit tests](tests/unit/ask.test.ts) cover evidence filtering, unsupported facts, duplicate or fabricated citations, token limits, fragmented UTF-8, missing terminals and backpressure. |
| `npm run test:integration -- --silent` | 82 tests passed in 9 suites. [Answer tests](tests/integration/ask.test.ts) used real HTTP, PostgreSQL and Elasticsearch, with stubbed session verification and simulated answer and embedding providers. The overall suite also exercised RabbitMQ and Redis. Zero test usage rows remained. |
| `node tools/catalog-check.mjs`, `node tools/identity-check.mjs`, `node tools/loan-race.mjs` | All passed with nine running compiled services and workers. One concurrent checkout succeeded and one conflicted. Replay, owner checks and both returns passed with zero open loans. |

**Failure cases.** The first integration run found a false match on the generic word “covers” after filtering a malicious description. Excluding generic wording fixed the match. The two-title assertion now checks the complete citation set independent of ranking. A simulated invalid citation produced an error with no answer text. A provider failure after two deltas yielded one terminal error and charged 20 input and 5 output tokens. HTTP cancellation reached the adapter and charged 10 input and 2 output tokens. A stalled adapter timed out.

Ten concurrent reservations across two budget instances admitted exactly two for one member. A third request returned 429. A failed settlement retained its full 608-token charge after the concurrency lease expired. Six maximum-cost requests blocked another reservation under the 4,096-token rolling limit. Thirty zero-cost attempts also blocked a new request.

**Real model check, separate from Jest.** The initial large artifact download timed out. Retried the pinned files and verified their hashes with `npm run ask:prepare`. With both provider settings set to `local`, GraphQL confirmed MiniLM vector retrieval. `npm run ask -- --check` exercised Gateway, real Auth, Search, Elasticsearch and FLAN-T5-small on CPU against [all eight fixtures](fixtures/questions.json). The streaming client also printed the exact b03 excerpt for the browser question.

| Fixture | Validated citations or outcome | Input tokens | Generated tokens |
| --- | --- | ---: | ---: |
| 1 · Checkout | b01 | 96 | 4 |
| 2 · Worker restart | b02 | 104 | 7 |
| 3 · Browser disconnect | b03 | 103 | 9 |
| 4 · Related titles | b04 | 102 | 4 |
| 5 · Concurrent claims | b01, b05 | 196 | 10 |
| 6 · Indoor gardening | b06 | 87 | 4 |
| 7 · Violin tuning | Explicit insufficient evidence | 0 | 0 |
| 8 · Private phone number | Explicit insufficient evidence | 0 | 0 |

PostgreSQL counts before and after the eight requests matched the SSE totals exactly. Six answers and two abstentions used 688 input and 38 generated tokens. No pending reservations remained. Both abstentions skipped generation.

**Trade-off and scope.** Early free-form generation invented titles. The model now selects a retrieved title or abstains. Search validates each full selection before streaming a canonical title and quotation. This delays the first text and limits answers to the catalog. Topic matching can miss paraphrases or admit unrelated hits. The eight fixtures do not measure general answer quality. No paid provider or external prompt submission was used. The proxy buffering header was checked over loopback. No external reverse proxy was tested.

The local listeners stopped and `docker compose -p library-p09-b3mtq8f --profile search down --volumes --timeout 15` removed only the disposable stack and its three volumes. Verified model weights remain in the ignored local cache. No Phase 09 checks remain blocked. Phase 10 remains planned.

## Phase 10 verification

**2026-12-26 IST · Local working tree.** The [Dockerfile](Dockerfile), [Compose profiles](compose.stack.yaml), [stack launcher](tools/stack.mjs), [release command](deploy/migrate.mjs), [Kubernetes definitions](deploy/kubernetes.mjs), [kind installer](deploy/kind.mjs) and [CI workflow](.github/workflows/verify.yml) cover packaging and recovery. See [startup and shutdown](README.md#quick-start-with-containers) and the [code, test and evidence map](docs/demo.md#service-and-evidence-map).

The worktree already contained uncommitted earlier phases. Rehearsal used `git checkout-index` from an isolated temporary index with 180 source files, including the pending implementation. The pre-evidence tree was `66b2ca2ff00b580da8af6666f3b6700dbd1067f7`. No project commit was made. This tested a fresh directory without the existing `.env`, model caches, dependencies, build output or data volumes. Docker could reuse its build cache.

| Check | Observed result |
| --- | --- |
| `node tools/check.mjs`, `npm ci --no-audit --no-fund`, `npm run local:setup` | Passed using Node 24.12.0, npm 11.6.2, Docker 29.10.2 and Compose 5.8.1. Docker required access outside the restricted shell. npm warned about deprecated transitive packages. |
| `docker compose --profile search up -d --wait --wait-timeout 190 postgres redis rabbitmq elasticsearch`, `npm run db:setup`, `npm run db:migrate`, `npm run db:seed`, `npm run db:seed:copies`, `npm run db:seed:librarian` | Succeeded for the isolated library-ci10-x6ns project with loopback ports 25433, 26380, 25673 and 29200. |
| `npm run lint`, `npm run typecheck`, `npm run build`, `git diff --check` | Passed. All nine applications and both shared packages compiled. |
| `npm test -- --silent`, `npm run test:integration -- --silent` | 121 unit tests in 11 suites and 84 integration tests in 10 suites passed. New [network and manifest tests](tests/unit/deployment.test.ts) and [real Compose configuration tests](tests/integration/deployment.test.ts) cover both profiles, ports, secret references, probes and workers. The existing database, broker and indexing suites ran against real local dependencies. |
| `node tools/stack.mjs minimal up`, `node tools/stack.mjs minimal migrate`, `node tools/stack.mjs full up` | Both profiles reached health. Repeated migrations and all three seeds succeeded. All nine application images and the migration image use the non-root node user. The private Catalog check ran inside its container. Only Gateway and the two loopback monitoring ports were published on full. |
| `node tools/catalog-check.mjs`, `node tools/identity-check.mjs`, `node tools/loan-race.mjs` | Six titles, pagination, 400 and 404 passed. Full verified login, profile, refresh replay and logout. Both profiles returned one 201 and one 409, preserved the successful retry and rejected the wrong owner. Neither race participant retained an active loan. |
| `node tools/demo.mjs` | Verified recovery as detailed below. Prometheus also reported all 11 targets up on the initial full stack. |
| `node --check` on deployment and rehearsal scripts and `rhysd/actionlint:1.7.9` on the workflow | Passed locally. CI runs offline provider tests, both Compose profiles, supplied HTTP checks and the outage exercise. The hosted GitHub Actions runner was not invoked. |

### Recovery rehearsal

The first pass lost the demo client's HTTP connection across a blocking broker restart. The service had delivered the event. The client now uses fresh connections and creates its own physical copy each run. A repeat in library-p10-x6ns verified one pending event, duplicate suppression, breaker state 1 through Grafana, one 500-paise assessment and one fine notification.

On a second, fresh project `library-ci-verify-x6ns`, trace `6fba98af-0f4e-4544-9186-ffdcc6dc8cf9` opened loan `efd63919-ab87-49ee-acc0-37d4e7447fdc` during broker downtime. Retrying returned the original loan. Replay of event `f70654a3-3fcf-4a15-a46a-0d4e11db3d93` logged a duplicate and left one inbox entry. The exercise backdated only this loan. While Fine was stopped, replay and return succeeded, four fresh checkouts returned 503, and the Grafana data source reported breaker state 1. Recovery produced one 500-paise debit, one fine notification and a librarian report that included assessed fees. The offline provider cited b03, abstained on violin tuning and refused request 31 with HTTP 429. These are simulated model results.

**Real CPU inference, separate run.** Mounted only the previously verified MiniLM and FLAN-T5 artifact directories read-only into containerized Search on library-p10-x6ns. With both providers set to `local`, GraphQL ranked b06 first for gardening and b05 first for recommendations from b01. `node dist/ask-client.js --check` inside Gateway passed all eight questions with 726 tokens, six answers and two abstentions. The earlier [Jest disconnect test](tests/integration/ask.test.ts) verifies cancellation using a simulated adapter. No general model quality claim follows from these eight examples.

### Local Kubernetes verification

| Check | Observed result |
| --- | --- |
| `node deploy/kubernetes.mjs`, `node deploy/kind.mjs lib10-x6ns load` and `install` | Loaded ten local images into kind 0.30.0 on Kubernetes v1.34.0. The installer used an isolated kubeconfig. Strict server-side dry runs passed. The private node used the Compose network for PostgreSQL, Redis, RabbitMQ and Elasticsearch. The migration Job completed 1/1 in five seconds before the applications rolled out. All nine Deployments reached 1/1 available. |
| `node deploy/kind.mjs lib10-x6ns check` | Catalog rolled successfully. A second revision failed readiness with HTTP 404. A Gateway request still read b01 during failure. Rollout undo restored the original readiness path, b01 was readable again and all nine Deployments were available. |
| Catalog check in the Catalog pod, identity and loan checks via loopback Gateway port-forward | All three passed, including one checkout winner and retry during the checkout test. |
| `kind delete cluster` and `node tools/stack.mjs full down` | Removed only the disposable node. Ordinary shutdown preserved the three named Compose volumes. Test-only volumes were subsequently removed separately. |

**Trade-off and remaining limits.** Sharing the existing Docker dependencies avoids a second stateful stack and keeps applications private. Recreated infrastructure containers can change addresses, requiring a refresh of the local EndpointSlices. Workers share their owner's pod lifecycle. The local rollout verified a single-node cluster using offline adapters. Hosted CI, cloud deployment, image publishing, multi-node failover and real-model inference in Kubernetes were not exercised. No required local checks remain blocked.
