# Target design

This is a proposal for a personal project. The service split, database, sample policies and API contracts are design choices. See [the evidence log](../PROGRESS.md) for implementation status.

## Service ownership

One repository, nine independently runnable applications. Each owner controls its schema and migrations. Use local database IDs such as b01 and c01 from the fixtures for public book and copy identifiers. One local PostgreSQL instance with a separate database role and schema per owner keeps the setup small. Start only the dependencies for the phase in progress.

| Application in apps/ | Local port | Owns | Introduced |
| --- | --- | --- | --- |
| catalog | 3004 | Title, author, summary, catalog revision and catalog outbox | 01 |
| gateway | 3000 | Public REST routes, GraphQL reads, SSE forwarding and request IDs | 02 |
| auth | 3001 | Credentials, subject ID, roles, sessions, refresh token families and Redis revocation | 02 |
| user | 3002 | Member profile keyed by the Auth subject | 02 |
| borrowing | 3003 | Physical copies, due dates, loans, idempotency records and loan outbox | 03 |
| notification | 3006 | In-app inbox entries and delivery deduplication | 04 |
| fine | 3005 | Late-fee assessments, ledger entries, eligibility and fine outbox | 05 |
| search | 3007 | Elasticsearch projection, embeddings, recommendations and catalog Q&A | 06 |
| report | 3008 | Rebuildable loan and fine aggregates | 07 |

The gateway counts as one service. The model adapter runs inside Search. A relay or consumer can run as a worker of its owning service. PostgreSQL, Redis, RabbitMQ, Elasticsearch, Prometheus and Grafana are infrastructure.

## Request and event paths

1. A reader opens a title through Gateway. Catalog supplies metadata. Borrowing supplies physical availability. Search and Report may lag behind.
2. The member signs in. Gateway authenticates protected requests, strips untrusted identity headers and forwards a verifiable identity. Each service enforces ownership and permissions. User can create or update a profile independently from login.
3. Borrowing checks Fine eligibility with a bounded timeout once phase 05 exists. It performs this call before its transaction. A completed idempotent retry should replay the stored result even if Fine has since gone offline.
4. Borrowing stores a loan and an outbox event in one database transaction. A relay publishes committed events to RabbitMQ. Each downstream service binds its own durable queue to receive a copy of the event.
5. Returning a copy ends the loan immediately. Fine consumes the return, computes the fee and publishes its own event. Notification and Report consume the appropriate events. Returning a book remains available during a Fine outage.
6. Catalog changes feed Search. GraphQL resolvers in Gateway call Catalog and Search over REST. For Q&A the gateway passes through a stream from Search. Search retrieves evidence and sends only public catalog excerpts to the configured model.

### Why the copy belongs to Borrowing

The user borrows a specific physical item. A title can have several copies. Keep the copy and loan in a single transaction boundary so no distributed lock or second service is needed to reserve it. Derive availability from the open loan. Use a foreign key to the local copies table and require a non-null copy ID. No cross-service foreign keys.

```sql
CREATE UNIQUE INDEX one_open_loan_per_copy
    ON loans (copy_id)
    WHERE returned_at IS NULL;
```

Translate a violation of this specific index to HTTP 409 with code `COPY_UNAVAILABLE`. A request to borrow a different copy of the same title should still work. Read-only availability checks are advisory.

### Sample policy for a deterministic demo

- A loan lasts 14 periods of 24 hours from checkout. Store UTC instants and inject a clock into tests.
- Each started 24-hour period after the due time costs 500 paise (₹5). Exactly on time costs zero. One second late costs 500 paise. Exactly 24 hours late costs 500 paise. One second beyond that costs 1,000 paise.
- At 5,000 paise (₹50) of recorded unpaid fines, refuse new loans with 403. Use seeded test balances. Collecting money is outside this project.
- Fine reads are eventually consistent after a return. The threshold applies to recorded balances at the time of the check. Document the brief window before the event arrives. A hard real-time credit policy would require a different workflow.

