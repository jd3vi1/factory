# Running tickets in parallel

`factory run --parallel <n>` takes an epic, a list of tickets or the whole queue and runs up to `n` at once. Each ticket gets a worktree under `.claude/worktrees/`, its own runner process (output prefixed with the id) and one `install` run when the worktree is new.

```sh
factory run --parallel 3
factory run T-004 T-007 T-009 --parallel 2 --budget 10
```

## When to use it

It helps when the open tickets touch different parts of the project and the time goes into the agent and the gate. Stay with a plain `factory run` when tickets edit the same files (each conflict costs a rerun), when the gate needs something there is only one of (a database, a device), or when the account is close to its usage limit.

When two tickets name the same source file in `startHere`, the later one waits for the first to finish, so list the files a ticket will edit. It also waits for tickets of other runs, started from the board or another terminal, and for files those have changed so far without naming them. `factory status` and the board say what a ticket waits for, and it starts by itself. This applies in `merge` mode, to runs with `--parallel` and from the board.

A ticket waits until what it `dependsOn` is in main. In `pr` and `local` mode that means you have merged it, so the dependent is reported as not run. It does not combine with `--unattended`, `--worktree` or `--once`. With one named ticket it takes `--handoff`: `factory run T-004 --parallel 1 --handoff codex`.

## Ports

With `ports.perRun`, worktrees get ranges of `size` ports from `base` up, skipping any that holds a reserved or probe port. The agent, `quickCheck` and `gate` see `FACTORY_PORT_BASE` and `FACTORY_PORT_<NAME>` for each name in `ports.probe` (the first name gets the base, the next base+1, and so on), and the prompt states them. Your commands have to read these to use them.

```json
{ "ports": { "probe": { "web": 3000 }, "perRun": { "base": 4100, "size": 10 } } }
```

## Merge order

Tickets land in the order they finish, not the order they started. Releases take turns. When main moved while a ticket was built, its branch is rebased and the gate runs again before the merge.

You can edit tickets on main while others run. The edits are committed before the next merge, and when nothing else changed on main the gate is not run again (`release.gateAfterTicketEdits` runs it anyway). Uncommitted changes to other files on main still stop the merge, and are left alone.

With releases made during the run, each gets the next version as it lands. With `release.when: "after-merge"` (needed for `pr` and `local` mode, so that branches do not take the same version) nothing is released until `factory release`, which follows the order of arrival in main.

## Conflicts

By default a ticket whose branch conflicts with main waits for a person. With `git.conflictRounds` from 1 to 3, a run gives the conflict to the ticket's agent instead, that many times at most:

```json
{ "git": { "conflictRounds": 2 } }
```

The branch's work is put on the newer main with conflict markers, and the agent settles them. Then the gate runs, and the review where there is one, as for any other work. A ticket is not released while a changed file holds conflict markers. The same happens when a stopped ticket is run again and main has moved on. Each round is an agent run, so it uses your allowance and counts against the budget. It needs Git 2.38 or newer; with an older one conflicts wait for a person.

The branch as it was before is kept until the ticket is merged: `git for-each-ref refs/factory/before-conflict` lists it.

## When something goes wrong

- **Conflict (see [above](#conflicts)) or failed gate:** the ticket goes back to in progress on its branch and keeps its worktree. The others go on.
- **Usage limit:** no more tickets start on that agent until the reset; tickets on other agents still do. With `--wait`, a running ticket waits the limit out. With `agents.limits.handoff`, the ticket goes to the next agent in that list instead, with its work, and so do the tickets after it that were meant for the agent that is out.
- **Budget:** all tickets share the one `--budget`. A ticket it cannot cover is stopped before its agent runs.
- **Ctrl-C:** every child stops and keeps its work. The exit status is 130.
- **`factory stop <id>`:** stops one ticket from any terminal, and the others go on. A ticket that still waits for another has nothing to stop yet. During the checks it stops before anything is merged; a run that had finished by then is said to have finished.
- **Resuming:** run the ticket again with `--parallel`. `factory doctor` lists worktrees left this way.

The summary at the end says where each ticket is. One that asked a question is shown as `needs you`, and what depends on it waits: answer it (`factory answer <id> "<text>"`) and run the command again. One that stopped for your approval is named by `factory next` and on the board: approve it (`factory approve <id>`) and run it again. The exit status is 0 only when every ticket was finished (or had nothing to do), 2 when the only thing missing is a person's answer or an agent's usage, 3 when the budget stopped a ticket, and 1 otherwise.
