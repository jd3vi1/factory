# The board in a browser

```sh
factory ui              # prints the address; Ctrl-C stops it
factory ui --open       # and opens it
factory ui --port 5050
factory ui --read-only  # look, change nothing
factory ui --allow-host board.example.com  # behind an HTTPS proxy, see below
```

The port is 4747, or a free one when that is taken. With `--port`, a taken port is an error.

A change made outside factory, such as a commit, an edited ticket file or a deleted branch, shows on the next look.

## Simple and Detailed

The switch at the top chooses a view, and each device remembers its own. **Detailed** is the whole board, described below, and what a device starts with. **Simple** is for someone who does not program:

- **Home** shows what needs them, one thing at a time: a question, a plan to say yes to, or work to look at. When the work holds a page or a picture, **Open it and look** shows it with the question or the decision beside it. Finished work that waits to be merged is listed under **Made, to look at** when it has something to see.
- **All work** lists everything by where it stands. **Make it** starts one that waits.
- **Ask** takes a wish in their own words. It becomes a draft, which comes back on Home to be read.

A yes or an answer in Simple also builds the ticket on, so there is no second step to know about. What was asked for in Simple is also seen to: if a run cannot start, because the board is being updated or a file is in the way, the board tries again by itself, first after 15 seconds and in the end every hour, until an agent is at work. It never tries again after that, so nothing is paid for twice. Simple only says that it starts a little later. Whoever looks after the board gets a notice after the second try if [notices](#notices) are set up (whatever `notify.on` names, unless it is `[]`), and finds the reason in Detailed under **Runs**, with a button to stop trying. A run started in Simple waits for a usage limit to reset, and a wish the agent could not write out is tried twice more. With `git.mode: "merge"`, that also means finished work is merged when its checks pass, with nobody asked again.

A newer factory is offered in both views. Merging, stopped runs, usage limits and imported tickets are left to Detailed; Simple only says that something waits there. It is a choice of what to show, not a limit on what a person may do: anyone who can open the board can switch. For a page that can change nothing, use `--read-only`.

Agents write in everyday words with the setting [`plainWords`](settings.md#everyday-words).

## The screens

The project's name (`project.name` in `factory.config.json`, or else its folder's) and the version of factory are at the top. On a phone the menu is at the bottom; on a wide screen it is at the side, with **Cost**, **Settings** and **All actions** as well, which a phone has under **Project**.

Every open ticket is in one of four places: **Waiting** (for another ticket, a design or later), **Can start**, **Building** and **Your turn**. Today draws them as blocks on a line, coloured by what each needs, and the four numbers add up to the open tickets. The heading and the number on **Today** are the Your turn count. A status is always said in words and mostly has an icon; its colour only helps. The board follows the device's light or dark setting.

- **Today:** every decision that waits for you, in one list, whatever frees the most work first, with the first one large. Each line says what kind it is (approve a plan or a design, review a build, answer a question, merge, or a run that stopped) and what follows from it, such as the tickets it creates or lets start. A question a run is waiting on (see [live view](#live-view-and-questions)) stands above the list with its choices. An approved plan whose tickets were never made is named beside the list (above it on a phone) until you create them or say that none are needed. Beside the list, or below it on a phone: what is being built, what is up next, what waits for a release and what was finished since yesterday.
- **Tickets:** all open work, what is waiting, what can start now, what is being built (shown when something is), your turn, or what is finished, with a search and filters. Open tickets that belong together, because they came from one plan or build on each other, are listed as one piece of work, and a design stands together with what is built from it, under one title. **Select several** builds or moves them together.
- **A ticket:** how far it is, and beside it what is asked of you. What comes first depends on the kind of ticket: a [plan](#plans-that-become-tickets) shows the tickets it creates, a design its pictures, and a build the files to review. Below are what was asked for and the criteria, with what shows that each holds when the agent recorded it. **Linked tickets** names the plan it came from, its design, what it waits for and what waits for it, with where each stands. **More** holds the rest: edit it, have an agent revise a draft, choose the agent, add a note or a file to review, move it.
- **Its files:** everything to look at in one place, a file at a time: the files recorded for review (`factory review <id> add`), its designs, the pictures, videos and PDFs its branch adds or changes, then each file the branch changes, with its diff against main. Only committed changes are listed. Each group of files folds, as do the ticket's text and criteria beside them, and a Markdown file is laid out for reading. Approving or asking for changes is at the bottom.
- **New:** describe it in a line or two and have an agent write it up, write it yourself, or import GitHub issues (with `gh`).
- **Runs:** what is running in this checkout and its worktrees, what died, and everything started from the board. A run opens **At a glance**: what the agent said and changed, how commands and checks ended, and what needs you. **Full output** has every line: see [what a run prints](architecture.md#what-a-run-prints). Times are in your own time zone.
- **Project:** merge and release, run the checks here or on main, what the doctor says with a repair button, and for each installed agent how full its usage windows are and when they reset. That is asked of the agents' own CLIs, without a model request, at most every five minutes. When a CLI does not answer, its last run's reading is shown and dated.
- **Cost:** what runs took, by agent and by week, the dearest tickets, and what the numbers suggest changing. Costs in different units are listed apart.
- **Settings:** see [below](#settings-from-the-board).
- **All actions:** everything the board can do, with a search. `/` opens it from any screen.

On a phone, what you can do with a ticket or its files stays in a bar at the bottom. A page longer than two screens has buttons to its top and bottom.

The page refreshes every few seconds while its tab is visible. A ticket file that does not parse is named at the top until it is fixed.

## Live view and questions

A run that goes through the project's OpenCode server (`agents.opencode.live`) can be watched and typed to as it works. Its card has **Open live view**, which opens that run in a new tab, and **Open in the OpenCode app**. Other runs look as before, and every run keeps the board's own view.

The web address signs you in, so the board asks for it when you press, and keeps it nowhere. A read-only board does not offer it. From another device (`--allow-host`), set `agents.opencode.url` to the address your private network or proxy gives that server; without it, the board says so instead of opening an address only its own computer can reach. The app has to be connected to that server once first: with the address set, `factory live` prints a link for it.

When such a run asks a question, **Today** shows it first under what needs you, with its choices and a box for your own words; the run's and the ticket's screens show it too. The run goes on with your answer. When nobody answers within `agents.opencode.questionMinutes`, it stops, and the question waits on the ticket like any other. When it was settled elsewhere meanwhile, nothing is sent and the board says so. In a terminal, `factory status` shows the question with its choices, and `factory answer <id> "<text>"` takes the name of a choice or your own words.

`factory live` says whether that server is up and where. A live run starts it, and it stays up when the board or a run ends; `factory live --stop` stops it. It listens on this computer only. To reach it from a phone, serve its port on your private network, never on the public internet: whoever is signed in there can run commands as you.

## Plans that become tickets

A ticket can plan work for other tickets. Give it a criterion that says so, such as "The build tickets are proposed", and a last one, "The owner approves the plan." Its agent lists each ticket under `proposes` in the ticket's file, with a title, criteria and what it waits for.

Approving the plan creates those tickets first, linked to the plan and to each other, and then approves it, so a plan is never approved without them. On the board you can leave some out; one that another needs cannot be left out alone. They start once the plan is finished, because they are built from what it holds. `factory approve <id> --only A,B` does the same from a terminal.

A plan that was finished without its tickets, by an older version or without an approval, stays on **Today**. Create them there or with `factory split <id>`. When the plan lists none in its file, that makes a ticket for an agent to read the plan and list them. `factory split <id> --none` says that none are needed.

## Designs

Name a design by its path in a ticket's text or criteria, such as `designs/home.png` or a folder, `designs/checkout/` (with the slash). The agent reads the same path, and the ticket shows the pictures, pages, videos and PDFs found there. With `designs` configured, a ticket whose design is missing says so and cannot be run until it is there. **Make its design** creates the ticket that draws it, and **More** offers to redo a design or to design a ticket first: see [designs.md](designs.md).

A run stops for you only when a criterion says so. To look at pictures or choose between options before a ticket finishes, give it a last criterion such as "The owner approves one of the options." The run then asks which one: press an option, add anything that should change, and the next run records it. Drafts get such a criterion when the request calls for it, and a ticket that mentions a choice for the owner without it has a warning.

Files are read from the ticket's worktree or branch when it has one, else from this checkout. Only files a ticket lists are shown, plus the pictures, videos and PDFs its branch adds or changes, and what a listed page loads from its own folder; never anything outside the project, `.git` or `.env` files. A page runs in a sandbox: its scripts cannot reach the board or the network, so fonts and scripts loaded as modules do not work there. Open such a page from disk with `factory review <id> --open`.

## What it can do

| Action | Same as |
|---|---|
| Answer, approve a plan, accept a draft | `factory answer`, `accept`. A plain yes to a question that asks for your approval approves the work |
| Approve, ask for changes | `factory approve`, `changes`. Approving a plan also creates the tickets it proposes, or those you leave ticked (`--only`) |
| Create the tickets of a finished plan | `factory split` |
| New ticket, edit | `factory new`, `edit` |
| Have an agent write or revise a ticket | `factory draft`, with `--edit <id>` to revise |
| Make a design ticket, or one for every missing design | `factory design <id>`, `factory design --missing` |
| Import issues | `factory import github <number>` |
| Move, agent, note, file to review | `factory move`, `recommend`, `note`, `review <id> add` |
| Build a ticket, with an optional budget | `factory run <id> --rerun --parallel 1` |
| Build it with another agent or model | the same with `--provider` and `--model`, or `--handoff` when another agent's work is on its branch |
| Hand a run that waits for a usage limit to another agent | `factory handoff <id> <agent>` |
| Build several, each after those it waits for | `factory run <id> <id> --rerun --parallel <n>` |
| Build the queue or one epic | `factory run --parallel <n>`, with `--epic`; or `--unattended` |
| Merge finished tickets, and release them | `factory merge <id> --release` |
| Release what is merged | `factory release` |
| Run the checks, one check, or those on main | `factory gate`, `verify`, `verify-main` |
| Bring in what is new on the remote | `factory sync` |
| Repair the setup | `factory doctor --fix` |
| Answer a run that is waiting | `factory answer <id>`, or the live view |
| Stop a run | `factory stop <id>` |
| See the agents' usage limits, and what a branch changes | `factory agents`, `diff <id>` |
| Send a test notice | `factory notify` |
| Change a setting | `factory settings <key> <value>`, or editing `factory.config.json` |
| Restart the board | Ctrl-C, then `factory ui` again |
| Update factory | with `--update`, see [Updating from the board](#updating-from-the-board) |

What cannot be undone, costs money or changes main is asked first, with what will happen.

## Syncing

The board shows the tickets in its own checkout. When they changed elsewhere, such as on another computer or by a merge on your Git host, **Sync** under Release and health, or `factory sync`, brings main up to date with the remote. It pushes nothing.

- Ticket edits that are not committed yet are committed first, as `factory run` does.
- When both sides have commits, the remote's are merged in. Tickets changed on both sides are put together field by field where that is clear.
- Any other uncommitted change to a file Git tracks, a conflict or an unfinished Git operation stops it with what to do, and nothing is overwritten.
- Runs in worktrees of their own, which is how the board starts them, go on. A run in the same checkout has to end first.

## Merging and releasing

A finished ticket has **Review and merge**, which says what will happen before it does it. `factory merge` does the same from a terminal:

- With `git.mode` set to `pr` it merges the ticket's pull request with `gh`, and only as it was built and checked here: when someone has added a commit since, look at that first. Your Git host's own rules, such as required reviews, still hold.
- Otherwise it merges the branch into main here, and pushes unless `git.push` is off. In `local` mode nothing is pushed. When main has moved since the ticket was built, the branch is rebased first, and when more than tickets changed the gate runs again on the two together.

A project can add [its own steps](settings.md#steps-around-a-merge) before and after a merge, such as a version and a tag; the question names them.

A conflict, a failed gate or uncommitted work stops it with what to do, and leaves main and the branch as they were. It never forces anything. With `release.when: "after-merge"` you can release in the same step.

## Settings from the board

The settings people change often are on one screen, check commands included. A save checks the whole file first and changes nothing when something is wrong; everything else in the file stays as it was. The change is then committed on main by itself, since runs in worktrees read the settings from there. When main is not checked out, or the file already had changes, it is saved without a commit and says what to run.

Ticket ids, folders and statuses are only named there: changing them would lose track of the tickets you have, so do that in the file.

**A check is a command that runs on the computer with the board, as you.** That is why the board needs its key to change anything.

## When a run stops

The ticket stays on **Today** with what happened: the agent ran out of usage and when that resets, it stopped on something it could not solve, a check failed, or the run was stopped. The work so far is kept, and there are two ways on:

- **Go on** runs it again with the same agent. Running it from the page counts as the yes that a terminal asks for after a blocked run.
- **Choosing another agent** there hands the ticket over: it passes the branch, its commits and its uncommitted work to another installed agent. The new agent is told what the last one left.

A run started with `--wait` does not stop on a usage limit: it stays and goes on after the reset. Its ticket says **Out of usage** and until when. **Hand over** there, or `factory handoff <id> <agent>`, gives it to another agent at once, wherever the run was started, and the same run goes on. OpenCode, where it is installed, takes any model as `opencode/<provider>/<model>`. A run whose agent is at work is stopped first.

To have factory do this by itself, list the agents that may take over in `agents.limits.handoff` (see [settings](settings.md)).

## What is offered when

Tickets selected together run as a queue: one that waits for another of them starts by itself when that one is merged, and if that one stops, it is not started. What waits for a ticket you did not select is left out, and the page offers to add it. This needs `git.mode` `merge`; otherwise a ticket can start only after you have merged what it waits for.

It offers only what fits the ticket now. A ticket that is being run cannot be changed, and one with work on a branch keeps its criteria and agent. An edit is refused when the file changed after you opened it. A finished ticket also links to its pull request on your Git host. When factory did not open it itself, the link leads to the host's page for the branch instead.

A run works in a worktree, so your checkout is not switched; ticket edits on main are committed first, as with any parallel run. **With `git.mode` set to `merge`, a run started here merges into main by itself**, and the page says so before it starts. Stop does what Ctrl-C does: the work is kept. A run goes on when you close the page or stop `factory ui`. The page can stop a run that was started somewhere else too, such as in a terminal, but shows the output only of those it started. Output is kept in `ui/` in the runs folder.

## From your phone

The board is made for a phone on a slow network: the first visit loads about 23 KB of page, scripts and styles, and its font (39 KB) once; later ones load only what changed. The rest loads when you open it. The page is usable before the font arrives, and without it. To reach a board on a server, put an HTTPS proxy in front of it and name the proxy's host:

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

The name is `project.name` in the config, or else the folder's. An app keeps the name it was installed with: to change it, remove the app and add it again. The app may have storage of its own: if it asks for the key, paste the printed address there once.

On a public name, add a sign-in of the proxy's own in front. A proxy must pass on the `Host` it was asked for (Caddy does; nginx needs `proxy_set_header Host $host;`).

**Without a connection,** the board opens with Today as it last was and says from when that is. An answer you write is kept on the phone and sent when the board can be reached again. Everything else, such as building and approving, needs the connection. The phone keeps this one screen and nothing else of the project; with `--allow-host` it stays until you clear the site's data, so do that on a phone you give away.

After updating factory, restart the board: until then it goes on with the version it started with, and says so, with a button that restarts it. That waits until nothing it started is running.

To keep it running, use a service under the user that owns the checkout and is signed in to the agents, never root. With systemd, `KillMode=process` lets runs go on when the board restarts:

```ini
[Service]
WorkingDirectory=/srv/project
ExecStart=/usr/bin/env factory ui --allow-host board.example.com
KillMode=process
Restart=on-failure
```

### Updating from the board

```sh
factory ui --update 'npm install --global @jd3vi1/factory@{version}'
```

With `--update`, the board asks npm every hour whether there is a newer factory and says so on every screen, with a button. **Project** has one to look right away. Pressing **Update** runs your command, with the version for `{version}`, and restarts the board. The page shows about how long that still takes, going by the last update, and loads again by itself; if you are writing something, it waits until that is sent. Without the option, the board asks nothing and offers nothing.

- It is refused while a ticket is being built, and nothing can be started while it installs. A factory that was installed some other way is taken up as soon as nothing runs.
- It installs only the version npm names as newest. When the command fails, the board goes on as it was and shows what the command said.
- The command is run without a shell, as the user the board runs as. That user must be allowed to install factory.
- Where the board is in a container, the command can ask the host to build a new one. If the board is replaced while the command runs, the page finds the new one by itself.
- It is an option and not a setting, because agents can change files in the project.

With `--allow-host`:

- Everything but the empty page, the app's icon and its description needs the key, looking included, and from this computer too.
- The key stays the same after a restart. It is in `factory-ui-key` in the Git folder, readable by you only. For a lost phone, delete that file and start the board again: the old address stops working.
- `--read-only` has a key of its own (`factory-ui-key-read-only`).
- A taken port is an error, since the proxy points at one.
- The address of a design or review file opens that ticket's files without the key, so do not share it either.

## Notices

While `factory ui` runs, it can tell you what happens. Which things, is `notify.on` in `factory.config.json`, a list:

| Kind | You hear when |
|---|---|
| `limit` | an agent runs out of usage, and when it can work again |
| `question` | a run or a ticket asks you something, or a plan waits to be approved |
| `review` | a ticket is ready for your review or to be merged |
| `checks` | a run stopped because the checks failed |
| `stopped` | a run stopped for another reason |
| `waiting` | a run waits for a usage limit, so you can hand it to another agent |
| `created` | there is a new ticket |
| `started` | an agent starts on a ticket |
| `finished` | a ticket is finished: merged, and released where that is part of the run |
| `moved` | a ticket got another status, such as ready or won't fix. Work that begins or asks has its own kinds above |

Left out, it is `["limit"]`. For the limits it asks the agents' own CLIs every five minutes, without a model request, and again just after a known reset. For the rest it looks at the project every 20 seconds, so it hears of runs started anywhere in it, as long as the board is up. Each is told once, also across restarts, and what was already waiting when you turned notices on is not sent. A notice has the ticket's id and title, never the question, an answer or an address. Nothing is sent until you set one of these up:

**[ntfy](https://ntfy.sh)**, in the environment of `factory ui`:

```sh
FACTORY_NTFY_URL=https://ntfy.sh/<topic> factory ui
```

Anyone who knows a topic on a public server can read it, so make up a long random name and keep it out of Git. For a protected topic, put an access token in `FACTORY_NTFY_TOKEN`. Runs started from the page do not get either variable.

**Your own command**, in `factory.config.json`:

```json
"notify": { "run": ["./scripts/notify.sh"] }
```

It runs in the project folder with `FACTORY_EVENT` (`limit-reached`, `limit-reset`, `question`, `review`, `checks-failed`, `run-stopped`, `run-waiting`, `ticket-created`, `ticket-started`, `ticket-finished`, `ticket-moved` or `test`), `FACTORY_EVENT_TITLE`, `FACTORY_EVENT_MESSAGE`, `FACTORY_EVENT_AGENT`, `FACTORY_EVENT_TICKET` and `FACTORY_EVENT_STATUS` (the ticket's id and status, empty for the limits) and `FACTORY_EVENT_RESETS_AT` (epoch seconds, empty when unknown), and has 15 seconds.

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
