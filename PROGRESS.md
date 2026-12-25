# Build evidence

Start with phase 01. Use Planned, In progress, Blocked or Verified. For partial checks, name exactly what ran. If a provider or cluster was simulated, state that explicitly.

| Phase | Outcome | Status | Commands and observed results |
| --- | --- | --- | --- |
| 01 | Working catalog | Verified | [42 passing Jest tests and live API checks](#phase-01-verification) |
| 02 | Member identity and gateway | Verified | [62 passing tests, live gateway and Redis outage](#phase-02-verification) |
| 03 | Safe checkout and return | Verified | [73 passing tests and live loan race](#phase-03-verification) |
| 04 | Reliable RabbitMQ events and notification inbox | Verified | [80 tests, outage and replay](#phase-04-verification) |
| 05 | Late fees and circuit breaker | Planned | — |
| 06 | GraphQL and keyword search | Planned | — |
| 07 | Reports and monitoring | Planned | — |
| 08 | Semantic search and recommendations | Planned | — |
| 09 | Grounded catalog answers via SSE | Planned | — |
| 10 | Deployment and final demonstration | Planned | — |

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

After testing, the test outbox, inbox and dead-letter tables each had zero rows. Stopped the local processes and removed only the disposable project and its volumes. Phase 05 remains planned.
