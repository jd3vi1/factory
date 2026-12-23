# Designs

A design ticket asks an agent to draw screens instead of building them. You look at the drawing, ask for changes or approve it, and only then is the real ticket built from it.

## Turn it on

```json
"designs": {
  "folder": "designs",
  "command": "npm run designs {name}",
  "check": [{ "name": "pictures", "run": ["npm", "run", "designs", "{name}"] }],
  "agent": "claude/opus/high"
}
```

`folder` and `command` are required: where designs are kept, a folder for each, and how a person exports one. `check` and `agent` are optional. Without `designs`, nothing here applies.

## Make a design

| You want | Run |
|---|---|
| The design a ticket is missing | `factory design T-012` |
| The designs all open tickets are missing | `factory design --missing` |
| A design first, for a ticket that names none | `factory design T-012` |
| A design done again | `factory design T-012 "Lead with the total"` |

The board has the same: **Make its design** on a ticket that is missing one, **Design it first** or **Redo the design** under **More**, and **Design what is missing** under all actions.

A ticket is missing a design when an open criterion says it is `exported to designs/<name>/` (or made with `/design`) and that folder is not there. Each command creates a design ticket, puts the folder first in the original ticket's `startHere`, and makes the original wait for it. When a ticket depends on another that is being designed too, its design waits for that one, so that they match.

## Draw, look, approve

1. `factory run <design ticket>`, or **Build** on the board. The agent makes a page and a picture for each screen, and a `README.md` that says what they show.
2. The ticket then waits for you with the pictures on it. `factory review <id> --open` opens them from the terminal.
3. `factory changes <id> "<what to change>"` and another run has it redrawn, as often as you like. `factory approve <id>` and another run finishes it without an agent: it is released, or waits to be merged, as your other tickets do.
4. The original ticket can now be built. It cannot start before, because its design is not on main.

`factory run` on its own stops at the first ticket that waits for approval. To have several drawn, name them with `--parallel`.

## What is different from other tickets

- **Only its folder may change.** `"design": "designs/checkout/"` in the ticket's file says which, and is read from main. A change anywhere else goes back to the agent.
- **`designs.check` runs instead of the gate and the quick check.** Nothing that they test can have changed. The folder must also hold a page or a picture.
- **Only you can approve.** If the agent ticks the approval itself, it is unticked.
- **It has its own instructions** instead of `prompt.rules`. They point to your guide and to `designs/README.md`, so describe your file format there.
- **It is released like any ticket,** with a version when the project has one.

To have something drawn that no ticket builds yet, make a ticket yourself with `design` set to its folder and a criterion "The owner approves the design."
