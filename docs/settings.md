# Settings

`factory.config.json` sits at the top of the repository. Only `project.ticketPrefix` is required; `schema.json` describes every key. Commands are argument arrays, run without a shell, from the project's root.

`factory settings` lists the ones that change often, with their values. `factory settings <key>` explains one, `factory settings <key> <value>` changes it, and `--default` puts it back. A change is checked first and then committed by itself, as on the board. A list takes several values, and commands are quoted one by one: `factory settings gate "lint: npm run lint" "test: npm test"`. Change the others in the file.

| Key | Default | Meaning |
|---|---|---|
| `project.ticketPrefix`, `ticketDigits` | required, `3` | Ids look like `T-001` |
| `paths.tickets`, `board`, `guide`, `runs` | `docs/tickets`, `<tickets>/BOARD.md`, `AGENTS.md`, `.cache/ticket-runs` | Where things live. `runs` holds logs and `status.json` |
| `paths.log`, `logArchive`, `log` | none | A release log: the runner opens an entry, the agent fills it in |
| `tickets.statuses`, `types`, `priorities` | six statuses, `feature bug chore`, `P1 P2 P3` | The words tickets use. `needsHuman` (`needs-human`, "Needs you") may be left out |
| `git.main`, `remote`, `tag` | `main`, `origin`, `v{version}` | |
| `git.mode`, `push` | `local`, `true` | `merge` merges, tags and pushes; `pr` pushes the branch and opens a pull request; `local` commits and stops |
| `version.source` | `none` | `package.json`, `pyproject.toml`, `Cargo.toml` or `VERSION`. Each release bumps the patch |
| `install` | none | Installs dependencies in a new batch worktree |
| `commands.tickets`, `run`, `verify` | `factory`, `factory run`, `factory verify` | What messages and prompts tell people to type |
| `gate` | `[]` | Steps `{ name, run, report?, reportFile?, rerunTimeouts? }`. A run needs at least one |
| `quickCheck` | `[]` | Steps `{ name, run }` run before the gate, and named in the prompt for the agent to run. A gate step with the same `run` is skipped when the quick check passed it and no file has changed since it started. `init` suggests the detected typecheck and lint, and with Vitest the [tests your changes can affect](#tests-for-the-changed-files) |
| `plainWords` | `false` | Agents also write what a ticket is for, what to look at and what the choices are in everyday words. See [Everyday words](#everyday-words) |
| `quickCheckRetries` | `1` | Agent reruns after a failed quick check, apart from `--retries` |
| `verify.commands`, `logPrefix`, `summaryPattern` | none | The focused checks behind `factory verify <kind>` |
| `ports.reserved`, `probe` | none | Ports never to touch, and ports `factory ports` checks |
| `ports.perRun` | none | `{ base, size }`: each worktree of `--parallel` or `--worktree` gets its own range ([parallel.md](parallel.md#ports)) |
| `designs.folder`, `command` | none | Where designs are kept, a folder each, and how a person exports one. A ticket whose design is missing is skipped until it is drawn: see [designs.md](designs.md) |
| `designs.check` | none | Steps that replace the gate on a design ticket, such as drawing its pictures: `[{ "name": "pictures", "run": ["npm", "run", "designs", "{name}"] }]`. `{name}` is the design's folder name, `{folder}` its path |
| `designs.agent` | none | Who draws, such as `claude/opus/high`. Left out, whoever the ticket recommends |
| `agents.default`, `maxMinutes`, `idleMinutes` | `claude`, `45`, `10` | Which agent (`claude`, `codex`, `agy` or `opencode`), and when to stop one |
| `agents.through` | `direct` for each | `{ claude, codex, agy }`, each `direct` (its own CLI) or `opencode`. See [OpenCode](#opencode) |
| `agents.opencode.live`, `port`, `url` | `false`, `4799`, none | Run through one OpenCode server for the project, which can be watched, typed to and answered ([ui.md](ui.md#live-view-and-questions)). `port` is that server's. `url` is the address a browser uses to reach it from another device |
| `agents.opencode.questionMinutes` | `30` | How long a question holds a live run before it goes on the ticket |
| `agents.opencode.maxRetryWaitMinutes` | `5` | Stop a run when OpenCode would wait longer than this to try the model again |
| `agents.models` | unset | `{ "claude": { "opus": "<model id>" }, "codex": {}, "agy": {}, "opencode": {} }`: aliases added to an agent's own, or pointed at another id, so a new model needs no factory release. An alias given a different id loses its built-in price, so a budget counts its estimate. A ticket's `recommended.model` may also be a full model id (one with a hyphen) without an alias |
| `agents.claudeTools`, `codexClientName` | a lean tool set, `factory_runner` | |
| `runner.keepAwake` | `true` | Hold a wake lock while `factory run` works (`caffeinate` on macOS, `systemd-inhibit` on Linux, nothing elsewhere). Closing the lid still sleeps the machine; time slept is left out of the time limits and durations |
| `agents.claude.promptCacheTtl`, `autoCompactTokens` | unset | Passed to Claude Code as `CLAUDE_CODE_PROMPT_CACHE_TTL` (`5m` or `1h`) and `CLAUDE_CODE_AUTO_COMPACT_WINDOW` (100000 or more). Worth a trial, not proven: in the runs looked at, 65% of re-read context was on calls above 100K tokens, and one-hour cache writes were about a third of Opus cost. A shorter cache costs more after a pause longer than it |
| `agents.limits.stopAt`, `warnAt` | `95`, `60` | Before a launch: do not start once a usage window is this full, and warn from `warnAt`. Codex's windows are read live; Claude's come from recent runs, until their reset. Above 100 never holds back |
| `agents.limits.wait` | `false` | When out of usage, wait for the reset and carry on, instead of stopping with the time and commands. `factory run --wait` does the same. A limit stop does not use up a retry, is recorded as `Usage limit` and exits 2. In a list, a `--worktree` batch or an unattended run, that agent's other tickets are skipped and the rest go on |
| `agents.limits.handoff` | `[]` | Agents that take over, in this order, when one runs out of usage, such as `["codex", "claude"]`. For runs with `--parallel` and from the board. The next one that is installed and not out itself gets the branch with its work, and runs with its own default model. With `wait` on, the run waits instead |
| `budget` | none | `{ perRun, perTicket, unit, assume }`. `unit` is `usd` (default) or `credits`; costs in different units are never added together. See [unattended.md](unattended.md) |
| `merge.before`, `after` | `[]` | Steps `{ name, run }` around `factory merge`: on the branch, and on the merged main. See [Steps around a merge](#steps-around-a-merge) |
| `afterRelease` | `[]` | Steps `{ name, run }`: slow checks on main after a release, never part of the gate. A new failure files a bug ticket |
| `notify.on` | `["limit"]` | What `factory ui` tells you about while it is up: `limit`, `question`, `review`, `checks`, `stopped`, `waiting`, `created`, `started`, `finished`, `moved`. See [notices](ui.md#notices) |
| `notify.run` | none | A command run for each notice. See [notices](ui.md#notices) |
| `release.requireCriteria` | `true` | Refuse to release with an unchecked criterion |
| `protected` | the runner's config, CI workflows, test, lint and typecheck settings, `package.json` scripts | Globs (or `<glob>#<key-glob>` for keys of a JSON file) a run may not change and release by itself; `[]` turns it off |
| `release.when` | `in-run` | `after-merge`: a run bumps, logs and tags nothing; `factory release` does, once the work is in main (below) |
| `git.conflictRounds` | `0` | How often a run gives its conflicts with a newer main back to the agent (0 to 3) before a person has to settle them. See [parallel.md](parallel.md#conflicts) |
| `release.gateAfterTicketEdits` | `false` | Run the gate again before a merge even when only ticket files changed on main meanwhile. Turn it on when your gate reads the ticket files |
| `release.lockWaitMinutes` | `60` | How long a run or `factory release` waits for another release before giving up |
| `prompt.rules` | built in | Paragraphs that open every prompt. `{ticketId}`, `{guide}`, `{version}`, `{logPath}`, `{reservedPorts}`, `{tickets}`, `{run}`, `{verify}` and `{port:<name>}` are filled in |

Test reports: `vitest-json` adds its own flags; `junit` adds a flag to pytest and otherwise reads `reportFile`; `plain` (the default) uses the exit status. `rerunTimeouts` runs the files that only timed out once more.

## Releasing after the merge

With releases made during the run, two branches that are not merged yet both take the next version. In `pr` and `local` mode set `release.when` to `after-merge` (`init` does, when there is a version source; `doctor` recommends it):

- A run leaves the version, the log, the tags and the board alone. It writes what it built and checked into the ticket (`logText`), marks it `unreleased`, and puts the same text in the pull request.
- After merging (merge commit, squash or rebase), run `factory release`. For every ticket that is finished in main and not released, oldest arrival first, it bumps the patch version, writes the log entry, closes the ticket with the version, commits and tags. With no version source or log it only closes tickets. Running it again changes nothing. The `afterRelease` checks run when it released something.
- It pushes main and the tags only when `git.push` is `true` and `git.mode` is `merge` or `pr`. A protected main will refuse that push; the message gives the command to retry. `local` mode never pushes.

## Steps around a merge

For a project with its own way to make a version. `factory merge`, and **Merge** on the board, run them; both lists are empty by default.

```json
"merge": {
  "before": [{ "name": "version", "run": ["npm", "run", "release"] }],
  "after": [{ "name": "tag", "run": ["npm", "run", "release:tag"] }]
}
```

- **`before`** runs on the ticket's branch once main is in it, after `install`. What the steps change is committed there, pushed when there is a pull request, and merged with the ticket. For a pull request, main is merged into its branch first, and when more than tickets changed the gate runs again. A conflict, a failed gate or a failed step stops the merge and leaves the branch as it was.
- **`after`** runs on the merged main, as the remote has it when it was a pull request, in a detached worktree of its own, after `install`. When a step fails the merge stands, and the message lists the commands left to run by hand.
- Write steps that are safe to run twice: when the Git host refuses a merge, the next try runs `before` again.
- `FACTORY_MERGE` holds the ticket's id while they run.
- They need `git.mode` `pr` or `local`. With `merge` a run merges by itself and would skip them, so that is refused. A merge made on the Git host's own page skips them too.

## Running tickets side by side

`factory run --parallel <n>` and `ports.perRun` are described in [parallel.md](parallel.md).

## Locks

Separately started runs, in one checkout or in several worktrees of a repository, share lock files in `factory/locks/` under the Git common directory. One run a checkout, one run a ticket, one release at a time. A lock left by a process that is gone is taken over; one written on another computer is not judged, so delete it by hand if that run is gone.

## Protected paths

A run whose changes against main (committed or not, renames and deletions included) touch a `protected` path does not release by itself. In `merge` mode the branch is pushed as a pull request when a remote and `gh` exist, and otherwise stays committed for a person to merge; in `pr` and `local` mode the paths are only named, in the message, the ticket note and the pull request. The default is `factory.config.json`, `.github/workflows/**`, vitest, jest, playwright, pytest.ini, eslint, ruff and tsconfig settings at any depth, and `**/package.json#{scripts,jest,eslintConfig}`. In a glob `**` crosses folders, `*` does not, and a pattern without a slash matches at the top only. The runner reads `protected` from main, and its own version bump, log and ticket files never count.

An entry `<glob>#<key-glob>` guards only the matching top-level keys of a JSON file. It counts when such a key is added, removed or given another value (the order of object keys does not matter), so a dependency-only or version-only change to `package.json` releases as usual. It is named as `package.json#scripts`. A file that is not valid JSON on either side counts, because it cannot be judged, so use this form for plain JSON only (not for TOML, YAML or JSON with comments). A list of your own replaces the default: repeat the entries you want to keep.

This is a guard, not a sandbox. It sees the files listed and nothing they call: scripts the gate runs that live in other files (such as `check.mjs`, a `Makefile` or `pyproject.toml`) need adding to `protected` by you.

A ticket that must change one lists it in `allows`, in either form: `package.json` allows the whole file, `package.json#scripts` only that key. Only a person writes it, on main: the runner reads it from there and puts back anything a run changed.

A run that deletes test files (`*.test.*`, `*.spec.*`, `test_*.py`, `*_test.py`, `*_test.go`, or anything under `tests/`, `test/` or `__tests__/`; a move to another test path is not a deletion) releases as it otherwise would, and names them in the message, the ticket note and the pull request.

A run that adds, removes or rewords a ticket's criteria is sent back to the agent until they read as they do on main.

## Tests for the changed files

In a `quickCheck` step, the word `{changed}` stands for the files the ticket changed and that still exist, committed or not. `maxSeconds` stops a step that takes too long. With Vitest:

```json
{ "name": "changed-tests", "run": ["npx", "vitest", "related", "--run", "--passWithNoTests", "{changed}"], "maxSeconds": 60 }
```

A broken test then goes back to the agent within a minute, without waiting for the whole gate. The gate still runs every test before a release. With Jest, use `npx jest --findRelatedTests --passWithNoTests {changed}`.

- The runner's own edits (the version, its lock file, the log and the ticket) are not in `{changed}`. That is why this is better than `vitest --changed`, which runs every test when `package.json` has a new version.
- A change to a file that much of the project uses can affect most tests. At `maxSeconds` the step is stopped, counts as neither passed nor failed, and the gate goes on.
- With nothing to name, the step is left out. The agent is not told to run it, because it already runs focused checks.

## Waiting for a person

An agent that returns blocked with a `question` moves its ticket to `needs-human`, keeps its work on the branch and lets the queue go on. `factory next` and `list` show the question (`next` also names what waits for your approval or a merge); `factory answer <id> "<text>"` makes the ticket ready, and the next prompt has the question and the answer. The ticket does not run again until then. A blocked result without a question stops the run as before.

When only the owner's approval is open and the question asks for it, `factory approve <id>` answers it too, and `factory changes <id> "<text>"` sends the ticket back. A plain yes as the answer ("Looks good", "Approved") is that approval; any other words go to the agent, which asks again.

A question that offers a choice ("Which design do you approve: A, B or C?") needs its name, so it is answered, never approved: `factory answer <id> "B, with a smaller sun"`. `factory approve` and a plain yes are refused there and say so. The same holds for a criterion such as "The owner approves one of the options": when the agent leaves the question out, the runner asks which one.

## Retries

After a failed quick check, gate or incomplete release, the runner continues the same agent session (`claude --resume`, `codex exec resume`) with only the failure, and starts a fresh one if that cannot start. Antigravity by its own CLI, and a run that hit its time cap or stalled, start fresh with the whole prompt. Sessions are kept on disk only when a retry is possible.

## OpenCode

An agent's name is what a ticket asks for; its route is how it runs. `opencode` is an agent of its own, for open models. It also is the other way to run the three agents that have a CLI:

```json
"agents": {
  "through": { "claude": "direct", "codex": "opencode", "agy": "direct" },
  "models": { "opencode": { "deep": "deepseek/deepseek-v4.1-flash" } }
}
```

Factory needs OpenCode 2.x (tried with 2.6.7); `factory doctor` says when it is missing or too old.

| Route | Before you switch |
|---|---|
| `claude` | Claude Code must stay installed. Its settings and hooks are skipped, and `claudeTools` does not apply. Anthropic's terms are unclear on using a plan this way; an API key avoids that but is paid per use |
| `codex` | Sign in to ChatGPT inside OpenCode first. Usage is still read by Codex. Not yet tried with a real account |
| `agy` | OpenCode needs a Google API key or an AI Ultra plan. With Ultra, Google may use prompts and code to improve its products |

On the board, **Settings** has each route, and **Use OpenCode for everything**, which fills all three and asks before saving.

A routed agent keeps its name, aliases, branches (`codex/T-001`) and usage readings, which still come from its own CLI where that is installed. Its attempts are recorded with `"route": "opencode"`. A saved run is read by the route it ran on, so changing the setting does not break a branch or its records. A run that is going keeps its route.

### Models

OpenCode's model ids hold slashes, so its effort follows a `#`, everywhere an agent is written (`--handoff`, `draft --agent`, `recommend`, `review.agent`): `opencode/flash`, `opencode/flash#high`, `opencode/deepseek/deepseek-v4.1-flash#high`. Efforts are `default`, `low`, `medium`, `high`, `xhigh` and `max`; a model may not have each of them. In a ticket's `recommended`, `agent` is `opencode`, `model` an alias or `<provider>/<model>`, and `effort` apart. To name another model, write it that way, or add an alias under `agents.models.opencode`; its provider has to be set up in OpenCode (`opencode`, then `/connect`).

Two free models are built in:

| Alias | Model |
|---|---|
| `flash` (the default) | `opencode/deepseek-v4.1-flash-free` |
| `hy4` | `opencode/hy4-flash-free` |

They need no account. They are free for a limited time, and your prompts and code are sent to their provider through opencode.ai; their providers say they keep nothing and do not train on it. Other free models (`opencode/...-free`, `opencode/big-pickle`) may keep or train on what they get, and `doctor` warns when an alias or a recommendation names one.

## Review

`review: { "enabled": true, "agent": "claude/opus", "maxRounds": 1 }`, off by default. After the gate passes, a fresh session of that agent reads the ticket, the diff against main, the gate's result and the list of changed images, never the builder's handoff, and approves or asks for changes. It works in a temporary copy of the checkout, so nothing it changes is kept; what it tried to change is reported. Changes go back to the builder and pass the quick check and gate again; after `maxRounds` the ticket goes to `needs-human` with the notes. A review that does not run stops the release. It counts against the budget, waits or stops on a usage limit and is on the ticket from launch, like a build attempt. An approval covers the ticket's own diff: a rebase onto a newer main that leaves the diff the same keeps it, and any other change is reviewed again before the release. Reviews are recorded with role `review`, so `usage` shows their cost apart and first-pass figures leave them out.

## Everyday words

`plainWords: true`, off by default. For a board that someone who does not program also uses, in its [simple view](ui.md#simple-and-detailed). A draft and a run then also fill `plain` in the ticket file: `title`, `about`, `check` (what to try or look at) and, with a question that has a few clear answers, `choices`. This adds a few lines to the prompt. Without it, the simple view shows the ticket's own title and text, and the question as it was asked.

## Plan approval

`plan: { "approval": true }`, off by default. A ticket's first run writes a short plan (files, checks, deliverable) into its notes without changing code, and the ticket waits in `needs-human`. `factory accept <id>`, or `factory answer <id> "<text>"` with what to change, lets the next run build from the plan.
