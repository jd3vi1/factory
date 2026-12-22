# Settings

`factory.config.json` sits at the top of the repository. Only `project.ticketPrefix` is required; `schema.json` describes every key. Commands are argument arrays, run without a shell, from the project's root.

| Key | Default | Meaning |
|---|---|---|
| `project.ticketPrefix`, `ticketDigits` | required, `3` | Ids look like `T-001` |
| `paths.tickets`, `board`, `guide`, `runs` | `docs/tickets`, `<tickets>/BOARD.md`, `AGENTS.md`, `.cache/ticket-runs` | Where things live. `runs` holds logs and `status.json` |
| `paths.log`, `logArchive`, `log` | none | A release log: the runner opens an entry, the agent fills it in |
| `tickets.statuses`, `types`, `priorities` | five statuses, `feature bug chore`, `P1 P2 P3` | The words tickets use |
| `git.main`, `remote`, `tag` | `main`, `origin`, `v{version}` | |
| `git.mode`, `push` | `local`, `true` | `merge` merges, tags and pushes; `pr` pushes the branch and opens a pull request; `local` commits and stops |
| `version.source` | `none` | `package.json`, `pyproject.toml`, `Cargo.toml` or `VERSION`. Each release bumps the patch |
| `install` | none | Installs dependencies in a new batch worktree |
| `commands.tickets`, `run`, `verify` | `factory`, `factory run`, `factory verify` | What messages and prompts tell people to type |
| `gate` | `[]` | Steps `{ name, run, report?, reportFile?, rerunTimeouts? }`. A run needs at least one |
| `quickCheck` | `[]` | Steps `{ name, run }` run before the gate |
| `verify.commands`, `logPrefix`, `summaryPattern` | none | The focused checks behind `factory verify <kind>` |
| `ports.reserved`, `probe` | none | Ports never to touch, and ports `factory ports` checks |
| `designs` | none | `{ folder, command }`: skip a ticket whose design export is missing |
| `agents.default`, `maxMinutes`, `idleMinutes` | `claude`, `45`, `10` | Which agent, and when to stop one |
| `agents.claudeTools`, `codexClientName` | a lean tool set, `factory_runner` | |
| `budget` | none | `{ perRun, perTicket, unit, assume }`. `unit` is `usd` (default) or `credits`; costs in different units are never added together. See [unattended.md](unattended.md) |
| `afterRelease` | `[]` | Steps `{ name, run }`: slow checks on main after a release, never part of the gate. A new failure files a bug ticket |
| `release.requireCriteria` | `true` | Refuse to release with an unchecked criterion |
| `prompt.rules` | built in | Paragraphs that open every prompt. `{ticketId}`, `{guide}`, `{version}`, `{logPath}`, `{reservedPorts}`, `{tickets}`, `{run}`, `{verify}` and `{port:<name>}` are filled in |

Not available yet: `release.when: "after-merge"`, `protected` other than the default (and the default is not enforced), `review` and `plan.approval` stop a run with a message. `ports.perRun` is ignored with a warning.

Test reports: `vitest-json` adds its own flags; `junit` adds a flag to pytest and otherwise reads `reportFile`; `plain` (the default) uses the exit status. `rerunTimeouts` runs the files that only timed out once more.
