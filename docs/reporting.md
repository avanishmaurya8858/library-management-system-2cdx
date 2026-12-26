# Daily reports and monitoring

## Start the local stack

Follow the [startup steps](../README.md#1-start-the-local-services). Report runs on port 3008. The Gateway remains on 3000. Restart the Borrowing relay and Fine after upgrading so both publishers declare Report's queues before publishing. On an existing installation run the normal Compose startup to mount the RabbitMQ metrics plugin configuration. No volume reset is needed.

```powershell
docker compose --profile monitoring up -d --wait --wait-timeout 150 prometheus grafana
docker compose --profile monitoring exec -T prometheus promtool check config /etc/prometheus/prometheus.yml
```

The optional monitoring profile uses [Prometheus targets](http://127.0.0.1:9090/targets) and [Grafana](http://127.0.0.1:3009/d/library-operations). Change `PROMETHEUS_PORT` or `GRAFANA_PORT` in the ignored local settings before startup if those ports are busy. Sign into Grafana as `admin` with the generated `GRAFANA_ADMIN_PASSWORD`. Do not paste it into logs or scripts.

The scrape config uses Docker Desktop's `host.docker.internal` to reach loopback-only Node listeners. A native Linux bridge may lack this route. Check the targets page before troubleshooting missing data. This setup was verified on Docker Desktop. With all services including Search running, expect eleven targets covering nine HTTP services, the separate Notification consumer on 3016 and RabbitMQ. Stopping a target produces a zero on the health panel. A disabled optional Search service will also appear down.

## Query a UTC day

Use a fresh librarian access token from the normal login flow in a private environment variable. Both Gateway and Report verify the session and role through Auth. Anonymous callers receive 401 and members receive 403.

```powershell
$headers = @{ Authorization = "Bearer $env:LIBRARIAN_TOKEN" }
$day = [DateTime]::UtcNow.ToString('yyyy-MM-dd')
$uri = "http://127.0.0.1:3000/v1/reports/daily?from=$day&to=$day"
(Invoke-RestMethod -Uri $uri -Headers $headers).items
npm run report:rebuild
(Invoke-RestMethod -Uri $uri -Headers $headers).items
```

Each row contains `date`, `loans`, `returns` and `assessedPaise`. Dates are inclusive ISO calendar dates, limited to 31 days per request. One supplied date selects a single day. Omitting both selects today in UTC. Invalid or repeated parameters return 400. Empty days return zero counts. During normal activity two HTTP reads may differ as events arrive. The comparison command uses a single consistent snapshot.

## What the report can reconstruct

- Report consumes durable queues `report.library.loans.v1` and `report.library.fines.v1`. They are independent of Notification and Fine. Only the new Report role reads its PostgreSQL schema.
- [Event processing](../apps/report/src/consumer.ts) validates the exchange's event type and routing key. Invalid messages increment a counter, log a safe error and are acknowledged. Failed writes close the connection for redelivery. A valid event is acknowledged after its SQL statement commits.
- [The repository](../apps/report/src/repository.ts) records one event ID, UTC occurrence day, kind and integer amount. The same statement adds that event's contribution to the daily row only on first receipt. An out-of-order return counts on the return day even when checkout arrives later. A fine counts on the day of assessment. The report measures newly assessed amounts. A seeded opening balance has no assessment event.
- **Retention limit.** History begins when the durable bindings are created. RabbitMQ removes acknowledged deliveries. Previously published events cannot be recovered from these queues. Report keeps its compact event records for the lifetime of the PostgreSQL volume with no automatic expiry. Storage grows with event count. Zeroes before coverage began are not evidence of inactivity. Deleting retained records would lose both replay coverage and duplicate protection.
- [The rebuild command](../apps/report/src/rebuild.ts) starts a repeatable-read transaction, creates an empty temporary table, groups retained events by UTC day and compares every daily value and missing row against the live table. It logs `days` and `mismatches` and exits unsuccessfully on drift. The temporary table disappears on commit or rollback. No live rows are replaced and no messages are republished.

## Read the dashboard

The [provisioned dashboard](../monitoring/dashboards/library.json) refreshes every five seconds. Rate and latency panels need multiple scrapes and some traffic. Use [Prometheus](http://127.0.0.1:9090) for the underlying samples.

| Signal | Interpretation |
| --- | --- |
| `up` | Prometheus can scrape the target. Application readiness is checked separately at `/health/ready`. |
| `library_http_request_duration_seconds_bucket`, `library_http_requests_total` | The dashboard calculates p95 latency and request rate over one minute and shows cumulative 4xx and 5xx counts. Labels use Express templates and status classes. |
| `library_outbox_oldest_pending_seconds` | Each outbox owner reads its own oldest unsent event's original timestamp. Zero means drained. A failed query returns NaN. |
| `rabbitmq_detailed_queue_messages` | Consumer lag in messages, including ready and unacknowledged work. Prometheus keeps only the library queues from the private broker endpoint. |
| `library_fine_breaker_state` | Borrowing reports 0 closed, 1 open or 2 ready for a probe or probing. Scraping never triggers a probe. |
| `library_consumer_failures_total` | Invalid deliveries and processing failures by reason. The dashboard shows the one-minute increase per consumer process. |

## Trace a return and reproduce the Fine outage

1. Use an isolated development stack with c02 available. Start the [Phase 05 outage exercise](../README.md#phase-05-fines-and-dependency-failure) with a fresh eligible member. Leave Grafana open, stop only Fine and wait for its scrape to fall to zero.
2. Before issuing the return in that exercise, add `$headers['X-Request-Id'] = [guid]::NewGuid().ToString()`. Note that ID. The return should succeed. Find the same ID under `requestId` in Gateway and Borrowing, then under `correlationId` in the relay's `outbox.sent`, Report's `daily.updated` and Notification's `inbox.created`. Use a fresh ID for subsequent requests. IDs stay out of metric labels.
3. Keep Fine stopped and issue three fresh checkout attempts with new idempotency keys. Expect 503 and `Retry-After`. Watch Borrowing errors increase, the breaker open and the Fine queue grow. Check the report with librarian credentials. The return can appear while Fine remains offline.
4. Restart `npm run dev:fine`. After the five-second cooldown, issue one fresh checkout. A healthy eligibility response closes the circuit. Confirm the queue drains and return the newly borrowed copy. A five-second scrape may miss a brief transition.
5. Run `npm run report:rebuild` twice. Expect zero mismatches both times. The [integration tests](../tests/integration/report.test.ts) also exercise a positive fine, reversed deliveries, concurrent duplicates and deliberate projection drift.
