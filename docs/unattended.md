# Unattended runs

```
factory run --unattended --budget 10
```

It works through the queue without asking anything. Each ticket runs in a Git worktree under `.claude/worktrees/`, so your checkout is never switched. A ticket that stops keeps its worktree and its work, and the run goes on with the next one. When it ends it writes a summary.

**With `git.mode` set to `merge`, an unattended run merges into your main branch, tags and pushes with nobody looking.** The gate is then the only check, so read [the gate settings](settings.md) first. In `local` or `pr` mode the work waits on its branch for you.

## Before you schedule it

- `factory doctor` passes, and `factory run --unattended --once` has worked once by hand.
- `factory.config.json` and the tickets are committed on main, and the folder stays on main. A run refuses to start from another branch. A separate clone used only for this is the simplest way to keep your own work out of it.
- `install` is set if your gate needs dependencies: every worktree starts without them.
- The agent CLI is signed in for the account the schedule runs as.

## What it leaves alone

A ticket is left, with the reason in the summary, when it is a draft, waits on another ticket, lacks an exported design, is finished on a branch waiting to be merged, waits for your approval, or stopped blocked or failed its checks last time. To have it run again, answer in the ticket (`factory approve`, `factory changes`) or run it yourself: `factory run <id> --rerun`. A run cut off by a time limit or a CLI error is tried again.

## What stops a run

| Cause | Effect | Exit |
|---|---|---|
| The queue is empty | Summary, then done | 0, or 2 if anything needs you |
| A ticket needs a person, or fails | It is left and the next one runs | 2 |
| An agent is out of usage | Its tickets are left, with the reset time in the summary; other agents' tickets go on. With `--wait` the run waits instead | 2 |
| An `afterRelease` check fails | A bug ticket is filed | 2 |
| The budget will not cover the next ticket | No further ticket starts | 3 |
| The agent CLI does not start, or two tickets in a row cannot be started | The run ends | 1 |
| Another unattended run is still working, the folder is not on main, or the settings are wrong | Nothing starts, no summary | 1 |

## Budget

```json
"budget": { "perRun": 10, "perTicket": 3, "unit": "usd", "assume": 1.5 }
```

`--budget <amount>` replaces `perRun` for one run. A budget has one unit, `usd` or `credits`, and costs in the other are never added to it.

Before each attempt the runner estimates its cost from past attempts on the board: the 80th percentile of those by the same agent, model and effort, widening to the same model, the same agent, then any agent until there are at least three. With fewer it uses `assume`, else `perTicket`, else 2 usd or 100 credits, and says which. An attempt that does not fit does not start. A ticket over `perTicket` is skipped. An attempt that records no cost in the budget's unit is counted at its estimate and reported, never as zero. An estimate is not a cap: one attempt can cost more than expected.

## The summary

`factory summary` prints the latest, `factory summary --json` the data. Both files are in `.cache/ticket-runs/sessions/<run>/` as `summary.md` and `summary.json`: each ticket with its outcome, cost, time and where to look; the questions waiting for you; and

- **first-pass rate**: of the tickets an agent worked on in this run, the share whose first attempt passed the gate;
- **released without human edits**: of those released, the share with no requested changes and no earlier stopped attempt;
- **median ticket-to-release time**: from a ticket's first attempt to its release.

With `release.when: "after-merge"` a merged ticket is listed as merged and waiting for release, and is not counted as released.

## Checks on main

```json
"afterRelease": [{ "name": "browser", "run": ["npm", "run", "test:browser"] }]
```

These are checks too slow for the gate. They run on main, in `.claude/worktrees/verify-main`, after a `factory run` that changed main, after a `factory release` that released something, and by hand with `factory verify-main`. With `release.when: after-merge` a run releases nothing, so they run after `factory release` instead. A failure files one bug ticket naming the release and the check; while that ticket is open the same check does not file another. Logs are in `.cache/ticket-runs/verify-main/`.

## Scheduling

A schedule starts with almost no environment: give it the `PATH` that holds `node`, `git`, your agent CLI and your project's tools (`which node claude` shows where), the project folder, and a log file. Replace the `you`, `project` and `/path/to` parts below with your own absolute paths. Never put a key or token in these files.

**A sleeping or powered-off computer runs nothing.** cron skips the time it missed. launchd runs a missed calendar job once after waking, not after being switched off.

### cron (Linux, macOS)

`crontab -e`, then one line, for 01:00 every night:

```
0 1 * * * cd /home/you/project && PATH=/home/you/.local/bin:/usr/local/bin:/usr/bin:/bin npx --no-install factory run --unattended --budget 10 >> /home/you/factory-run.log 2>&1
```

### launchd (macOS)

Save as `~/Library/LaunchAgents/factory.project.plist`:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>factory.project</string>
  <key>ProgramArguments</key>
  <array>
    <string>/opt/homebrew/bin/npx</string>
    <string>--no-install</string>
    <string>factory</string>
    <string>run</string>
    <string>--unattended</string>
    <string>--budget</string>
    <string>10</string>
  </array>
  <key>WorkingDirectory</key><string>/path/to/project</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>/path/to/home/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string>
  </dict>
  <key>StartCalendarInterval</key>
  <dict><key>Hour</key><integer>1</integer><key>Minute</key><integer>0</integer></dict>
  <key>StandardOutPath</key><string>/path/to/factory-run.log</string>
  <key>StandardErrorPath</key><string>/path/to/factory-run.log</string>
</dict>
</plist>
```

Load it with `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/factory.project.plist`, try it now with `launchctl kickstart gui/$(id -u)/factory.project`, and remove it with `launchctl bootout gui/$(id -u)/factory.project`.

`npx --no-install` runs the copy installed in the project and downloads nothing.
