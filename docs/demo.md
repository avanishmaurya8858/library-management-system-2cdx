# Interview rehearsal

Start the isolated full profile and run the rehearsal before the interview. Use a clean local database for the six-title check. Verify each command beforehand. Keep a log of the result and the commit you demonstrated.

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

## Reproducible local rehearsal

Use the [two profile walkthrough](../README.md#quick-start-with-containers) in a clean working directory with a new `library-demo-...` project. The full rehearsal assumes the original fixtures, one local operator and an unused synthetic account. The launcher runs the [Catalog](../apps/catalog/src/database/seed.ts), [copy](../apps/borrowing/src/seed.ts) and [librarian](../apps/auth/src/librarian.ts) seeds. Repeating it preserves edits and existing loans. Do not run the failure exercise against a shared environment.

The following commands assume the full profile is ready, all in the same PowerShell session.

```powershell
docker compose -f compose.yaml -f compose.stack.yaml --profile full exec -T catalog node /library/tools/catalog-check.mjs
node tools/identity-check.mjs
node tools/loan-race.mjs
node tools/demo.mjs
```

[The rehearsal](../tools/demo.mjs) generates its own member, copy and correlation ID. It checks for one pending outbox event while RabbitMQ is down, restores RabbitMQ and marks only that new opening event pending again to simulate a lost publisher acknowledgement. It waits for a logged duplicate and checks that the member still sees one opening. It backdates only this loan, stops Fine, retries the checkout and returns the copy. Four fresh requests must fail. The program reads the breaker metric through Grafana's provisioned Prometheus data source. After recovery it checks for a 500-paise debit, a corresponding inbox entry and a daily report. It then checks recommendations, b03, an abstention and a 429 after 30 accepted questions. The exercise leaves synthetic history in the demo volume.

For the dashboard, open [Grafana](http://127.0.0.1:3009/d/library-operations) with the local admin credentials in the ignored configuration. If interrupted during an outage, run `node tools/stack.mjs full up` to restore the dependencies. For the exact one-second boundary and 20-connection database race, use the host test setup in the README and run `npm run test:integration -- --silent`.

### Service and evidence map

Each API serves `/health/live`, `/health/ready` and `/metrics` on its internal port. Use `node tools/stack.mjs full up` to run them together. The start commands in the [host process table](../README.md#1-start-the-local-services) correspond to the entry points below. The [Phase 10 log](../PROGRESS.md#phase-10-verification) records the runs behind this table.

| Service and port | Implementation and ownership | Check and observed behavior |
| --- | --- | --- |
| Gateway 3000 | [REST and GraphQL routing](../apps/gateway/src/app.ts) | [Identity check](../tools/identity-check.mjs) denied the anonymous profile and forwarded valid sessions. |
| Auth 3001 | [Sessions and refresh](../apps/auth/src/repository.ts) | [Identity tests](../tests/integration/identity.test.ts) verified concurrent rotation, family revocation, expiry, Redis expiry time and role restrictions. |
| User 3002 | [Member profiles](../apps/user/src/app.ts) | [Identity tests](../tests/integration/identity.test.ts) verified member isolation and first profile creation. |
| Borrowing 3003 | [Copies, loans and retries](../apps/borrowing/src/repository.ts) | [Database race](../tests/integration/borrowing.test.ts) produced one winner across 20 connections. [Outbox tests](../tests/integration/events.test.ts) covered rollback and replay. |
| Catalog 3004 | [Book repository](../apps/catalog/src/books/book.repository.ts) | [Catalog check](../tools/catalog-check.mjs) verified six ordered titles, pagination and 400/404 responses. |
| Fine 3005 | [Ledger](../apps/fine/src/repository.ts) and [eligibility breaker](../apps/borrowing/src/eligibility.ts) | [Fine integration](../tests/integration/fine.test.ts) confirmed one 500-paise fee after replay. Live returns succeeded during downtime. |
| Notification 3006 | [Inbox consumer](../apps/notification/src/consumer.ts) | [Demo](../tools/demo.mjs) replayed the same event ID and observed one inbox entry. |
| Search 3007 | [Index](../apps/search/src/index-store.ts) and [answers](../apps/search/src/ask/route.ts) | [Search](../tests/integration/search.test.ts), [semantic](../tests/integration/semantic.test.ts) and [answer tests](../tests/integration/ask.test.ts) covered stale events, fallback and cancellation. See [retrieval results](../PROGRESS.md#phase-08-verification) and [model results](../PROGRESS.md#phase-09-verification). |
| Report 3008 | [Daily projection](../apps/report/src/repository.ts) | [Report tests](../tests/integration/report.test.ts) verified ordered and reordered input, deduplication and isolated rebuild totals. |

## Disposable Kubernetes rehearsal

Use Docker with Linux containers, Node 24, kind and kubectl. This procedure assumes an unused single-node cluster and a **fresh dedicated kubeconfig**. It leaves the default kubeconfig alone. Never use a shared cluster. Keep the same Compose project name and credentials used for the full profile. Run these commands after `full up`, before `full down`. Choose a new lowercase `lib10-` name with a 4–15 character alphanumeric suffix.

```powershell
$cluster = 'lib10-local01'
New-Item -ItemType Directory -Force .local | Out-Null
$env:KUBECONFIG = Join-Path (Get-Location).Path ".local/$cluster.kubeconfig"
kind create cluster --name $cluster --kubeconfig $env:KUBECONFIG --image kindest/node:v1.34.0@sha256:7416a61b42b1662ca6ca89f02028ac133a309a2a30ba309614e8ec94d976dc5a --wait 150s
node deploy/kind.mjs $cluster load
node tools/stack.mjs full stop
node deploy/kind.mjs $cluster install
node deploy/kind.mjs $cluster check
```

- [Manifest generator](../deploy/kubernetes.mjs) emits a Kubernetes JSON List. Inspect the nine Deployments and ClusterIP Services, ConfigMap and migration Job with `node deploy/kubernetes.mjs`. There are no credential values in this output. The Job runs versioned migrations. Only the preceding Compose demo seeds fixtures.
- [Installer](../deploy/kind.mjs) verifies the local kind node and loopback API endpoint. It connects the node to the isolated Docker network. Four selectorless Services and EndpointSlices route to the Compose containers by private IPv4 address. If dependencies are recreated, rerun `install` to refresh addresses. Keep Compose application workers stopped while the cluster owns delivery.
- The installer performs strict server-side dry runs, supplies the Secret via stdin, and waits for the migration Job to complete before applying applications. Use a distinct `LIBRARY_TAG` for each build and Job revision, set before both the Compose and kind steps. The local images use `imagePullPolicy: Never`. To update, build and load the new tag before installing. The default tag is `p10`.
- Each pod drops Linux capabilities, runs as UID 1000 and uses a read-only root filesystem. Service account token mounting is disabled. A startup probe gives the process time to boot. Liveness checks the listener and readiness checks the service's required dependencies. HTTP probes do not certify worker delivery. The Borrowing and Catalog relays and Notification consumer share their owners' pods. Fine, Report and Search supervise their own workers. Scaling a pod scales its workers too.
- The check restarts Catalog, verifies b01 through Gateway, changes the new pod's readiness path to `/missing`, observes an actual HTTP 404 probe event, reads b01 again and rolls back in a `finally` block. `maxUnavailable: 0` with `maxSurge: 1` keeps a ready replica in service and needs room for a second pod. The check verifies the restored readiness path and data. Rolling back a Deployment does not revert SQL. Keep migrations compatible with both releases.

For optional public API checks, leave this command running and use a second terminal in the same directory for `node tools/identity-check.mjs` and `node tools/loan-race.mjs`.

```powershell
kubectl --context "kind-$cluster" -n library port-forward --address 127.0.0.1 service/gateway 3000:3000
```

Stop forwarding with Ctrl+C. Remove only the disposable cluster you created, then stop its infrastructure. The Docker image archive and generated kubeconfigs are under ignored `.local`. Treat them as local artifacts.

```powershell
kind delete cluster --name $cluster --kubeconfig $env:KUBECONFIG
node tools/stack.mjs full down
```

This verifies local scheduling, service connectivity, rollout and recovery. External ingress, managed infrastructure, high availability, real-model Kubernetes inference and publishing are outside the demonstration.
