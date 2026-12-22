## Tickets

Work is tracked as one JSON file a ticket in `{{folder}}/`. Format and commands: `{{folder}}/README.md`.

### Before you change anything

- Find the ticket: `{{tickets}} next`, or `{{tickets}} show {{prefix}}-<n> --brief`.
- No ticket? Create one (`{{tickets}} new <type> <priority> "<epic>" "<title>"`), write `what` and `criteria`, recommend an agent for it, then `{{tickets}} move <id> in-progress`. A question, a discussion or a one-line doc fix needs none.
- Work on one ticket. Anything else you find (a bug, a gap, an idea) goes in a new ticket: tell the person its id instead of fixing it.

### While you work

- Keep context small. Search first, then read the lines you need, not whole files. Send long command output to a log file outside the repository and read its end.
- Check what you changed with focused commands: `{{verify}} <kind> <files>`. Stop once they pass.
- Read each screenshot once. Prefer a text check where one will do.
- Never use a port listed in `ports.reserved` in `factory.config.json`: the person's own server may be there.
- Tick a criterion (`checked: true`) only after you have verified it.

### Before you finish

- Run the project's typecheck and lint once. They are cheap, and their errors are a common reason finished work fails the full check.
- If you can't go on without a decision or something you don't have, say you are blocked and ask one clear question. Don't guess.

**Started by `{{run}}`:** the runner owns ticket status, Git, the version and the release. Don't commit, branch, push or move the ticket. Leave the full check (the gate) to it.

**Working by hand:** run every `gate` command in `factory.config.json`, then `{{tickets}} move <id> done`, adding the release version if the project has one. Commit only if you were asked to.