## Stable HTTP contracts

Use UTF-8 JSON and `{ "error": { "code": "...", "message": "..." } }` for client errors. The supplied tools depend on the paths and field names below. Keep access and refresh tokens out of URLs.

| Method and path | Expected result |
| --- | --- |
| GET /health/live and GET /health/ready | Liveness signals a running process. Readiness reflects required dependencies. |
| GET /v1/books?limit=2&offset=0 | 200 with `{items: Book[], total: number}`, ordered by ID. Default to 20, allow 1–100, require nonnegative integer offset. Invalid pagination returns 400. |
| GET /v1/books/b01 | 200 with `{id,title,author,summary}`. A well-formed unknown ID such as b99 returns 404. |
| POST /v1/auth/register | Send `{email,password}`. Return 201 for a new member. Assign member role on the server. |
| POST /v1/auth/login | Send `{email,password}`. Return 200 with `{accessToken,refreshToken}` for the local API client. |
| POST /v1/auth/refresh | Send `{refreshToken}`. Rotate and return the new pair. Reject reuse. |
| POST /v1/auth/logout | Revoke the current session and denylist the current access token ID for its remaining lifetime. |
| PUT /v1/me and GET /v1/me | Authenticated member can create and read their own profile. Registration alone is sufficient to borrow. |
| POST /v1/loans | Bearer token, Idempotency-Key and `{copyId}`. Return 201 and `{id,copyId,dueAt}`. Successful retries return the same status and loan ID. |
| POST /v1/loans/{id}/return | Bearer token, Idempotency-Key and `{}`. Owner receives 200 with `{id,returnedAt}`. A different member gets 403. |
| GET /v1/loans?active=true | Member's own open loans in `{items:[{id,copyId,dueAt}]}`. |
| GET /v1/notifications and GET /v1/fines | Authenticated member's own records. |
| POST /graphql | Bounded read-only catalog, search and recommendations queries. |
| POST /v1/ask | Authenticated JSON `{question}`. Respond with `text/event-stream`. Use a streaming fetch client or curl -N with a bearer header. |

## Event contracts

Use versioned event types and one exchange per domain. A sample message on `library.loans.v1` follows.

```json
{
  "eventId": "3ab5939b-52e2-4f2e-9069-3c50cf15fefe",
  "type": "LoanReturned.v1",
  "aggregateId": "l01",
  "version": 2,
  "occurredAt": "2026-12-20T12:00:01Z",
  "correlationId": "demo-01",
  "data": {
    "loanId": "l01",
    "memberId": "m01",
    "bookId": "b01",
    "copyId": "c01",
    "dueAt": "2026-12-20T12:00:00Z",
    "returnedAt": "2026-12-20T12:00:01Z"
  }
}
```

| Exchange and routing key | Types | Subscribers |
| --- | --- | --- |
| library.loans.v1 / loanId | LoanOpened.v1, LoanReturned.v1 | Notification, Report, Fine for returns |
| library.fines.v1 / fineId | FineAssessed.v1 | Notification, Report |
| library.catalog.v1 / bookId | BookUpserted.v1 | Search |

Keep event IDs stable on retry. Preserve per-aggregate order in the relay. Each database consumer records its event ID and local effect atomically before acknowledging progress. Index books by ID and source revision so repeated or older events cannot overwrite newer documents. Avoid member names, email addresses and credentials in events.

## Technical references

- [PostgreSQL partial unique indexes](https://www.postgresql.org/docs/current/indexes-partial.html)
- [RabbitMQ consumer acknowledgements and publisher confirms](https://www.rabbitmq.com/docs/confirms)
- [Refresh token rotation, RFC 9700 §4.14](https://www.rfc-editor.org/rfc/rfc9700.html#section-4.14)
- [Elasticsearch vector retrieval](https://www.elastic.co/docs/solutions/search/vector/knn)
- [Example streaming model API](https://developers.openai.com/api/docs/guides/streaming-responses/)
