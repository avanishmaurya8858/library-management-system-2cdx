# Library project instructions

Build an interview-ready backend a developer can understand and run locally. Keep the implementation small enough to trace a request from HTTP through SQL and an event to its consumer.

## Before a change

- Read the requested section of BUILD.md, PROGRESS.md and docs/design.md. Inspect relevant source files and Git status. Preserve existing work.
- Scope each task to the requested phase. A plan-only request ends after inspection and a plan. For an implementation request, make edits and run checks.
- Use Node.js 24, strict TypeScript, Express, npm workspaces, Jest, PostgreSQL with versioned migrations, and Docker Compose. Prefer a small SQL repository using pg. Lock dependencies and pin compatible container versions. Add libraries only where needed.
- Grow apps/<service> when its feature is introduced. Keep wire schemas in packages/contracts when shared. No cross-service database reads, shared ORM entities or remote calls inside SQL transactions. Workers belong to their owning service.
- Favor direct, readable code. Use a repository for persistence and a factory where the runtime actually selects a provider. Validate inputs. Use parameterized queries, bounded connection pools, request IDs and safe errors. Close listeners, workers and pools on shutdown.
- Bind local development endpoints to loopback. Keep internal services private in the full stack. Use established libraries for authentication. Keep secrets out of source control, logs, fixtures and prompts. Never run destructive resets against existing data. Use isolated test databases.
- Use local test providers by default. Keep network calls to paid AI providers, external sends, cloud deployment and publishing out of automated runs.

## Verification and reporting

- Before phase 01, only the supplied Node scripts exist. Phase 01 creates the npm scripts. Afterwards run npm run lint, npm run typecheck, npm test, npm run test:integration and npm run build, plus the phase checks. Use npm ci after the initial lockfile has been generated.
- Run node tools/catalog-check.mjs after phase 01 and node tools/loan-race.mjs after phase 03 whenever relevant. These checks exercise local endpoints. Keep their assertions intact. A mock run does not verify the real stack.
- Use real PostgreSQL for concurrency and transaction tests. Use a real local RabbitMQ broker for replay tests and Elasticsearch for indexing tests. Set bounded waits and clean up data created by tests only.
- Update PROGRESS.md with commands, actual results and unverified items. Record blocked checks separately. Keep demonstrated behavior separate from future design. Do not invent throughput, savings, deployment history or results.
- Finish each phase with the main changed files, commands to run, a short request or event walkthrough, one design trade-off and a failure scenario. Leave Git commits and pushes to the owner unless requested.
