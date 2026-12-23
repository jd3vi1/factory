<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/images/logo-dark.svg">
    <img src=".github/images/logo-light.svg" alt="factory" width="438">
  </picture>
</h1>

A ticket board and queue runner for coding agents. Tickets are JSON files in your repository, and `factory run` gives them one at a time to an agent, checks the result with your own tests and releases it.

<img src=".github/images/board.png" alt="The board in a browser: a question to answer, work to review and a run that stopped, each with its first step" width="100%">

<p>
  <img src=".github/images/phone-today.png" alt="Today on a phone: what needs you, most urgent first" width="32%">
  <img src=".github/images/phone-review.png" alt="Reviewing a file on a phone, with Approve and Ask for changes" width="32%">
  <img src=".github/images/phone-run.png" alt="Watching a run on a phone, with Hand over and Stop" width="32%">
</p>

The [board](docs/ui.md) (`factory ui`) does everything the commands do, also from a phone. These pictures are of an invented shop: `npm run example` in a clone shows it.

## Quick start

It needs Node 22, Git and an agent CLI. From inside your project:

```sh
npx --yes @jd3vi1/factory init
```

Follow the next steps it prints: install the package, then

```sh
factory doctor --fix    # check the setup
factory run --once      # run one ticket
```

In a Node project, call it the way `init` printed (for example `npx factory`). More in [docs/install.md](docs/install.md).

## Or ask your agent

> Install the factory in this repo: run `npx --yes @jd3vi1/factory init --yes --json`, follow the `next` steps in its output, fix whatever `factory doctor` reports, then show me `factory next`.

## What a run does

1. Picks a ticket: one in progress, then the top ready one, then the backlog. A ticket waiting on another is skipped.
2. Puts it on its own branch, `<agent>/<id>`, from your main branch.
3. Marks it in progress and, if you configured them, bumps the version and opens a log entry.
4. Gives the agent the ticket. The agent builds it and answers ready or blocked. An agent that prints nothing for `agents.idleMinutes` (10 by default), with nothing it started using the processor, is stopped as stalled; one that runs past `agents.maxMinutes` (45) is stopped too. Both keep the work, and the next try carries on from it.
5. Checks that every criterion is ticked, runs your `quickCheck` commands if you set any, then your `gate` commands. On failure the agent gets one more try with the output.
6. Commits, and releases according to `git.mode`. In `pr` and `local` mode the queue leaves a finished ticket alone until it reaches main.

`--parallel <n>` runs several tickets at once, each in its own worktree ([details](docs/parallel.md)):

```sh
factory run --parallel 3                  # the queue, three at a time
factory run T-004,T-007 --parallel 2      # just these two
factory merge T-004 T-007                 # once you have looked at them, in pr and local mode
factory release                           # with release.when "after-merge", once they are merged
```

A run that cannot finish stops, keeps the work on the ticket's branch and says what to do. `--once` stops after one ticket; without it the queue carries on.

## Release modes

| `git.mode` | After the gate passes |
|---|---|
| `local` (default) | Commits on the ticket branch and stops. You merge it, for example with `factory merge` |
| `pr` | Pushes the ticket branch and opens a pull request |
| `merge` | Merges into main, tags the version and pushes |

A run merges into main only when `git.mode` is `merge`. Set `git.push` to `false` to merge without pushing. `init` never chooses `merge`.

In `pr` and `local` mode, release after merging instead (`release.when: "after-merge"`, then `factory release`), so that two open branches never claim one version. See [docs/settings.md](docs/settings.md#releasing-after-the-merge).

## Commands

| Command | Does |
|---|---|
| `factory list` | Show every ticket and rewrite the board. A bare `factory` does the same |
| `factory next [--brief]` | The ticket to work on now |
| `factory show <id> [--brief]` | One ticket |
| `factory new` | Create a ticket |
| `factory draft` | An agent proposes a ticket from one line; `--edit <id>` revises it. The agent works in a throwaway copy of your checkout, and nothing runs a draft |
| `factory import github` | Copy open GitHub issues into drafts, using `gh`; nothing runs one until you accept it ([details](docs/import.md)) |
| `factory accept` | Make a draft ready, or approve a plan |
| `factory note` | Add a dated note |
| `factory move` | Change a ticket's status |
| `factory recommend` | Set the agent and model for a ticket |
| `factory usage [--suggest]` | Runs, time, tokens and cost, and what they suggest changing |
| `factory review` | What the owner must check |
| `factory answer <id> "<text>"` | Answer the question a ticket waits on |
| `factory approve` | Tick the owner-approval criteria |
| `factory changes` | Ask for changes; the next run passes them on |
| `factory handoff` | Pass a ticket branch to another agent |
| `factory run` | Run the queue. `--parallel <n>` runs several tickets at once; `--budget <amount>` stops before a ticket it cannot cover; `--unattended` asks nothing and writes a summary; `--wait` waits out an agent's usage limit |
| `factory summary` | What the last unattended run did |
| `factory verify-main` | Run the slow `afterRelease` checks on main |
| `factory verify` | One focused check, with its full log kept |
| `factory ports` | Check that probe ports are free |
| `factory gate` | Run the gate alone |
| `factory merge <id> [--release]` | Merge a finished ticket: its pull request, or its branch here ([details](docs/ui.md#merging-and-releasing)) |
| `factory release` | Release finished tickets that have reached main |
| `factory status` | What each run is doing |
| `factory ui [--open]` | The [board in the browser](docs/ui.md): everything factory does, also from a [phone](docs/ui.md#from-your-phone) |
| `factory live [--open]` | The OpenCode server behind the [live view](docs/ui.md#live-view-and-questions) of runs: its state, `--start`, `--stop` |
| `factory notify` | Test the [notices](docs/ui.md#notices) (`notify.on`: usage limits, questions, reviews, stopped runs), by ntfy or your own command |
| `factory init` | Set up a repository |
| `factory upgrade` | Refresh the managed guide blocks |
| `factory doctor` | Check the setup |

`factory help <command>` shows the options.

## Agents and platforms

Agent CLIs: Claude Code (`claude`), Codex (`codex`) and Antigravity (`agy`). Each must be installed and signed in.

macOS and Linux. Windows is not supported yet.

Claude Code plugin:

```
/plugin marketplace add jd3vi1/factory
/plugin install factory@jd3vi1
```

## Docs

- [Installing and undoing](docs/install.md)
- [For agents](docs/agents.md)
- [Importing GitHub issues](docs/import.md)
- [The board in a browser](docs/ui.md). Try it on a made-up project: `npm run example` in a clone
- [Demo: five tickets in a throwaway project](docs/demo.md)
- [Settings](docs/settings.md)
- [Unattended runs, budgets and checks on main](docs/unattended.md)
- [Ticket format](templates/tickets-readme.md)
- [Architecture](docs/architecture.md)

## License

[MIT](LICENSE)
