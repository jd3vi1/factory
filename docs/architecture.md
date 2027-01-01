# Architecture

## Layout and owners of a concern

| Folder | Holds |
|---|---|
| `src/config/` | `schema.ts` (zod), `load.ts` (`findRoot(cwd)`, `loadConfig(root)`), `defaults.ts`. Nothing reads config at import time |
| `src/live/` | a run watched as it works; `view.ts` is what of it may be shown |
| `src/context.ts` | `Context`: `{ root, config, git, gitRaw, commands, log, providers, env }`, made once by the CLI and passed down |
| `src/git/` | branches and main sync, parking and rebasing, the batch worktree, `withSnapshotWorktree` for read-only agents; `heads.ts` (which branches there are and hold work, and many files at commits read with one process), `remembering.ts` (what Git answered, for one look or for as long as it cannot change), `prepared.ts` (the same asked ahead of a look, off the event loop) |
| `src/times.ts` | Times for people: local in the terminal, converted by the browser on the board |
| `src/runner-status/` | `status.json` and the `factory status` view; `all.ts` (the runs of every worktree) |
| `src/state/` | `state.ts` (all the board and the notices can show, read only), with `types.ts` and `words.ts`; `changes.ts` (what a ticket's branches change) |
| `src/settings/` | The settings a person changes often: their names, values and checks, and saving them |
| `src/refused.ts`, `src/open.ts` | `Refused`: what cannot be done as things stand, said the same way in both; opening a file with its app |
| `src/ui/` | `factory ui`: `server.ts` (local; changes need the printed key, and behind a proxy everything does), `views.ts` (the state in pieces: Today, the rows of the list, one ticket), `actions.ts` (what it may change on a ticket, through the commands' own code), `commands.ts` (what it starts or sends beyond that), `setup.ts` (settings, doctor, restart), `usage.ts` (cost), `jobs.ts` (commands it started), `kept.ts` (runs asked for in the simple view, tried again until an agent is at work), `update.ts` (a newer factory), `assets.ts` (the page's files, read at the start; scripts and styles are sent packed and without their whole-line comments, the font as it is), `files.ts` (review files and designs: their addresses and serving them), `key.ts` (the key kept for a proxied board); the page is `templates/ui/`: `core.js` is what every screen shares, and each other script is a screen, loaded when it is opened; `app.css` is what Today needs, `more.css` the rest, and `archivo.woff2` the font |
| `src/notify/` | `send.ts` (ntfy and `notify.run`), `limits.ts` (what changed in the agents' limits, watched by `factory ui`; what was told is kept in `factory-notified.json` in Git's folder), `events.ts` (the same for tickets: questions, reviews, failed checks and stopped runs, in `factory-notified-events.json`), `updates.ts` (tickets created, started, finished or moved, against `factory-notified-tickets.json`) |
| `src/tickets/` | store, schema, queue selection, board, views; `allowed.ts` (what may be done with a ticket as it stands), `edit.ts` (changing what it says), `viewable.ts` (which files can be looked at) |
| `src/runner/` | the stages `checkout`, `select`, `branch`, `prepare`, `build` (with `attempt`, `gate`, `design` and `gaps`), `publish`, and `run.ts` which only calls them; `batch`, `handoff`, `handover` (the same for a run that waits for a usage limit), `reload` |
| `src/gate/` | steps, `progress.ts` (how far they are) and `reporters/` |
| `src/release/` | `versionSources.ts`, `log.ts`, `modes.ts` (merge, pr, local), `after-merge.ts` (`factory release`), `merge-finished.ts` (`factory merge`), `pulls.ts` (where a finished branch is reviewed, kept in `factory-pulls.json` in Git's folder) |
| `src/lock/` | lock files under the Git common directory; `parallel.ts` in `src/runner/` runs tickets side by side |
| `src/runner/aside.ts` | `runAside`: one read-only session (review, plan) in a snapshot worktree, with the limit hold, budget and attempt record of a build |
| `src/runner/review.ts`, `approval.ts` | The review station, and `diffPrint`: the hash of the ticket's own diff that an approval covers |
| `src/runner/planning.ts`, `src/tickets/plan.ts` | The planning run, and what a plan means for a ticket (`needsPlan`, `acceptPlan`) |
| `src/tickets/proposals.ts`, `src/tickets/links.ts` | The tickets a plan proposes and their creation when it is approved; what kind of work a ticket is, what it is linked to and which piece of work it belongs to |
| `src/runner/human.ts`, `src/tickets/human.ts`, `records.ts` | `needs-human`: asking, setting the branch aside, answering, and reading tickets as their branches have them |
| `src/runner/conflict.ts` | `git.conflictRounds`: giving a branch's conflicts with main back to the agent, and the check for markers left behind |
| `src/runner/stop.ts` | Stopping a ticket's run, whoever started it: one interrupt to the process its lock names |
| `src/runner/waits.ts` | Which ticket of another run works on the same file, and the record that shows the wait |
| `src/runner/protected.ts` | Paths and JSON keys a run may not release by itself, read from main; `allows` |
| `src/runner/removed-tests.ts` | Names the test files a run deleted, without holding the release |
| `src/providers/` | one adapter per agent CLI, plus `stub` for tests |
| `src/init/`, `src/doctor/` | detection, scaffolding, managed blocks; invariants |
| `src/draft/` | `factory draft`: the prompt and the answer's shape; the agent works in a throwaway copy of the checkout |
| `src/import/` | `factory import github`: the `gh` read, and the pure mapping from an issue to a draft |
| `src/budget/`, `src/unattended/`, `src/verify-main/` | cost estimates and the session ledger; the unattended run and its summary; `afterRelease` checks |
| `src/usage/`, `src/verify/`, `src/cli/` | usage maths and views, and `agents.ts` (usage limits, kept for five minutes); focused checks and port probe; command specs, help, completion |
| `tests/helpers/` | `tempRepo()` (Git repo plus bare remote) and the stub provider |

The CLI and the board are two faces of one core: rules, state and caching live in core folders, never in `src/ui/` or `src/cli/`, which parse input and present output. `tests/one-core.test.ts` fails when the board gets an action that no command has.

## What is asked of Git

A Git process costs about 10 ms, so a look asks each thing once and reads branches together (`for-each-ref`, `cat-file --batch`), and the board asks ahead without holding up its server. Across looks only answers pinned to commit ids are kept: `show <id>:<path>`, `diff --name-only <id>...<id>` and `merge-base <id> <id>`, up to 32 MB, per project. They cannot change, so there is nothing to invalidate. Branch lists, worktrees, ticket files, run status and settings are read anew. Only functions that just read use what is remembered: one that commits, moves a branch or writes a record asks Git again. A `git replace` made while the board runs would change such an answer and is seen after a restart.

## What a run prints

While an agent works, each line has the time and one thing it did: what it says itself, the files it changed, the commands it ran, and how a command ended when it failed, took over 15 seconds or counted something, such as tests. Reading and searching are gathered into one line. `src/providers/activity.ts` makes these lines from the events each CLI prints, and `src/providers/shell.ts` reads shell commands for it.

```
16:04  Looked at src/basket.js, src/total.js and test/basket.test.js; searched for “addItem”
16:05  The basket is there already; only the total is missing.
16:05  Changed src/total.js
16:05  Running npm test
16:06    ✖ Failed after 1m 12s: Tests 1 failed | 11 passed
```

What looks like a password or token in a command is left out. The complete events are in the attempt's `.jsonl` file in the runs folder, as before. Antigravity's stream does not say which command it ran, so its runs show only a count. `factory status` shows what each agent is doing now.

Checks say which step they are at:

```
16:07  › 2 of 4: lint… (usually 1m, about 25% done)
```

The usual time is the median of the last five runs in which the step passed, from the tickets' own records. The share is an estimate from those times, whatever the tool, and is left out until every step has one.

## Interrupted runs, sleep and limits

| File | Holds |
|---|---|
| `src/runner/record.ts` | The attempt record: written as `Running` at launch, settled on every way out (result, Ctrl-C, exit, or the next start after a crash). `stopReason` says why; a missing field in an old record means unknown |
| `src/runner/sleep.ts` | The wake lock, and the meter that keeps time slept out of the gate's seconds (`providers/watch.ts` does the same for the agent's limits). Both read an injectable clock |
| `src/runner/limits.ts` | Holding back on a full usage window, waiting for a reset, `LimitError`. The last reading is kept in Git's folder (`factory-limits-<agent>.json`), shared by all worktrees |
| `src/runner/limited.ts` | Leaving a limited agent's tickets in a list, batch or unattended run. A run in the batch worktree reports its limit in the file named by `FACTORY_LIMIT_REPORT` |
| `src/runner/tree.ts` | Whether files changed since the quick check, so the gate can skip what it just ran |

A provider may add `fromTrace` (what a stopped run spent, from its saved stream), `readLimits`, `readUsage` (`account.ts`: limits only for showing), and `limit` in its output.

## Stations

The build stage (`build.ts`) is: agent, quick check, gate, then review. A failed check or a review's changes go back to the same session where the provider can resume it (`resumes`, `RunRequest.resume`). Retries, quick-check retries and review rounds each have their own limit. A station that needs a person calls `askHuman`, which throws `NeedsHuman`; `run.ts` sets the branch aside and goes on. `publishTicket` releases only what `approvalStands` for, and reviews again outside the release lock otherwise. A role other than the builder is on the attempt record (`role`), and first-pass figures read `builderRuns` only.

## Shared contracts

```ts
// src/gate/reporters/types.ts
export type TestFailure = { file: string; name: string; message: string };
export type ReporterRun = { args: string[]; reportPath?: string };           // extra args, and where the report lands
export interface Reporter {
  id: 'vitest-json' | 'junit' | 'plain';
  prepare(options: { reportPath: string; configuredReport?: string; command?: string[]; root?: string }): ReporterRun; // call before every run: it deletes the old report
  read(options: { reportPath?: string; log: string; root: string }): TestFailure[];
  isTimeout(failure: TestFailure): boolean;
  rerunArgs?(files: string[]): string[];                                      // absent: no focused rerun
}

// src/release/versionSources.ts
export interface VersionSource { read(contents: string): string; write(contents: string, version: string): string }
export function versionSourceFor(path: string): VersionSource;                // by file name; `none` is handled by the caller
export function nextPatch(version: string): string;
```

## Config beyond the original runner

| Key | Default | Meaning |
|---|---|---|
| `commands` | `{ "tickets": "factory", "run": "factory run", "verify": "factory verify" }` | What messages tell people to type |
| `install` | none | Argument array that installs dependencies in a new worktree |
| `paths.log`, `paths.logArchive`, `log` | absent | No log means no entry and no TODO check |
| `version.source` | `"none"` | Or a path: `package.json`, `pyproject.toml`, `Cargo.toml`, `VERSION` |
| `git.mode` | `"local"` | `merge` merges, tags and pushes; `pr` pushes the branch and opens a pull request; `local` commits and stops. `init` picks `pr` when a GitHub remote and `gh` exist |
| `git.push` | `true` | In merge mode, push when the remote exists |
| `quickCheck` | `[]` | Cheap commands run right after the agent, before the gate. `{changed}` stands for the changed files; `maxSeconds` stops a slow step |
| `ports` | absent | `reserved`, `probe` (any names), `perRun { base, size }` |
| `designs` | absent | `{ folder, command, check, agent }`: skip tickets whose design is missing, and have it drawn ([designs.md](designs.md)) |
| `agents.models` | absent | Model aliases by agent, added to the built-in ones or replacing them |
| `agents.idleMinutes` | `10` | Stop an agent that has produced no output for this long |
| `release.requireCriteria` | `true` | Refuse to release with an unchecked criterion |
| `release.when` | `"in-run"` | Or `after-merge` |
| `protected` | config file | Globs (and `#` key globs) a run may not change and release by itself |
| `review`, `plan` | off | Optional stations |
