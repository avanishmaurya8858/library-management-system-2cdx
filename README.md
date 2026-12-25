# Library Management System

Phase 04 runs six Node.js services and two workers with PostgreSQL 17, Redis 7.4 and RabbitMQ 4.2.4. The [design](docs/design.md) describes the eventual nine-service system. See [PROGRESS.md](PROGRESS.md) for the verification history.

## 1. Start the local services

Use Node.js 24, npm, Git and Docker with Compose v2 or newer. Start Docker and run these commands in order from the repository root. They work for a new checkout and an existing Phase 01–03 volume. In PowerShell you can use `npm.cmd` if local script policy blocks `npm`.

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
- Compose binds PostgreSQL to loopback port 5433 and Redis to loopback port 6380. Change `CATALOG_DB_PORT` (shared by the five database owners) or `REDIS_PORT` before startup if needed.
- [init.sql](apps/catalog/database/init.sql) creates the development and test databases and Catalog schema on a fresh volume. [db:setup](tools/setup-roles.mjs) uses the project container to add separate Auth, profile, Borrowing and Notification roles and schemas to both databases. Existing volumes need no reset.
- Each owner applies its numbered SQL migrations explicitly. Run migrations before seeding. The catalog seed preserves edits. The librarian seed skips an existing librarian and refuses to promote an existing member. A conflicting member email requires a different `LIBRARIAN_EMAIL`.
- The supplied Catalog check expects exactly six unmodified demo books. Exercise writes in the isolated integration tests to preserve this fixture set.

Run each command below in a separate terminal. Each server binds to `127.0.0.1`.

| Command | Port | Responsibilities |
| --- | --- | --- |
| `npm run dev:auth` | 3001 | Passwords, JWTs, sessions, refresh rotation and logout |
| `npm run dev:user` | 3002 | Profiles keyed by the verified Auth subject |
| `npm run dev:borrowing` | 3003 | Physical copies, checkout, returns and retry records |
| `npm run dev:catalog` | 3004 | Public book reads and librarian writes |
| `npm run dev:notification` | 3006 | Authenticated inbox |
| `npm run dev:relay` | — | Borrowing outbox publisher |
| `npm run dev:consumer` | — | Notification RabbitMQ consumer |
| `npm run dev:gateway` | 3000 | Public routes and authentication checks |

To restart after setup, use the Compose startup command and the six server commands and both workers. To use compiled JavaScript after `npm run build`, run `node apps/<service>/dist/server.js` for each service. Public Catalog reads also work independently with PostgreSQL and Catalog alone.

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
| POST `/v1/books` | Librarian bearer required. Send `id`, `title`, `author`, `summary`. Returns 201 or 409 for a duplicate ID. |
| PUT `/v1/books/:id` | Librarian bearer required. Send `title`, `author` and `summary`. The SQL update increments the internal revision. |
| POST `/v1/copies` | Librarian bearer. Send `{"id":"c08","bookId":"b01"}`. Catalog must recognize the book. Returns 201, 404 for unknown book or 409 for duplicate copy. |
| POST `/v1/loans` | Bearer and Idempotency-Key. Send `{"copyId":"c01"}`. Returns 201 with id, copyId and dueAt, or 409 COPY_UNAVAILABLE for an open loan. |
| POST `/v1/loans/:id/return` | Bearer and Idempotency-Key. Send `{}`. Owner receives 200 with id and returnedAt. Another member receives 403. |
| GET `/v1/notifications` | Bearer. Returns the caller's inbox in `items`, newest first. |
| GET `/v1/loans?active=true` | Bearer. Lists the caller's open loans in `items`. |

Generate a fresh UUID for each loan operation and send it as `Idempotency-Key`. If the response is lost, retry with the same key and request. Successful results replay even after the loan has been returned. Changing the copy or loan under a saved key for that operation returns 409 IDEMPOTENCY_MISMATCH. A second return with a fresh key returns 409 ALREADY_RETURNED.

Use UTF-8 JSON bodies and `Authorization: Bearer <accessToken>` for protected calls. Keep tokens out of URLs and logs. Match the response's `X-Request-Id` to JSON log entries across services.

Gateway forwards only selected headers to fixed routes. Gateway and the destination service independently check the bearer with Auth's private `/internal/session` route. This adds a second bounded Auth call, so direct calls to User, Borrowing, Notification or Catalog cannot bypass authorization. JWT verification pins HS256, issuer and audience, enforces expiration, and checks the subject, role and family against Auth's own database.

[Auth](apps/auth/src/repository.ts) stores Argon2id password hashes and SHA-256 digests of random 32-byte refresh tokens. A login creates a seven-day family. Access tokens last five minutes. A refresh locks the family row and conditionally consumes the old digest. Reuse commits revocation of that family, including previously issued access tokens. Serialize refresh attempts on the client. Retrying a consumed token after a lost response also requires a new login.

### Phase 04 delivery and recovery

**Upgrading an existing Phase 04 stack.** Pause loan writes, drain the previous relay and consumer, then stop those workers before switching. Messages marked sent are not transferred between brokers. Run the setup and migration commands above, keeping existing PostgreSQL data. The new migration preserves prior dead letters for replay. Start both new workers and resume writes.

RabbitMQ runs on loopback port 5672 (override `RABBITMQ_PORT` for Compose and workers together). The dev workers are separate processes. Compiled entry points are `node apps/borrowing/dist/relay-worker.js` and `node apps/notification/dist/consumer-worker.js`. HTTP readiness covers serving requests, so check pending rows and worker logs separately.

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

**Dead-letter replay.** Inspect metadata locally with `docker compose exec -T postgres psql -U postgres -d library_dev -c "SELECT id,source,delivery_key,reason,replayed_at FROM notification.dead_letters ORDER BY id DESC LIMIT 20"`. Resolve storage issues first. Run `npm run notifications:replay -- 42` with the actual dead-letter ID. For malformed data, recover the verified original envelope from the source, preserve its event ID and recipient, and supply a private corrected file as the second argument, e.g. `npm run notifications:replay -- 42 corrected.json`. Never guess missing identifiers. The command validates the envelope, republishes with the loan ID key and marks replay time after broker acknowledgement. Verify the inbox by event ID. Replaying a valid record again leaves its item count unchanged. Dead letters contain raw local messages and should stay private.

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

Jest uses `library_test`, a unique temporary RabbitMQ exchange and queue, Redis DB 1, randomly generated identities and ephemeral HTTP ports. The Catalog suite rolls back its transaction. The identity suite uses committed transactions across independent connections to test concurrency and removes its own rows and Redis keys afterward. Test schemas and migration history remain. No development listeners are needed for Jest. The Borrowing race uses 20 independent PostgreSQL connections and removes its test records. The three HTTP checks above exercise the running development services.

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
docker compose stop -t 10 postgres redis rabbitmq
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
