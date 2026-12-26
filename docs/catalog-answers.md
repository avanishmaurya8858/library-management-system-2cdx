# Catalog answers over server-sent events

`POST /v1/ask` accepts a member or librarian access token and one JSON field named `question`. It answers questions about public titles with short catalog quotations. The [streaming fetch client](../apps/gateway/src/ask-client.ts) reads frames as they arrive. Use a fresh token and synthetic questions.

## Start locally

Follow the [setup and seed steps](../README.md#1-start-the-local-services). When upgrading from Phase 08, run the following commands in the repository root with Docker running. They add Search's own database role and usage table without resetting an existing database.

```powershell
npm ci
npm run local:setup
docker compose --profile search up -d --wait --wait-timeout 180 postgres redis rabbitmq elasticsearch
npm run db:setup
npm run db:migrate
```

For this route, use separate terminals for `npm run dev:auth`, `npm run dev:catalog`, `npm run dev:catalog:relay`, `npm run dev:search` and `npm run dev:gateway`. Start Catalog before Search and wait for Search readiness on port 3007. The rest of the services in the README are needed for the full system readiness check.

By default `ANSWER_PROVIDER=offline` and `EMBEDDING_PROVIDER=deterministic` simulate generation and embeddings. This mode exercises auth, Elasticsearch, usage accounting and SSE without model downloads. Its token counts are estimates for testing.

### Opt in to real CPU inference

With Elasticsearch running, stop any existing Search process and use these commands in its terminal.

```powershell
npm run search:evaluate -- --local
npm run ask:prepare
$env:EMBEDDING_PROVIDER = 'local'
$env:ANSWER_PROVIDER = 'local'
npm run dev:search
```

The preparation commands download pinned MiniLM and quantized FLAN-T5-small files on first use and verify their SHA-256 digests. They reuse the ignored `.local` cache. Inference stays on the Search host and requires no API key. Search uses a separate Elasticsearch index per embedding model. Restart Search with the defaults to return to the offline configuration.

## Try a request

Obtain `accessToken` from `POST /v1/auth/login` for a local account. Keep it in the shell environment as `MEMBER_TOKEN`. Never paste its value into a URL or a source file.

```bash
curl -N -H "Authorization: Bearer $MEMBER_TOKEN" \
  -H 'Content-Type: application/json' -H 'Accept: text/event-stream' \
  --data '{"question":"Which title deals with stopping work when a browser goes away?"}' \
  http://127.0.0.1:3000/v1/ask
```

In PowerShell the pipeline preserves JSON quotes across versions.

```powershell
'{"question":"Which title explains violin tuning?"}' |
  curl.exe -N -H "Authorization: Bearer $env:MEMBER_TOKEN" -H "Content-Type: application/json" --data-binary '@-' http://127.0.0.1:3000/v1/ask
npm run ask -- "Which title deals with stopping work when a browser goes away?"
```

Expect **Streams on a Slow Link [b03]** for the browser example and an explicit lack of evidence for the violin example. With the six original demo books and the real answer model enabled, run `npm run ask -- --check` for all [eight questions](../fixtures/questions.json). It consumes eight requests from the signed-in account and rejects simulated answers. It checks citations, abstentions and token limits. The [verification record](../PROGRESS.md#phase-09-verification) distinguishes that run from the offline Jest suites.

## Follow the stream

1. [Gateway](../apps/gateway/src/ask.ts) and [Search](../apps/search/src/ask/route.ts) verify the bearer with Auth. Search uses the verified subject for the [usage reservation](../apps/search/src/ask/usage.ts). The question must fit on one line with 1–200 characters after trimming.
2. [Retrieval](../apps/search/src/index-store.ts) uses up to three keyword and three additional vector or fallback hits. [Evidence selection](../apps/search/src/ask/evidence.ts) checks topical overlap, omits suspicious text and deduplicates by ID. At most three public records survive, each with a title of up to 120 characters and an excerpt of up to 320. No loan, member or session data is supplied to the model.
3. The first `sources` frame identifies the provider and candidate IDs and titles. The [model adapter](../apps/search/src/ask/model.ts) treats each passage as data and can select the title or abstain. It has no tools or write interface. Search validates the ID against the candidates, rejects repeats and compares the generated title with the catalog. It emits the canonical title, ID and excerpt as `delta` frames. It never streams unverified generation. With no support it emits a lack-of-evidence message.
4. One terminal `done` reports final citations, abstention and token counts. A terminal `error` means any earlier deltas are incomplete. Before streaming, invalid input, missing credentials, budget refusal and unavailable dependencies produce HTTP 400, 401, 429 or 503. Once headers have been sent, inspect the terminal event even when HTTP status is 200.
5. [Stream helpers](../packages/runtime/src/sse.ts) flush headers, disable proxy buffering and wait for drain on slow sockets. Disconnecting aborts upstream work. Search uses a 20-second stream deadline, Gateway 25 seconds and the client 30 seconds. The [decoder](../packages/contracts/src/ask.ts) handles split UTF-8 and rejects missing terminals. In a browser use streaming `fetch`, an `AbortController` and plain text rendering for excerpts.

## How usage stays bounded

[Search's ledger](../apps/search/migrations/001_ask_usage.sql) stores member and reservation IDs, timestamps, counts and outcomes. It omits the question, generated content and access credentials. A PostgreSQL transaction advisory lock serializes reservations for the same verified subject, including across processes. The transaction commits before retrieval or inference.

| Limit | Enforcement |
| --- | --- |
| 512 input and 96 generated tokens per request | Count tokenized prompts across passages and stop after at most 32 generated tokens per passage. Quoted catalog text is separate from model generation. |
| 4,096 tokens and 30 accepted requests per rolling hour | Reserve 608 tokens before retrieval. Reconcile to actual counts even for cancellations and partial failures. An abstention still uses a request slot. |
| Two concurrent reservations per subject | Pending rows hold a one-minute lease. After a crash or failed settlement the tokens stay reserved until the hour expires. |

Six maximum-cost requests consume 3,648 tokens. A seventh reservation would total 4,256 and returns 429. Short answers release the unused part of each reservation.

**Trade-off.** Waiting for each complete title adds latency before the first answer text. Exact quotations make the supporting facts visible and prevent free-form inventions. Word overlap and English filtering can miss paraphrases or match an unrelated topic. Quoted catalog text is still untrusted, and the index can lag a catalog edit. The usage table retains historical counts beyond the rolling window.

Run `npm test -- --silent` and `npm run test:integration -- --silent` for [unit](../tests/unit/ask.test.ts) and [integration](../tests/integration/ask.test.ts) coverage. Jest uses a simulated model. Integration tests use real PostgreSQL, Elasticsearch and loopback HTTP listeners.
