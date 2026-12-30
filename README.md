<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/images/logo-dark.svg">
    <img src=".github/images/logo-light.svg" alt="factory" width="438">
  </picture>
</h1>

**A ticket board and queue runner for coding agents.**

You write tickets. Factory gives them one at a time to Claude Code, Codex, Antigravity or OpenCode, checks each result with your own tests, and hands it to you to review, merge and release.

- **It lives in your repository.** Tickets are JSON files next to your code. There is no account and no database.
- **Your checks decide.** Work that fails them goes back to the agent once, then waits for you.
- **You stay in charge.** Nothing reaches your main branch unless you merge it, or tell factory to.
- **Terminal or browser.** The commands and the board can do the same things, and the board works from your phone.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/images/board-dark.png">
  <img src=".github/images/board.png" alt="The board in a browser: how many tickets wait, can start, are being built or need you, then a plan to approve, with the ticket being built beside it" width="100%">
</picture>

## Quick start

You need Node 22, Git, and an [agent CLI](#agents-and-platforms) that is signed in. Inside your project:

```sh
npx --yes @jd3vi1/factory init
```

It prints the next steps: install the package, then

```sh
factory doctor --fix    # check the setup
factory run --once      # run one ticket
factory ui --open       # open the board
```

In a Node project, call it the way `init` printed, for example `npx factory`. More in [Installing and undoing](docs/install.md).

**Or ask your agent to do it:**

> Install the factory in this repo: run `npx --yes @jd3vi1/factory init --yes --json`, follow the `next` steps in its output, fix whatever `factory doctor` reports, then show me `factory next`.

## What a run does

1. **Picks a ticket:** one in progress, then the top ready one, then the backlog. A ticket waiting on another is skipped.
2. **Makes a branch** for it, `<agent>/<id>`, from your main branch.
3. **Gives it to the agent,** which builds it, or stops with a question for you.
4. **Checks the work:** every criterion is ticked, and your `gate` commands pass. If not, the agent gets one more try with the output.
5. **Commits it,** and merges or releases only as far as you [allow](#what-happens-to-finished-work).

A run that cannot finish keeps its work on the branch and says what to do next. So does an agent that goes silent or takes too long; the [limits](docs/settings.md) are yours to set.

To run several tickets at once, each in its own worktree ([details](docs/parallel.md)):

```sh
factory run --parallel 3
```

## The board

**Today** puts what needs you first, whatever frees the most work on top. Each kind of decision has its own colour. **Simple** shows only what to decide and what is being built, in plain words; **Detailed** has everything. It stays quick with hundreds of tickets.


<table>
  <tr>
    <th>See what needs you</th>
    <th>Review the work</th>
    <th>Watch a run</th>
  </tr>
  <tr>
    <td align="center" width="33%"><picture><source media="(prefers-color-scheme: dark)" srcset=".github/images/phone-today-dark.png"><img src=".github/images/phone-today.png" alt="Today on a phone: twelve decisions wait, and the one that frees the most work comes first" width="240"></picture></td>
    <td align="center" width="33%"><picture><source media="(prefers-color-scheme: dark)" srcset=".github/images/phone-review-dark.png"><img src=".github/images/phone-review.png" alt="Reviewing a page on a phone, with Approve and Ask for changes" width="240"></picture></td>
    <td align="center" width="33%"><picture><source media="(prefers-color-scheme: dark)" srcset=".github/images/phone-run-dark.png"><img src=".github/images/phone-run.png" alt="A run on a phone: what the agent is doing, with Hand over and Stop" width="240"></picture></td>
  </tr>
</table>

It works the same on a phone: [set it up](docs/ui.md#from-your-phone). Or try the board first with an invented shop: `npm run example` in a clone of this repository.

## What happens to finished work

You choose with `git.mode`:

| `git.mode` | Once the checks pass |
|---|---|
| `local` (default) | The work is committed on the ticket's branch. You merge it, for example with `factory merge` |
| `pr` | The branch is pushed and a pull request opened |
| `merge` | The work is merged into main, tagged and pushed. With `git.push` set to `false`, it is not pushed |

`init` never chooses `merge`. With `local` and `pr` you can also [release after merging](docs/settings.md#releasing-after-the-merge), so that two open branches never claim one version.

## Agents and platforms

| Agent | CLI |
|---|---|
| Claude Code | `claude` |
| Codex | `codex` |
| Antigravity | `agy` |
| OpenCode, for open models | `opencode` |

Install and sign in to at least one. OpenCode's built-in free models need no account; your prompts and code go to their provider. The other three can also run [through OpenCode](docs/settings.md#opencode).

Factory runs on macOS and Linux. Windows is not supported yet.

There is also a Claude Code plugin:

```
/plugin marketplace add jd3vi1/factory
/plugin install factory@jd3vi1
```

## Commands

The ones you use most:

```sh
factory                       # every ticket
factory draft "Dark theme"    # have an agent write a ticket
factory run                   # run the queue
factory review T-001          # what you must check
factory answer T-001 "Yes"    # answer a question
factory status                # what each run is doing, and what it asks
factory stop T-001            # stop a run, and keep its work
factory merge T-001           # merge a finished ticket
```

`factory help <command>` shows a command's options.

<details>
<summary><b>All commands</b></summary>

### Tickets

| Command | Does |
|---|---|
| `factory list` | Show every ticket and rewrite the board. A bare `factory` does the same |
| `factory next [--brief]` | The ticket to work on now |
| `factory show <id> [--brief]` | One ticket |
| `factory new` | Create a ticket, with what it is about, its criteria and what it waits for if you give them |
| `factory edit <id>` | Change what a ticket says |
| `factory draft` | An agent proposes a ticket from one line, in a throwaway copy of your checkout; `--edit <id>` revises it. Nothing runs a draft |
| `factory design` | Have an agent draw a design a ticket needs, for you to approve |
| `factory import github` | Copy open GitHub issues into drafts, using `gh` ([details](docs/import.md)) |
| `factory accept` | Make a draft ready, or approve a plan |
| `factory note` | Add a dated note |
| `factory move` | Change a ticket's status |
| `factory recommend` | Set the agent and model for a ticket |

### Running

| Command | Does |
|---|---|
| `factory run` | Run the queue, or the tickets you name. `--parallel <n>` runs several at once, `--budget <amount>` stops before a ticket it cannot cover, `--unattended` asks nothing and writes a summary, `--wait` waits out an agent's usage limit |
| `factory status` | What each run is doing, and what it asks |
| `factory stop <id>` | Stop a ticket's run, wherever it was started, and keep its work |
| `factory agents` | How much of each agent's usage is left |
| `factory handoff` | Pass a ticket branch to another agent |
| `factory summary` | What the last unattended run did |
| `factory usage [--suggest]` | Runs, time, tokens and cost, and what they suggest changing |

### Your part

| Command | Does |
|---|---|
| `factory review` | What the owner must check |
| `factory diff <id> [path]` | What a ticket's branch changes |
| `factory answer <id> "<text>"` | Answer the question a ticket waits on |
| `factory approve` | Tick the owner-approval criteria, and create the tickets a plan proposes |
| `factory split` | Create the tickets of a plan that was finished without them |
| `factory changes` | Ask for changes; the next run passes them on |
| `factory merge <id> [--release]` | Merge a finished ticket: its pull request, or its branch here ([details](docs/ui.md#merging-and-releasing)) |
| `factory release` | Release finished tickets that have reached main |
| `factory sync` | Bring in what is new on the remote, such as tickets changed on another computer ([details](docs/ui.md#syncing)) |

### Checks

| Command | Does |
|---|---|
| `factory gate` | Run the gate alone |
| `factory verify` | One focused check, with its full log kept |
| `factory verify-main` | Run the slow `afterRelease` checks on main |
| `factory ports` | Check that probe ports are free |

### Board and notices

| Command | Does |
|---|---|
| `factory ui [--open]` | The [board in the browser](docs/ui.md) |
| `factory live [--open]` | The OpenCode server behind the [live view](docs/ui.md#live-view-and-questions): its state, `--start`, `--stop` |
| `factory notify` | Test the [notices](docs/ui.md#notices), by ntfy or your own command |

### Setup

| Command | Does |
|---|---|
| `factory init` | Set up a repository |
| `factory settings [key] [value]` | See the settings, or change one ([details](docs/settings.md)) |
| `factory upgrade` | Refresh the managed guide blocks |
| `factory doctor` | Check the setup |

</details>

## Docs

**Start here**

- [Installing and undoing](docs/install.md)
- [The board in a browser](docs/ui.md)
- [Designs an agent draws and you approve](docs/designs.md)
- [Demo: five tickets in a throwaway project](docs/demo.md)

**Go further**

- [Settings](docs/settings.md)
- [Several tickets at once](docs/parallel.md)
- [Unattended runs, budgets and checks on main](docs/unattended.md)
- [Importing GitHub issues](docs/import.md)

**Reference**

- [Ticket format](templates/tickets-readme.md)
- [For agents](docs/agents.md)
- [Architecture](docs/architecture.md)

## License

[MIT](LICENSE)

The board's font, `templates/ui/archivo.woff2`, is [Archivo](https://github.com/Omnibus-Type/Archivo) under the SIL Open Font License 1.1: see [its licence](templates/ui/archivo-LICENSE.txt).
