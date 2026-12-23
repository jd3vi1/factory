# The board in a browser

```sh
factory ui              # prints the address; Ctrl-C stops it
factory ui --open       # and opens it
factory ui --port 5050
factory ui --read-only  # look, change nothing
factory ui --allow-host board.example.com  # behind an HTTPS proxy, see below
```

The port is 4747, or a free one when that is taken. With `--port`, a taken port is an error.

## What it shows

The project's name (`project.name` in `factory.config.json`, or else its folder's) and the version of factory are at the top. Below them are four tabs, with a count where something waits or runs; the page opens on **Needs you** when anything does, else on the board.

- **Needs you:** questions, approvals, finished branches to merge, tickets whose last run stopped, with the reason, and drafts to read. Each says what is asked and has a button for the first step; the ticket has the whole question and the box to answer in.
- **Runs:** what is running in this checkout and its worktrees, with what its agent is doing now or how far its checks are, what died, and what was started from the page. **Output** opens **At a glance**: what the agent said and changed, how commands and checks ended, and what needs you. **Full output** has every line: see [what a run prints](architecture.md#what-a-run-prints). Times are in your own time zone.
- **Agents:** for each installed agent, how full its usage windows are, when they reset, and whether it is ready, filling up (`agents.limits.warnAt`), nearly out (`stopAt`) or out. This is asked of the agents' own CLIs, without a model request, at most every five minutes or on Refresh. When a CLI does not answer, its last run's reading is shown and dated.
- **The board:** a column per status, by priority, with the newest first in the finished ones, which open on request. A long column shows its first 40 tickets (20 on a phone) and a button for more. A ticket being run sits in the in-progress column with its phase.
- **Files:** **Review the files** opens everything to look at for a ticket in one place, with the arrow keys to step through: the files recorded for review (`factory review <id> add`), its designs, then each file the branch changes. Approving or asking for changes is at the bottom.
- **A ticket:** what, criteria, dependencies, attempts and cost, notes, and the files its branch changes against main with their diffs. Only committed changes are listed.

Recorded cost and agent time are at the top; costs in different units are listed apart. The page refreshes every few seconds while its tab is visible. A ticket file that does not parse is named at the top until it is fixed. `/` jumps to the filter. The epic menu narrows the board and **Needs you** to one epic, and is preselected when you run the queue or add a ticket.

## Designs

Name a design by its path in a ticket's text or criteria, such as `designs/home.png` or a folder, `designs/checkout/` (with the slash). The agent reads the same path, and the ticket shows the pictures, pages, videos and PDFs found there. With `designs` configured, a ticket whose export is missing says so and cannot be run until it is there.

Files are read from the ticket's worktree or branch when it has one, else from this checkout. Only files a ticket lists are shown, plus what a listed page loads from its own folder; never anything outside the project, `.git` or `.env` files. A page runs in a sandbox: its scripts cannot reach the board or the network, so fonts and scripts loaded as modules do not work there. Open such a page from disk with `factory review <id> --open`.

## What it can do

| Action | Same as |
|---|---|
| Answer, approve a plan, accept a draft | `factory answer`, `accept` |
| Approve, ask for changes | `factory approve`, `changes` |
| New ticket, edit | `factory new`, and editing the ticket's file |
| Move (also by dragging a card), agent, note | `factory move`, `recommend`, `note` |
| Run a ticket, with an optional budget | `factory run <id> --rerun --parallel 1` |
| Run it with another agent or model | the same with `--provider` and `--model`, or `--handoff` when another agent's work is on its branch |
| **Select** several tickets and run them | `factory run <id> <id> --rerun --parallel <n>` |
| Run the queue or one epic | `factory run --parallel <n>`, with `--epic` |

## When a run stops

The ticket stays under **Needs you** with what happened: the agent ran out of usage and when that resets, it stopped on something it could not solve, a check failed, or the run was stopped. The work so far is kept, and there are two ways on:

- **Continue** runs it again with the same agent. Running it from the page counts as the yes that a terminal asks for after a blocked run.
- **Hand over** passes the branch, its commits and its uncommitted work to another installed agent. The one with the most room is suggested, and the dialog lets you choose another, and a model. The new agent is told what the last one left.

To have factory do this by itself, list the agents that may take over in `agents.limits.handoff` (see [settings](settings.md)).

## What is offered when

It offers only what fits the ticket now. A ticket that is being run cannot be changed, and one with work on a branch keeps its criteria and agent. An edit is refused when the file changed after you opened it. Merging is left to you: a finished ticket under **Needs you** has a button that opens its pull request on your Git host. When factory did not open it itself, the button leads to the host's page for the branch instead.

A run works in a worktree, so your checkout is not switched; ticket edits on main are committed first, as with any parallel run. **With `git.mode` set to `merge`, a run started here merges into main by itself**, and the page says so before it starts. Stop does what Ctrl-C does: the work is kept. A run goes on when you close the page or stop `factory ui`, but only the `factory ui` that started it can stop it from the page. Output is kept in `ui/` in the runs folder.

## From your phone

On a phone the tabs are at the bottom. The board shows one status at a time, chosen at the top; the filter looks into all of them. The back gesture closes an open ticket or dialog. To reach a board on a server, put an HTTPS proxy in front of it and name the proxy's host:

```sh
factory ui --allow-host board.example.com
```

It still listens on `127.0.0.1` only, so the proxy is the only way in. Open the printed address on the phone once; the browser keeps the key.

**Prefer a private network over the open internet.** Whoever has the key can start agents that have a shell on that server. With [Tailscale](https://tailscale.com/kb/1312/serve), only your own devices reach it:

```sh
tailscale serve --bg 4747
factory ui --allow-host <machine>.<tailnet>.ts.net
```

A second project on the same machine gets a port of its own, on both sides:

```sh
tailscale serve --bg --https=8443 4748
factory ui --port 4748 --allow-host <machine>.<tailnet>.ts.net:8443
```

**Install it as an app** to open it full screen from an icon, from its HTTPS address. Open the board first, with its key: the app then has the project's name and a colour picked from it, so the boards of several projects can sit side by side, each at an address of its own.

- **iPhone and iPad:** in Safari, Share, then Add to Home Screen.
- **Android:** in Chrome, the menu, then Add to Home screen or Install app.

The name is `project.name` in the config, or else the folder's. An app keeps the name it was installed with: to change it, remove the app and add it again. The app may have storage of its own: if it asks for the key, paste the printed address there once. It shows the board live and keeps no copy of it, so it needs the connection to your server; when the board is out of reach, it says what to check.

On a public name, add a sign-in of the proxy's own in front. A proxy must pass on the `Host` it was asked for (Caddy does; nginx needs `proxy_set_header Host $host;`).

After updating factory, restart the board: until then it goes on with the version it started with, and says so.

To keep it running, use a service under the user that owns the checkout and is signed in to the agents, never root. With systemd, `KillMode=process` lets runs go on when the board restarts:

```ini
[Service]
WorkingDirectory=/srv/project
ExecStart=/usr/bin/env factory ui --allow-host board.example.com
KillMode=process
Restart=on-failure
```

With `--allow-host`:

- Everything but the empty page, the app's icon and its description needs the key, looking included, and from this computer too.
- The key stays the same after a restart. It is in `factory-ui-key` in the Git folder, readable by you only. For a lost phone, delete that file and start the board again: the old address stops working.
- `--read-only` has a key of its own (`factory-ui-key-read-only`).
- A taken port is an error, since the proxy points at one.
- The address of a design or review file opens that ticket's files without the key, so do not share it either.

Merging stays with you: with `git.mode` set to `pr` you can review and merge from the phone on your Git host.

## Notices

While `factory ui` runs, it can tell you when an agent runs out of usage and when it can work again. It asks the agents' own CLIs every five minutes, without a model request, and again just after a known reset. It is off until you set one of these up:

**[ntfy](https://ntfy.sh)**, in the environment of `factory ui`:

```sh
FACTORY_NTFY_URL=https://ntfy.sh/<topic> factory ui
```

Anyone who knows a topic on a public server can read it, so make up a long random name and keep it out of Git. For a protected topic, put an access token in `FACTORY_NTFY_TOKEN`. Runs started from the page do not get either variable.

**Your own command**, in `factory.config.json`:

```json
"notify": { "run": ["./scripts/notify.sh"] }
```

It runs in the project folder with `FACTORY_EVENT` (`limit-reached`, `limit-reset` or `test`), `FACTORY_EVENT_TITLE`, `FACTORY_EVENT_MESSAGE`, `FACTORY_EVENT_AGENT` and `FACTORY_EVENT_RESETS_AT` (epoch seconds, empty when unknown), and has 15 seconds.

`factory notify` sends a test both ways. "Out" means at `agents.limits.stopAt` (95% by default), where runs stop starting. A limit for some models only, such as weekly Opus, is told apart. Each limit is told once, also across restarts; a notice that could not be sent is tried again at the next look.

## An example to try

In a clone of this repository, after `npm ci`:

```sh
npm run example             # an invented shop, with a ticket in every state
npm run example -- --reset  # start over
```

Each ticket says what to try on it: questions, a plan to approve, files and designs to review, a run that fails and retries, one to stop, one that hits its usage limit, drafts and an import. Its three agents are one script, so runs are free, need no network and never reach a real agent; its costs and limits are made up. It lives in this clone's ignored `.cache/example-board` folder. `--folder <path>`, `--port <n>` and `--open` work too, and it never replaces a folder it did not make.

## Who can use it

Without `--allow-host`, it listens on `127.0.0.1` only, refuses any other host name and loads nothing from the network itself (the agents' CLIs ask their own services for the limits). The address it prints ends in a key, new each time, that is needed to change anything: a run starts an agent with a shell, and other sites and other users of the computer must not be able to do that. Opened without the key, the page only shows the board, so anyone with an account on the computer can read it while it runs. Do not share the full address.
