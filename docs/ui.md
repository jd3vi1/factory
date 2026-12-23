# The board in a browser

```sh
factory ui              # prints the address; Ctrl-C stops it
factory ui --open       # and opens it
factory ui --port 5050
factory ui --read-only  # look, change nothing
```

The port is 4747, or a free one when that is taken. With `--port`, a taken port is an error.

## What it shows

- **Needs you:** questions, approvals, finished branches to merge and drafts to read.
- **Runs:** what is running in this checkout and its worktrees, what died, and what was started from the page.
- **Agents:** for each installed agent, how full its usage windows are, when they reset, and whether it is ready, filling up (`agents.limits.warnAt`), nearly out (`stopAt`) or out. This is asked of the agents' own CLIs, without a model request, at most every five minutes or on Refresh. When a CLI does not answer, its last run's reading is shown and dated.
- **The board:** a column per status. Finished ones open on request. A ticket being run sits in the in-progress column with its phase.
- **A ticket:** what, criteria, dependencies, attempts and cost, notes, and the files its branch changes against main with their diffs. Only committed changes are listed.

Recorded cost and agent time are at the top; costs in different units are listed apart. The page refreshes every few seconds while its tab is visible. A ticket file that does not parse is named at the top until it is fixed. `/` jumps to the filter.

## What it can do

| Action | Same as |
|---|---|
| Answer, approve a plan, accept a draft | `factory answer`, `accept` |
| Approve, ask for changes | `factory approve`, `changes` |
| New ticket, edit | `factory new`, and editing the ticket's file |
| Move (also by dragging a card), agent, note | `factory move`, `recommend`, `note` |
| Run a ticket or the queue, with an optional budget | `factory run <id> --parallel 1`, `factory run --parallel <n>` |

It offers only what fits the ticket now. A ticket that is being run cannot be changed, and one with work on a branch keeps its criteria and agent. An edit is refused when the file changed after you opened it. Merging is left to you.

A run works in a worktree, so your checkout is not switched; ticket edits on main are committed first, as with any parallel run. **With `git.mode` set to `merge`, a run started here merges into main by itself**, and the page says so before it starts. Stop does what Ctrl-C does: the work is kept. A run goes on when you close the page or stop `factory ui`, but only the `factory ui` that started it can stop it from the page. Output is kept in `ui/` in the runs folder.

## Who can use it

It listens on `127.0.0.1` only, refuses any other host name and loads nothing from the network itself (the agents' CLIs ask their own services for the limits). The address it prints ends in a key, new each time, that is needed to change anything: a run starts an agent with a shell, and other sites and other users of the computer must not be able to do that. Opened without the key, the page only shows the board, so anyone with an account on the computer can read it while it runs. Do not share the full address.
