# Importing GitHub issues

```sh
factory import github                        # open issues, 30 at most
factory import github --label bug --limit 10
factory import github 12 15                  # these issues
factory import github --dry-run              # show what would be made
```

It needs the [GitHub CLI](https://cli.github.com), signed in (`gh auth login`), and reads the repository `gh` finds from where the project is. It only reads: nothing is commented on, labelled or closed, and later changes to an issue are not copied.

## Always a draft

Each issue becomes a **draft**, and nothing runs a draft until you `factory accept <id>`. There is no option to import a ticket that is ready. On a public repository anyone can write an issue, and a ticket's text goes to an agent that has a shell.

Read the whole ticket (`factory show <id>`) before you accept it. Also read it before `factory draft --edit <id>`, which gives its text to an agent to revise. HTML comments, control characters and invisible characters are removed on import, so hidden instructions do not come along; visible ones are yours to catch.

## What goes where

| Ticket field | From the issue |
|---|---|
| `title` | The title, on one line |
| `what` | The body without HTML comments and task-list items; the title when that leaves nothing |
| `criteria` | Task-list items (`- [ ] …`), all unchecked. Items inside code fences stay in `what` |
| `type` | The first label that equals a configured type, ignoring case; otherwise the first configured type |
| `priority` | A label that equals a configured priority, such as `P1` or `priority: P1`; otherwise the last one |
| `epic` | `GitHub` |
| `recommended` | The default agent. Change it with `factory recommend` |
| `source` | The issue's URL |

An issue without a task list gets no criteria: write some in the ticket's file before accepting.

## Running it again

An issue whose URL is already on a ticket in this checkout, closed tickets included, is skipped. To drop an imported draft for good, use `factory move <id> wontfix` rather than deleting the file.

`--json` prints `{ "created": [{ "id", "title", "url" }], "skipped": [{ "url", "reason" }], "dryRun" }`. On a dry run `id` is `null`, as none has been taken.
