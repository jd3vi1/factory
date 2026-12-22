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
| `quickCheck` | `[]` | Steps `{ name, run }` run before the gate, and named in the prompt for the agent to run. A gate step with the same `run` is skipped when the quick check passed it and no file has changed since it started. `init` suggests the detected typecheck and lint |
| `verify.commands`, `logPrefix`, `summaryPattern` | none | The focused checks behind `factory verify <kind>` |
| `ports.reserved`, `probe` | none | Ports never to touch, and ports `factory ports` checks |
| `designs` | none | `{ folder, command }`: skip a ticket whose design export is missing |
| `agents.default`, `maxMinutes`, `idleMinutes` | `claude`, `45`, `10` | Which agent, and when to stop one |
| `agents.claudeTools`, `codexClientName` | a lean tool set, `factory_runner` | |
| `runner.keepAwake` | `true` | Hold a wake lock while `factory run` works (`caffeinate` on macOS, `systemd-inhibit` on Linux, nothing elsewhere). Closing the lid still sleeps the machine; time slept is left out of the time limits and durations |
| `agents.claude.promptCacheTtl`, `autoCompactTokens` | unset | Passed to Claude Code as `CLAUDE_CODE_PROMPT_CACHE_TTL` (`5m` or `1h`) and `CLAUDE_CODE_AUTO_COMPACT_WINDOW` (100000 or more). Worth a trial, not proven: in the runs looked at, 65% of re-read context was on calls above 100K tokens, and one-hour cache writes were about a third of Opus cost. A shorter cache costs more after a pause longer than it |
| `agents.limits.stopAt`, `warnAt` | `95`, `60` | Before a launch: do not start once a usage window is this full, and warn from `warnAt`. Codex's windows are read live; Claude's come from recent runs, until their reset. Above 100 never holds back |
| `agents.limits.wait` | `false` | When out of usage, wait for the reset and carry on, instead of stopping with the time and commands. `factory run --wait` does the same. A limit stop does not use up a retry, is recorded as `Usage limit` and exits 2. In a list, a `--worktree` batch or an unattended run, that agent's other tickets are skipped and the rest go on |
| `budget` | none | `{ perRun, perTicket, unit, assume }`. `unit` is `usd` (default) or `credits`; costs in different units are never added together. See [unattended.md](unattended.md) |
| `afterRelease` | `[]` | Steps `{ name, run }`: slow checks on main after a release, never part of the gate. A new failure files a bug ticket |
| `release.requireCriteria` | `true` | Refuse to release with an unchecked criterion |
| `prompt.rules` | built in | Paragraphs that open every prompt. `{ticketId}`, `{guide}`, `{version}`, `{logPath}`, `{reservedPorts}`, `{tickets}`, `{run}`, `{verify}` and `{port:<name>}` are filled in |

Not available yet: `release.when: "after-merge"`, `protected` other than the default (and the default is not enforced), `review` and `plan.approval` stop a run with a message. `ports.perRun` is ignored with a warning.

Test reports: `vitest-json` adds its own flags; `junit` adds a flag to pytest and otherwise reads `reportFile`; `plain` (the default) uses the exit status. `rerunTimeouts` runs the files that only timed out once more.
