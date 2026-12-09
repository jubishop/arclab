# ARC Lab

<!-- project-starter:begin -->
Project Starter manages this block; add project rules after it. Project rules
take precedence over this block and the foundation pages wherever they differ.

- Keep durable guidance and non-derivable context in [memory](memory/README.md),
  and designs, decisions, and research in [docs](docs/README.md). Before
  non-trivial work or writing memory, search with `bin/knowledge search "term"`
  or `bin/knowledge query "question" --no-rerank`, then read results with
  `bin/knowledge get <path> -l 80`. Markdown sources are authoritative.
- If configured QMD fails, follow `~/AGENTS.md` for a failed knowledge search,
  repairing it as
  [search failures](docs/foundation/knowledge-search.md#search-failures)
  describes.
- Follow the [engineering policy](docs/foundation/engineering-policy.md):
  fewer dependencies, red-green tests for behavior changes, cohesive files and
  pages, checkout-isolated validation, and the latest stable toolchains.
- Run [checks](docs/foundation/engineering-policy.md#checks) by change:
  `bin/check --documents-only` for text, the relevant checks while editing
  code, and `bin/check --full` before merging or releasing production code
  unless an enforced CI gate runs it. Reuse passing results.
- Keep accepted decisions separate from proposals, and keep generated caches
  out of Git. Keep secrets out of public repositories only; a private one may
  commit them.
- Run `bin/setup` after cloning, `bin/doctor` to diagnose setup, and
  `bin/qmd-index` after uncommitted knowledge edits. Managed files listed in
  `.project-starter.json` change only through Project Starter or a recorded
  override with its reason.
<!-- project-starter:end -->

## Project

ARC Raiders item tracker and stash planner: Express 5, EJS, and SQLite.
`db/schema.sql` documents the tables and the integer category and rarity
enums, `db/database.js` holds the queries, and `lib/inventory.js` decides
whether holding crafted items or their materials takes less space.
`scripts/import-game-data.js` imports item data from the ARC Raiders Wiki and
arctracker.io into the database `ARCLAB_DB` names, else `db/arclab.db`; its
header covers sources and options.

Run the app with `npm start` at http://localhost:3000, and test the UI in
Safari.

Push every change, production code included, straight to `main` once its
checks pass; use a pull request only when it helps, such as to keep
concurrent work apart. The user chose this for this hobby app on December 9,
2026, over the home rule's pull requests for production code.

Production's database is canonical, and `db/arclab.db` is only the
development copy and seed; [deployment](docs/deployment.md) covers deploys
and the database.
