# Installing

The package is not on npm yet, so it installs from GitHub. It needs Node 22 or later and Git. A project does not have to use Node itself.

## Ask an agent

Give a coding agent this sentence, from inside the project:

> Install the factory in this repo: run `npx --yes github:jd3vi1/factory init --yes --json`, follow the `next` steps in its output, fix whatever `factory doctor` reports, then show me `factory next`.

## By hand

```sh
npx --yes github:jd3vi1/factory init --dry-run   # see the plan
npx --yes github:jd3vi1/factory init
```

Then follow the printed next steps: add the package (a dev dependency in a Node project, a global install elsewhere), run `factory doctor --fix`, review and commit the new files, and run `factory run --once`.

| Flag | Does |
|---|---|
| `--yes` | For unattended use. `init` never asks a question |
| `--json` | Print the report as `{ created, changed, skipped, warnings, next }` |
| `--dry-run` | Report what would happen and write nothing |
| `--prefix <text>` | Ticket id prefix. By default 2 to 4 capitals from the folder name |
| `--log [file]` | Keep a release log, by default `docs/LOG.md` |
| `--adopt [folder]` | Import Markdown tickets: the heading becomes the title, checkboxes become criteria. The originals stay, and anything that did not map is listed in `warnings` |

## What it looks at

`init` reads files and asks Git; it runs none of the project's code. From lockfiles, scripts and tool config it works out the package manager, the typecheck, lint, build and test commands, the version file, the main branch, the remote and the dev server ports. It knows Node, Python (uv, Poetry, pip), Cargo and Go. A script the project defines is preferred over a guessed command.

Read `gate` in the config it writes: that list decides whether an agent's work is accepted. With nothing to run, the gate is `git diff --check`, which passes almost anything.

## What it writes

It only adds. A file it did not create is never replaced, and a second run changes nothing.

| Path | What |
|---|---|
| `factory.config.json` | Only the settings that differ from the defaults. Left alone when it exists |
| `docs/tickets/README.md` | The ticket format and commands, between factory markers |
| `docs/tickets/<PREFIX>-001-…json` | An example ticket, only when there are no tickets |
| `AGENTS.md` | A block between `<!-- factory:start v1 -->` and `<!-- factory:end -->`, appended to an existing guide |
| `CLAUDE.md` | A link to `AGENTS.md` (a one-line pointer where links fail), only when there is none |
| `.gitignore` | `.cache/ticket-runs/` and `.worktrees/` |
| `package.json` | Node only: the `tickets`, `tickets:run` and `verify:focused` scripts, where those names are free |
| the release log | Only with `--log` |

A new install never merges into the main branch: `git.mode` is `pr` when there is a GitHub remote and the `gh` CLI, and `local` otherwise.

## Updating

After installing a newer version, `factory upgrade` rewrites what is between the markers in `AGENTS.md` and the tickets README. Text outside them is never touched.

## Undoing it

Before committing, `git status` lists everything `init` did. To remove it:

1. Delete `factory.config.json`, and `docs/tickets/` unless you want to keep the tickets.
2. In `AGENTS.md`, delete the lines from `<!-- factory:start v1 -->` to `<!-- factory:end -->`. Delete the file if nothing else is left.
3. Delete `CLAUDE.md` if `init` created it.
4. Remove the two `.gitignore` lines, the three scripts and the package (`npm uninstall` or your package manager's equivalent).
5. Delete `.cache/ticket-runs/` and any leftover worktrees (`git worktree list`).
