# Factory: agent guide

A ticket board and queue runner for coding agents. Tickets are JSON files in the repo. `factory run` gives one ticket at a time to an agent CLI, checks the result with the project's own gate, and releases it.

## Rules

1. **Works in any project.** No language, package manager, test runner, remote host or path is assumed. It comes from `factory.config.json` or detection. Git is the only hard requirement besides Node 22; `gh`, a remote and network access are optional.
2. **Public repo.** No names, emails, private project names, absolute home paths or real ticket text from other projects, in code, tests, docs or commit messages. Test fixtures use the prefix `T` and invented titles.
3. **Tests never call a real agent, `gh` or the network.** Whole runs use the stub provider and a temp Git repo with a bare remote (`tests/helpers/`).
4. **Safe Git.** Never `git stash`, never force-push, never discard uncommitted work. Before stopping, leave the checkout as it was found and say what a person has to do.
5. **Small modules.** Each runner stage is its own file taking a context argument. No config is read at import time.
6. **Off means unchanged.** Every new station is a setting, with a test that the default behaviour stays the same.
7. **Errors say what to do next**, with the exact command, using the project's own command names.
8. **Docs with the change.** A new command, flag or setting is in the CLI spec, `schema.json` and `docs/` in the same commit.
9. **One core, two faces.** What the CLI can do the board can do, and the other way round. Rules, state and caching live in core modules; `src/ui` and `src/cli` only parse input and present output.

Check: `npm run check` (typecheck, lint, tests, build).
