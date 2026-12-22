---
name: ticket
description: File a factory ticket from one line.
argument-hint: <one line>
disable-model-invocation: true
---

File a ticket in this repository for: $ARGUMENTS

`factory` below means `commands.tickets` in `factory.config.json`, or `factory` when unset. If there is no `factory.config.json`, say so and stop. If the line above is empty, ask what the ticket is for.

1. Read the tickets folder's `README.md` for the format, and `factory list` for existing epics and duplicates. If an open ticket already covers this, name it and stop.
2. `factory new <type> <priority> "<epic>" "<title>"`.
3. In the new JSON file, write `what` and `criteria` that someone could check, plus `startHere` if a quick search finds the right files.
4. `factory recommend <id> <agent>/<model>[/<effort>] "<why>"`.
5. Reply with the id and the criteria. Do not start the work.
