# Demo

To click through the board instead, with a ticket in every state, run `npm run example` ([docs/ui.md](ui.md#an-example-to-try)).

`demo/run.mjs` makes a throwaway project, has the real CLI run five small tickets on it, and prints what happened. It needs a clone of this repository (the npm package does not ship it), Git and `npm ci`.

```sh
node demo/run.mjs                          # the stub agent: free, no network, seconds
node demo/run.mjs --agent claude           # a real agent, see below
```

| Option | Default | |
|---|---|---|
| `--agent stub\|claude\|codex\|agy` | `stub` | Who builds the tickets |
| `--model <m>`, `--effort <e>` | the agent's own | Passed to `factory run` |
| `--budget <usd>` | 5 with a real agent, none with the stub | Passed to `factory run` |
| `--parallel <n>` | 3 | Tickets at once |
| `--mode local\|pr\|merge` | `local` | `git.mode` of the throwaway project. `pr` pushes the branches to a local bare remote; no pull request is or can be opened |
| `--keep` | off | Keep the folder. It is also kept when something failed |
| `--json` | off | Results as one JSON object on stdout; the run's output goes to stderr. Unknown values are `null` |

The project is a tiny dependency-free Node library with five independent tickets (slugify, duration format, CSV line, LRU cache, semver comparison), in a fresh temporary folder with a local bare remote. Its gate requires a test file for every module and runs `node --test`. The script sets an invented Git identity and changes only settings local to that project; it never calls GitHub. The exit status is 0 only when every ticket finished and passed the held-back tests.

## The stub run

**The stub agent is a script, not a model.** It writes prepared, correct code, except that its first CSV parser has a planted bug so that you can see the gate catch it and the retry fix it. Its times, token counts, costs and pass rate are made up and mean nothing. It only shows how the loop behaves.

Trimmed output of one run (other tickets' progress left out):

```
Demo project: /tmp/factory-demo-XXXXXX/work
The stub agent is a script, not a model: it writes prepared answers. Its times, costs and pass rate mean nothing.
...
[T-003] Created /tmp/factory-demo-XXXXXX/work/.claude/worktrees/ticket-T-003.
[T-003] Running T-003 — Parse one line of CSV with quoted fields (Stub agent, stub-echo, …)
[T-003] Running the gate (log: /tmp/factory-demo-XXXXXX/work/.claude/worktrees/ticket-T-003/.cache/ticket-runs/T-003/check.log)
[T-003] ✖ Gate failed at test in 0s.
[T-003] Retrying T-003 with the gate failure.
[T-003] Running T-003 — Parse one line of CSV with quoted fields (Stub agent, stub-echo, …, retry 1 of 1)
[T-003] Running the gate (log: /tmp/factory-demo-XXXXXX/work/.claude/worktrees/ticket-T-003/.cache/ticket-runs/T-003/check.log)
[T-003] ✔ Gate passed in 0s.
[T-003] ✔ T-003 is committed on stub/T-003. When you are ready, merge it: git switch main && git merge --no-ff stub/T-003
...

Parallel run
✔   T-001  finished: finished on stub/T-001
✔   T-002  finished: finished on stub/T-002
✔   T-003  finished: finished on stub/T-003
✔   T-004  finished: finished on stub/T-004
✔   T-005  finished: finished on stub/T-005

ticket  attempts  first-pass  gate  held-back  agent min  cost
T-001   1         yes         pass  pass       0.02       ≈0.009 usd
T-002   1         yes         pass  pass       0.02       ≈0.009 usd
T-003   2         no          pass  pass       0.03       ≈0.019 usd
T-004   1         yes         pass  pass       0.02       ≈0.009 usd
T-005   1         yes         pass  pass       0.02       ≈0.009 usd

T-003 was retried. The second attempt was told:
  ✖ failing tests:
  test at test/csv.test.js:5:1
  ✖ csv (1.040416ms)
    AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:
    + actual - expected
      [
    +   'say hi',
    -   'say "hi"',
        'x'
      ]

Completed:        5/5
First-pass rate:  4/5 (80%)
Wall-clock time:  0.10 min
Agent time:       0.10 min, summed over tickets
Cost:             ≈0.057 usd
Person needed:    0 time(s), not counting your review of the branches

5 branches ready for review.

The stub agent is a script, not a model: it writes prepared answers. Its times, costs and pass rate mean nothing.
```

## Reading the table

| Column | Meaning |
|---|---|
| attempts | Agent runs recorded on the ticket |
| first-pass | Finished on the first attempt |
| gate | What the project's gate said about the last attempt |
| held-back | Tests the agent never sees (`demo/held-back/`), run afterwards on the finished branch. They check only what the ticket states |
| agent min | Time the agent ran, all attempts |
| cost | What was recorded, with its unit; `≈` means estimated from token counts |

`unknown` means nothing was recorded. It is not zero, and a total with an unknown part is unknown. **Wall-clock time** is the whole `factory run`; **agent time** adds up every ticket's, so with tickets in parallel it can be the larger one. **Person needed** counts tickets that did not finish or stopped to ask something. It does not count you reading and merging the branches, which in `local` and `pr` mode is still your job.

The gate and the agent's own tests can agree and both be wrong. That is why `held-back` is a separate column.

## With a real agent

The agent CLI must be installed and signed in. **The run spends your own usage**: your subscription allowance or your API bill, for at least five agent runs and up to ten with retries.

```sh
node demo/run.mjs --agent claude --keep
```

`--budget` stops an attempt from starting when the rest is not likely to cover it. It does not cut off one that is running, so treat it as a guard, not a hard cap. The demo assumes 0.75 USD an attempt until three have a recorded cost. It counts USD only: an agent that reports another unit, or none, is counted at that assumption, and its real spend can differ.

The factory works inside the temporary folder. The agent CLI keeps its own session logs and settings where it always does. Delete a kept folder when you are done with it; its path is printed.

## Results with a real agent

One run on 2026-12-23: `--agent claude --budget 5`, Claude Sonnet 5.6 at medium effort, three tickets at a time, on a busy laptop.

```
ticket  attempts  first-pass  gate  held-back  agent min  cost
T-001   1         yes         pass  pass       0.42       0.092 usd
T-002   1         yes         pass  pass       0.22       0.037 usd
T-003   1         yes         pass  pass       0.37       0.062 usd
T-004   1         yes         pass  pass       0.23       0.046 usd
T-005   1         yes         pass  pass       0.33       0.062 usd

Completed:        5/5
First-pass rate:  5/5 (100%)
Wall-clock time:  0.78 min
Agent time:       1.57 min, summed over tickets
Cost:             0.299 usd
Person needed:    0 time(s), not counting your review of the branches
```

The cost is what Claude Code reported, at API prices. This is one run of five very small, precisely written tickets, so it shows that the loop works, not how often it succeeds on real work. No ticket failed its gate, so it does not show a retry; the stub run does.

## Compared with working by hand

The demo's tickets are too small to say much about your work. To compare in your own project, write a few real tickets, note how long similar ones took you by hand, run them with `factory run`, and look at:

- `factory usage`: runs, agent time, tokens and cost by ticket and by agent and model.
- `factory summary`: what the last `factory run --unattended` did. Other runs do not write one.

Count your own time too: writing the tickets, answering questions, and reviewing and merging the branches.
