# Library Management System · Build with Codex

Start with a real catalog. By the end of phase 03 you can show two members racing to borrow the same copy, retry a request safely, return the book and borrow it again. The next phases add messaging, search, AI and deployment.

This folder is a set of instructions, test data and executable API checks. Codex will create the application here. All services start as planned work in [PROGRESS.md](PROGRESS.md).

## 1. Open the project

Extract the ZIP. Open the folder containing this file and [AGENTS.md](AGENTS.md) in your editor or Codex. Use a fresh folder for a new project. If you already have an implementation, ask Codex to map it to [BUILD.md](BUILD.md) before applying a phase. Preserve existing code and migrations.

For this plan use Git, Node.js 24 with npm, and Docker with the Compose plugin (v2 or later). Start Docker. Kafka, PostgreSQL, Redis and Elasticsearch will run in containers as their phases arrive. You can start with the editor or use the terminal.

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

## 2. Paste the first prompt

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
