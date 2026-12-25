<!-- factory:start v1 -->
# Tickets

Every feature, bug and chore is one JSON file in this folder, named `{{prefix}}-<number>-<slug>.json`. `BOARD.md` is generated from them: edit the tickets, not the board. Text outside the factory markers in this file is yours; `factory upgrade` rewrites the rest.

## A ticket

```json
{
  "id": "{{prefix}}-002",
  "title": "Export a report as CSV",
  "type": "feature",
  "status": "ready",
  "priority": "P2",
  "epic": "Reporting",
  "created": "2026-01-15",
  "what": "People need the report in a spreadsheet. Add a CSV export beside the existing view.",
  "startHere": ["src/report.ts"],
  "criteria": [{ "checked": false, "text": "Exported rows match the rows on screen." }],
  "verify": ["Run the report tests."],
  "recommended": { "agent": "claude", "model": "sonnet", "effort": "medium", "why": "Small change with a clear check." }
}
```

| Field | Holds |
|---|---|
| `what` | The change wanted and why |
| `criteria` | What must be true for the ticket to be done. A run releases only when all are ticked |
| `startHere` | A few paths or symbols, so the agent doesn't have to search for them |
| `verify` | Focused commands or manual checks |
| `scope` | Limits: what not to touch |
| `dependsOn` | Ids of tickets that must close first. The queue skips this one until then |
| `proposes` | For a ticket that plans others: the tickets to create when it is approved, each with `key`, `title`, `what`, `criteria` and `dependsOn` (keys or ids). `[]` says that none should follow |
| `from` | The plan that proposed this ticket. Set for you |
| `criteria[].proof` | What shows that a criterion holds: a test, or what was run and seen |
| `recommended` | The agent, model and effort to run it with, and why. The model is an alias or a full model id. Every open ticket has one |
| `notes` | Dated decisions and handoffs |
| `source` | Where an imported ticket came from: `{ "kind": "github", "url": "…" }`. Written by `{{tickets}} import github`, which skips that issue afterwards |

`type` is `feature`, `bug` or `chore`. `priority` is `P1` to `P3`. `status` is `backlog`, `ready`, `in-progress`, `done` or `wontfix`.

A good ticket can be read cold: one outcome, criteria someone could check, and enough pointers to start without asking.

- One outcome per ticket. At 7 or more criteria, split it: large tickets rarely pass the first time.
- Every ticket has criteria, and each one is something a reader can check: a behaviour, an output or a command that passes.
- When the result is a plan for other tickets, add the criterion "The build tickets are proposed." Approving the plan then creates them from `proposes`.
- When a person has to look at the result or choose between options, make the last criterion "The owner approves the result.", or "The owner approves one of the options." Without it the run finishes and nobody is asked.
- Avoid "works well", "looks good" or "as expected". Say what happens, with the input and the result.

## Commands

| Command | Does |
|---|---|
| `{{tickets}}` | Show the board and rewrite `BOARD.md` |
| `{{tickets}} next` | The ticket to work on now |
| `{{tickets}} show <id> --brief` | One ticket, short form |
| `{{tickets}} new <type> <priority> "<epic>" "<title>"` | Create a ticket |
| `{{tickets}} draft "<one line>"` | An agent proposes a ticket; nothing runs it until you accept |
| `{{tickets}} import github` | Copy open issues into drafts |
| `{{tickets}} accept <id>` | Make a draft ready |
| `{{tickets}} split <id>` | Create the tickets a finished plan proposes, when approving it did not; `--none` when none are needed |
| `{{tickets}} recommend <id> <agent>/<model>[/<effort>] "<why>"` | Set who should run it |
| `{{tickets}} note <id> "<text>"` | Add a dated note |
| `{{tickets}} move <id> <status> [version]` | Change status |
| `{{run}} --once` | Give the next ticket to an agent |
| `{{verify}} <kind> <files>` | A focused check, with a short result and a full log |

## Choosing an agent

| Work | Start with |
|---|---|
| Investigation, profiling, data correctness, or a change across several systems | The strongest model you have, `high` effort |
| A feature or fix with a clear check, in a pattern already set | A mid-sized model, `medium` effort |
| Small mechanical changes | The cheapest model that has passed similar tickets |

Revise the choice when a run shows otherwise.

## For agents

- Answer "what's next?" from the board, not from memory.
- Read a ticket with `show` before working on it, and work to its criteria.
- Record decisions and scope changes that matter later with `note`.
- Tick a criterion only after verifying it.
- Found something outside the ticket? File a new one (`ready` if clear and needed soon, else `backlog`) and say its id. If it blocks another ticket, set `dependsOn`.
- Won't do it: `{{tickets}} move <id> wontfix`, with the reason in a note.
- After editing a ticket file by hand, run `{{tickets}}` so the board is current.
<!-- factory:end -->
