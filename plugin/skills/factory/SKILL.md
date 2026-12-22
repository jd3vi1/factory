---
name: factory
description: Use when starting, picking, filing or finishing work in a repository that has factory.config.json, which keeps its tickets as JSON files. Covers the ticket loop, the commands, what a queue run owns and when to stop and ask.
---

# Factory tickets

Applies only when the repository has `factory.config.json` at its root. The project's own guide (usually `AGENTS.md`) comes first where the two differ. The ticket format is in the tickets folder's `README.md` (by default `docs/tickets/README.md`).

## The command

`factory` below means `commands.tickets` in `factory.config.json` (for example `pnpm tickets` or `npm run tickets --`), or `factory` when that is unset. If it is not found, try `node_modules/.bin/factory`. Never run `npx factory` in a project that has not installed it: that downloads an unrelated package. If it is not installed, say so.

## The loop

1. Find the ticket: `factory next`, or `factory show <id> --brief`.
2. No ticket for this work? `factory new <type> <priority> "<epic>" "<title>"`, write `what` and `criteria` in its JSON file, then `factory recommend <id> <agent>/<model>[/<effort>] "<why>"`. A question, a discussion or a one-line doc fix needs none.
3. `factory move <id> in-progress`.
4. Do that ticket only. File anything else you find as a new ticket and say its id. Record decisions with `factory note <id> "<text>"`.
5. Tick a criterion (`checked: true`) only after you have verified it.
6. Run every `gate` command in `factory.config.json`. When all pass and all criteria are ticked: `factory move <id> done`, adding the release version if the project has one. Commit only if the user asked you to.

## Started by the runner

If your prompt says a runner started you on a ticket, it owns ticket status, Git, the version number and the release. Do not move the ticket, commit, branch or push, and leave the full gate to it. Return ready or blocked as the prompt says.

## Stop and ask

- A criterion needs a decision, a credential or anything you do not have.
- A criterion, test or check would have to be weakened or removed to pass.
- The next step would change `factory.config.json`, merge or push, and the user did not ask for it.
- A criterion waits for the owner's approval: list what to check with `factory review <id> add <path> "<what to check>"` and leave it unticked. Do not run `factory approve` yourself.
