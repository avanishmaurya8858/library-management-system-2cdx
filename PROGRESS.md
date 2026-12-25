# Build evidence

Start with phase 01. Use Planned, In progress, Blocked or Verified. For partial checks, name exactly what ran. If a provider or cluster was simulated, state that explicitly.

| Phase | Outcome | Status | Commands and observed results |
| --- | --- | --- | --- |
| 01 | Working catalog | Verified | [42 passing Jest tests and live API checks](#phase-01-verification) |
| 02 | Member identity and gateway | Verified | [62 passing tests, live gateway and Redis outage](#phase-02-verification) |
| 03 | Safe checkout and return | Planned | — |
| 04 | Reliable Kafka events and notification inbox | Planned | — |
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

Phase 03 remains planned. No borrowing implementation or loan race check was run.

The local service processes and the two project containers were stopped after verification. The seeded volume is preserved.
