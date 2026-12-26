# Semantic search and recommendations

Search owns the embedding model, Elasticsearch vectors, indexing and retrieval. Gateway composes the new reads with existing Catalog and keyword results. Catalog remains the authority for book metadata. Borrowing decides availability.

## Compare the two providers

Use Node.js 24 and run commands from the repository root. For a fresh checkout, run `npm ci` and `npm run local:setup` first.

```powershell
docker compose --profile search up -d --wait --wait-timeout 165 elasticsearch
npm run search:evaluate
npm run search:evaluate -- --local
```

The first evaluation uses deterministic token hashing with 256 dimensions. It checks the retrieval pipeline and has no learned understanding of language. The second uses the quantized [Xenova/all-MiniLM-L6-v2](https://huggingface.co/Xenova/all-MiniLM-L6-v2/tree/751bff37182d3f1213fa05d7196b954e230abad9) model on the local CPU. Only the explicit `--local` evaluation downloads missing model artifacts. It checks their SHA-256 digests and keeps them in the ignored `.local/embeddings` directory. Subsequent runs can use the cached files offline. No API credentials are needed. Catalog text and questions stay local.

Both commands create a unique evaluation index, load the six [fixture books](../fixtures/books.json), run all eight [questions](../fixtures/questions.json), then remove only their own index. No application listeners are needed. The evaluator reports the top three IDs and the expected IDs found. It requires every expected ID for a full hit. Unsupported questions are listed separately. A keyword fallback cannot count as a successful vector evaluation. See the [measurements](../PROGRESS.md#phase-08-verification).

## Run the service

Follow the [base setup](../README.md#1-start-the-local-services). Start Catalog, the Catalog relay and Gateway. Run the local evaluation above once to provision the model. In the Search terminal select the provider before rebuilding and starting Search.

```powershell
$env:EMBEDDING_PROVIDER = 'local'
npm run search:rebuild
npm run dev:search
```

The default configuration is `deterministic`. An environment variable overrides the ignored `.env` setting. Automated tests use the deterministic adapter even if the development setting is local.

Send the following to Gateway on port 3000.

```powershell
$body = @{
  query = 'query Browse($text:String!) { searchBooks(query:$text,limit:3) { items { id title } } semanticSearch(query:$text) { mode model items { id title } } recommendations(bookId:"b01") { mode items { id title } } }'
  variables = @{ text = 'gardening' }
} | ConvertTo-Json
Invoke-RestMethod -Uri http://127.0.0.1:3000/graphql -Method Post -ContentType application/json -Body $body | ConvertTo-Json -Depth 8
```

In the measured local run, gardening ranked *Windowsill Basil* first. The description talks about growing herbs and contains no literal “gardening”. For b01, *The Last Copy*, the model recommended b05, *Two Tickets, One Seat*, first. Both describe preventing concurrent claims on the same resource.

| GraphQL field | Search REST route on port 3007 |
| --- | --- |
| `semanticSearch(query:"gardening",limit:3)` | `GET /v1/search/semantic?q=gardening&limit=3` |
| `recommendations(bookId:"b01",limit:3)` | `GET /v1/recommendations?bookId=b01&limit=3` |

Both operations default to three items, allow 1–10 and count toward Gateway's existing query limits. Queries must contain 1–200 characters after trimming. An unknown book yields HTTP 404 directly and a null recommendation field in GraphQL. Only public book fields are returned. `VECTOR` identifies vector retrieval, with the exact provider version in `model`. `KEYWORD` identifies fallback with a null model.

## How changes reach search

1. The existing paginated Catalog bootstrap and RabbitMQ consumer call the same [index writer](../apps/search/src/index-store.ts). The [provider](../apps/search/src/embeddings.ts) receives only title, author and summary for a document. Query embeddings use the same model. MiniLM uses 384 dimensions, mean pooling and normalization.
2. The per-process cache holds up to 256 promises keyed by model version and content hash. Concurrent identical requests share work. Each indexed book also stores its hash, vector and model version so restarts and revision-only updates can reuse the vector.
3. A preliminary document read avoids work for stale revisions. Elasticsearch external versioning makes the final decision even if inference completes out of order. Equal-revision writes are reserved for repairing a missing vector on identical text.
4. Elasticsearch performs cosine nearest-neighbour retrieval with up to 100 candidates. Recommendations reuse the source vector and exclude its ID before ranking. The keyword fallback also excludes the source.

## Recovery and model upgrades

- An embedding error, unusable vector or two-second inference deadline triggers fallback. A changed book replaces the old document without its stale vector. If any document lacks the current model, discovery falls back to keyword search across the index until coverage is repaired. Recommendations use Elasticsearch's `more_like_this` text query. This conservative policy trades vector availability for coverage. Run `npm run search:rebuild` with the same provider after recovery.
- If Elasticsearch is unavailable, the existing Search 503 and GraphQL partial-result behavior applies. Direct Catalog reads remain independent.
- The index name includes a digest of model version and dimension count. Bump the version when weights or preprocessing change. Keep the previous Search instance serving while building the new index with the target configuration. Restart Search with that configuration after the rebuild. Startup rechecks Catalog and consumes queued changes. Check `mode` and `model` in the sample query. Roll back by selecting the previous configuration and rebuilding from Catalog before restarting. Keep the prior index until verified. Avoid running different versions as competing consumers on the same durable queue.
- An upgrade needs space for both indexes. A rebuild scans Catalog and reads one existing document per title. A full-coverage check adds work to each vector request. This implementation targets the local demonstration catalog.
- A nearest neighbour can still be irrelevant. Neither rankings nor fixture scores prove that a book supports a claim.
