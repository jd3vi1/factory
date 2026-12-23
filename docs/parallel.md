# Running tickets in parallel

`factory run --parallel <n>` takes an epic, a list of tickets or the whole queue and runs up to `n` at once. Each ticket gets a worktree under `.claude/worktrees/`, its own runner process (output prefixed with the id) and one `install` run when the worktree is new.

```sh
factory run --parallel 3
factory run T-004 T-007 T-009 --parallel 2 --budget 10
```

## When to use it

It helps when the open tickets touch different parts of the project and the time goes into the agent and the gate. Stay with a plain `factory run` when tickets edit the same files (each conflict costs a rerun), when the gate needs something there is only one of (a database, a device), or when the account is close to its usage limit.

When two tickets name the same source file in `startHere`, the later one waits for the first to finish, so list the files a ticket will edit. This applies in `merge` mode.

A ticket waits until what it `dependsOn` is in main. In `pr` and `local` mode that means you have merged it, so the dependent is reported as not run. It does not combine with `--unattended`, `--worktree` or `--once`. With one named ticket it takes `--handoff`: `factory run T-004 --parallel 1 --handoff codex`.

## Ports

With `ports.perRun`, worktrees get ranges of `size` ports from `base` up, skipping any that holds a reserved or probe port. The agent, `quickCheck` and `gate` see `FACTORY_PORT_BASE` and `FACTORY_PORT_<NAME>` for each name in `ports.probe` (the first name gets the base, the next base+1, and so on), and the prompt states them. Your commands have to read these to use them.

```json
{ "ports": { "probe": { "web": 3000 }, "perRun": { "base": 4100, "size": 10 } } }
```

## Merge order

Tickets land in the order they finish, not the order they started. Releases take turns. When main moved while a ticket was built, its branch is rebased and the gate runs again before the merge.

With releases made during the run, each gets the next version as it lands. With `release.when: "after-merge"` (needed for `pr` and `local` mode, so that branches do not take the same version) nothing is released until `factory release`, which follows the order of arrival in main.

## When something goes wrong

- **Conflict or failed gate:** the ticket goes back to in progress on its branch and keeps its worktree. The others go on.
- **Usage limit:** no more tickets start on that agent until the reset; tickets on other agents still do. With `--wait`, a running ticket waits the limit out. With `agents.limits.handoff`, the ticket goes to the next agent in that list instead, with its work, and so do the tickets after it that were meant for the agent that is out.
- **Budget:** all tickets share the one `--budget`. A ticket it cannot cover is stopped before its agent runs.
- **Ctrl-C:** every child stops and keeps its work. The exit status is 130.
- **Resuming:** run the ticket again with `--parallel`. `factory doctor` lists worktrees left this way.

The summary at the end says where each ticket is. One that asked a question is shown as `needs you`, and what depends on it waits: answer it (`factory answer <id> "<text>"`) and run the command again. The exit status is 0 only when every ticket was finished (or had nothing to do), 2 when the only thing missing is a person's answer or an agent's usage, 3 when the budget stopped a ticket, and 1 otherwise.
