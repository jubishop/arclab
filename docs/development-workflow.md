---
status: current
---

# Development workflow

This page records this project's own commands and integrations. Shared rules
are in the [foundation pages](foundation/README.md).

## Setup

```sh
bin/setup
bin/doctor
bin/check --full
```

Setup needs Git, Python 3, and QMD, plus direnv when the project has an
`.envrc`, and checks also need ShellCheck; see
[required tools](foundation/knowledge-search.md#required-tools).
`bin/setup` then runs an executable `bin/setup-application`, when present, for
application dependencies such as `npm ci`; a new worktree runs it too.
Create `.envrc` only when the project needs environment settings, and review
it before running `direnv allow`; search does not need it.

## Checks

Follow the [check schedule](foundation/engineering-policy.md#checks).
`bin/check --full` also runs `bin/check-application`: the Node version check,
the `node:test` tests in `tests/`, which run the app against a temporary copy
of `db/arclab.db`, a syntax check of every script, and ShellCheck. CI runs
`bin/check --full` with the newest Node LTS. `bin/setup-application` runs
`npm ci`.

## Runtime and toolchain versions

The application needs Node 24 or later, declared in `package.json`'s
`engines`, for `node:sqlite`; use the newest LTS. Production runs the VPS's
shared latest-LTS runtime.

## Deployment

Pushes don't deploy; run `bin/deploy origin/main` after a change that affects
behavior, as [deployment](deployment.md) describes.

## Project Starter

`.project-starter.json` records the installed Project Starter release and the
hashes of its managed files. Update them with Project Starter's `bin/sync`,
and record any intentional local change as an override with its reason.
