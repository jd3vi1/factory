/** What `factory` accepts. Help, completion and option parsing are all built from this. */
import { basename, join } from 'node:path';
import type { Context } from '../context.ts';
import { GROUPS } from '../settings/settings.ts';
import { vocabulary } from '../tickets/schema.ts';
import { HELP_OPTION, type Cli, type Command, type Option } from './help.ts';

const epic: Option = { name: 'epic', arg: 'text', desc: 'Only tickets whose epic contains this text, e.g. design.' };
const json: Option = { name: 'json', desc: 'Print JSON instead of text.' };
const field: Option = {
  name: 'field', arg: 'name', desc: 'With --json, print one field only.',
  values: ['what', 'startHere', 'criteria', 'verify', 'scope', 'recommended', 'recentNotes', 'agentUsage', 'status', 'version', 'path'],
};

/** The `run` command, also a CLI of its own when the project types it differently (`pnpm tickets:run`). */
function runSpec(ctx: Context) {
  const { paths, agents } = ctx.config;
  const { prefix } = vocabulary(ctx.config);
  const { run, tickets } = ctx.commands;
  const list = Object.values(ctx.providers);
  const providerIds = list.map((p) => p.id);
  const models = [...new Set(list.flatMap((p) => Object.keys(p.models)))];
  const efforts = [...new Set(list.flatMap((p) => p.efforts))];
  const command: Command = {
    name: 'run',
    invoke: run,
    summary: 'Run the ticket queue with an agent: it builds each ticket, passes the gate, then merges, tags and publishes.',
    positionals: [{ name: 'id', desc: `Run only this ticket, e.g. ${prefix}141 or 141, in any status that isn't closed, or several in order, e.g. 141 142 ${prefix}143 or 141,142 (closed ones are skipped, a failure stops that one). Implies --once for each. Without it the runner takes the queue in order.`, values: 'ticket', optional: true, rest: true }],
    options: [
      { name: 'once', desc: 'Stop after one ticket.' },
      { name: 'worktree', desc: 'Run the batch in one git worktree, ticket after ticket, merging each into main. A stopped ticket resumes in its saved checkout. Your checkout is never switched. Needs tickets (141,142) or --epic.' },
      { name: 'parallel', arg: 'n', desc: 'Run up to n tickets at once, each in its own worktree. Works with an epic, a list of tickets or the whole queue. A ticket waits for what it depends on to reach main.' },
      { name: 'rerun', desc: 'Run the agent again on a ticket whose last run stopped blocked, without asking. Otherwise a terminal asks first and a script stops.' },
      { name: 'wait', desc: 'When an agent is out of usage, wait for its limit to reset instead of stopping (agents.limits.wait).' },
      { name: 'epic', arg: 'text', desc: 'Only tickets whose epic contains this text, e.g. design, or any of several, e.g. design,search. Parks a checked-out ticket outside that epic. Ignored when you name a ticket.' },
      { name: 'provider', arg: 'name', desc: 'The agent CLI to run.', values: providerIds },
      { name: 'agent', arg: 'name', desc: 'Alias of --provider.', values: providerIds },
      { name: 'model', arg: 'alias|id', desc: 'The model: an alias or a full model id.', values: models },
      { name: 'effort', arg: 'level', desc: 'Reasoning effort, checked against the agent’s levels.', values: efforts },
      { name: 'handoff', arg: 'agent[/model[/effort]]', desc: 'Continue the ticket branch you are on (or the named ticket\'s branch) with another agent, keeping its commits and uncommitted work. The branch is renamed to the new agent. Also works on one named ticket with --parallel.', values: providerIds },
      { name: 'unattended', desc: 'Never ask anything: each ticket runs in a worktree, one that needs a person is left with its question, and a summary is written. Exit 0 clean, 1 error, 2 tickets wait for a person, 3 budget reached.' },
      { name: 'budget', arg: 'amount', desc: 'Stop before a ticket the rest of this amount is not likely to cover. In budget.unit, usd unless configured.' },
      { name: 'retries', arg: 'n', desc: 'Agent reruns after a failed gate or an incomplete release, with the failure in the prompt; 0 stops at once. A failed quick check has its own allowance (quickCheckRetries).', default: '1', values: ['0', '1', '2', '3'] },
    ],
    notes: [
      ...list.map((p) =>
        `--provider ${p.id}: ${p.name}. Models ${Object.entries(p.models).map(([alias, { id }]) => `${alias} (${id})`).join(', ')}; default ${p.defaultModel}, ${p.defaultEffort} effort.`),
      `A ticket's recommended agent, model and effort (${tickets} recommend) apply unless --provider names another agent, which then runs with its own defaults; --model and --effort override either. Without a recommendation the default provider is ${agents.default}.`,
      `A ticket branch (<provider>/${prefix}<n>) resumes with its own provider; --handoff passes it to another agent, for example when the first is out of limits.`,
      'OpenCode\'s model ids hold slashes, so its effort follows a #, as in --handoff opencode/<provider>/<model>#high.',
      ...paths.log ? [`The runner opens the ${basename(paths.log)} log entry; the agent fills it in.`] : [],
    ],
    examples: [`${run} 141,142 --worktree`, `${run} --epic design --worktree`, run, `${run} ${prefix}141`, `${run} 141 --provider claude --model opus --effort high`, `${run} --once`, `${run} --epic design --retries 0`, `${run} --handoff claude`],
  };
  return command;
}

export function factoryCli(ctx: Context): Cli {
  const { prefix, statuses, types, priorities } = vocabulary(ctx.config);
  const { tickets: t, verify } = ctx.commands;
  const id = { name: 'id', desc: `Ticket id, e.g. ${prefix}141.`, values: 'ticket' } as const;
  const status: Option = { name: 'status', arg: 'status', desc: 'Only tickets with this status.', values: statuses };
  const models = Object.entries(ctx.providers).flatMap(([agent, p]) => Object.keys(p.models).map((model) => `${agent}/${model}`));
  const content: Option[] = [
    { name: 'what', arg: 'text', desc: 'What it is about and why.' },
    { name: 'criterion', arg: 'text', many: true, desc: 'Something that is true when it is done. Give it once for each; together they are the whole list.' },
    { name: 'depends', arg: 'ids', desc: 'The tickets it waits for, e.g. 141,142. "" for none.' },
  ];
  const commands: Command[] = [
    {
      name: 'list', aliases: ['all'], summary: `Every ticket, grouped by status. Also rewrites ${ctx.config.paths.board}.`,
      options: [epic, status], examples: [`${t} list --status backlog`, `${t} --epic design`],
    },
    {
      name: 'next', summary: 'The ticket to work on: in progress first, then the top ready one.',
      options: [epic, { name: 'brief', desc: 'The short form; this is the default.' }, { name: 'full', desc: 'Print the whole ticket.' }, json, field],
      examples: [`${t} next --epic design`],
    },
    {
      name: 'show', summary: 'One ticket.', positionals: [id],
      options: [{ name: 'brief', desc: 'The short form.' }, json, field],
      examples: [`${t} show ${prefix}141 --brief`, `${t} show ${prefix}141 --json --field verify`],
    },
    {
      name: 'usage', summary: 'Agent runs, time, tokens and cost by ticket and by agent/model.',
      options: [epic, { name: 'suggest', desc: 'What the recorded runs suggest changing: agents by kind of work, and prompt rules.' }, json],
    },
    {
      name: 'note', summary: 'Add a dated line to a ticket’s notes.',
      positionals: [id, { name: 'text', desc: 'The note.', rest: true }],
      examples: [`${t} note ${prefix}141 "Chose source X: its terms allow it"`],
    },
    {
      name: 'review', summary: 'What the owner must open and check, or add a file to that list.',
      positionals: [id, { name: 'add', desc: '`add`, then a path and what to check.', values: ['add'], optional: true }, { name: 'path', values: 'file', optional: true }, { name: 'what', rest: true, optional: true }],
      options: [{ name: 'open', desc: 'Open the files with the OS default app.' }],
      examples: [`${t} review ${prefix}141 --open`, `${t} review ${prefix}141 add docs/x.md "Check the tone"`],
    },
    {
      name: 'diff', summary: 'What a ticket’s branch changes: its files, or one file’s changes.',
      positionals: [id, { name: 'path', desc: 'One of those files, from the project’s root.', optional: true }], options: [json],
      examples: [`${t} diff ${prefix}141`, `${t} diff ${prefix}141 src/search.ts`],
    },
    {
      name: 'answer', summary: 'Answer the question a ticket waits on; the next run reads it. A plain yes to a question that asks for your approval approves the work; one that asks which option needs its name.',
      positionals: [id, { name: 'text', desc: 'Your answer.', rest: true }],
      examples: [`${t} answer ${prefix}141 "Use the first option"`],
    },
    {
      name: 'approve', summary: 'Owner approves: ticks the ticket’s owner-approval criteria, and creates the tickets a plan proposes. To choose between options, use answer.', positionals: [id],
      options: [{ name: 'only', arg: 'keys', desc: 'Create only these of the proposed tickets, e.g. A,B.' }],
      examples: [`${t} approve ${prefix}141`, `${t} approve ${prefix}141 --only A,B`],
    },
    {
      name: 'split', summary: 'Create the tickets a finished plan proposes, when approving it did not.', positionals: [id],
      options: [{ name: 'only', arg: 'keys', desc: 'Only these of them, e.g. A,B. The others are turned down.' }, { name: 'none', desc: 'No ticket should follow from it.' }],
      examples: [`${t} split ${prefix}141`, `${t} split ${prefix}141 --none`],
    },
    {
      name: 'changes', summary: 'Owner asks for changes: the next run gives them to the agent.',
      positionals: [id, { name: 'text', desc: 'What to change.', rest: true }],
    },
    {
      name: 'recommend', summary: 'Set the agent and model a run uses for a ticket.',
      positionals: [id, { name: 'agent/model[/effort]', desc: 'For example claude/opus/high.', values: models }, { name: 'why', desc: 'One line of reasoning.', rest: true }],
      examples: [`${t} recommend ${prefix}024 claude/opus/high "Profiling-heavy"`],
    },
    {
      name: 'handoff', summary: `Pass a ticket branch to another agent, keeping its work. \`${ctx.commands.run} --handoff\` does this and continues the run.`,
      positionals: [id, { name: 'agent[/model[/effort]]', desc: 'For example claude or claude/opus/high.', values: models }],
      notes: ['A run that waits for a usage limit goes on at once with the other agent, wherever it was started. One that is being worked on has to be stopped first.'],
      examples: [`${t} handoff ${prefix}157 claude`],
    },
    {
      name: 'new', summary: 'Create a ticket.',
      positionals: [
        { name: 'type', values: types }, { name: 'priority', values: priorities },
        { name: 'epic', desc: 'The epic name; quote it if it has spaces.' }, { name: 'title', rest: true },
      ],
      options: [...content, { name: 'ready', desc: 'A run may take it at once. Otherwise it goes to the backlog.' }],
      notes: ['Then recommend an agent for it. What it leaves out, such as startHere and verify, is filled in the ticket’s JSON.'],
      examples: [`${t} new feature P2 "Search" "Title here"`, `${t} new bug P1 "Search" "Title here" --what "Why" --criterion "It finds accents" --ready`],
    },
    {
      name: 'edit', summary: 'Change what a ticket says. Not while a run works on it, or once its work has begun.', positionals: [id],
      options: [
        { name: 'title', arg: 'text', desc: 'Its title.' }, { name: 'type', arg: 'type', desc: 'Its type.', values: types },
        { name: 'priority', arg: 'priority', desc: 'Its priority.', values: priorities }, { name: 'epic', arg: 'text', desc: 'The epic it belongs to.' },
        ...content, { name: 'add-criterion', arg: 'text', many: true, desc: 'One more criterion, after those there are.' },
      ],
      notes: ['What you leave out stays as it is. A criterion keeps its tick while its words stay the same.'],
      examples: [`${t} edit ${prefix}141 --title "A shorter title" --priority P1`, `${t} edit ${prefix}141 --add-criterion "It works offline"`, `${t} edit ${prefix}141 --depends 139,140`],
    },
    {
      name: 'draft', summary: 'An agent reads the repository and proposes a ticket. Nothing runs it until you accept it.',
      positionals: [{ name: 'text', desc: 'One line saying what you want; with --edit, what to change.', rest: true }],
      options: [
        { name: 'agent', arg: 'agent[/model[/effort]]', desc: `Who drafts, for example claude/sonnet. Default ${ctx.config.agents.default}.`, values: models },
        { name: 'epic', arg: 'text', desc: 'Put the ticket in this epic.' },
        { name: 'type', arg: 'type', desc: 'Make it this type.', values: types },
        { name: 'edit', arg: 'id', desc: 'Revise this draft instead of writing a new one.', values: 'ticket' },
      ],
      examples: [`${t} draft "Export the report as CSV"`, `${t} draft --edit ${prefix}141 "Leave the totals out"`],
    },
    {
      name: 'design', summary: 'Make the ticket that draws a design another ticket needs, or redraws it. You approve the drawing before anything is built from it.',
      positionals: [{ ...id, optional: true }, { name: 'changes', desc: 'What to change in a design that is there already, or what to mind in a new one.', rest: true, optional: true }],
      options: [
        { name: 'missing', desc: 'For every open ticket whose design is missing, instead of one.' },
        { name: 'folder', arg: 'path', desc: 'Which design to redo, when the ticket names several.', values: 'file' },
      ],
      notes: ['It draws into the folder the ticket\u2019s criteria name under `designs.folder`, or a new one when they name none.'],
      examples: [`${t} design ${prefix}141`, `${t} design --missing`, `${t} design ${prefix}141 "Lead with the total; drop the side panel"`],
    },
    {
      name: 'import', summary: 'Copy open GitHub issues into drafts, using gh. Nothing runs one until you accept it.',
      positionals: [{ name: 'github', desc: 'The tracker to read; only github.', values: ['github'] }, { name: 'numbers', desc: 'Only these issues, e.g. 12 15.', rest: true, optional: true }],
      options: [
        { name: 'label', arg: 'text', desc: 'Only issues with this label.' },
        { name: 'limit', arg: 'n', desc: 'At most this many issues (default 30).' },
        { name: 'dry-run', desc: 'Report what would be made and write nothing.' },
        json,
      ],
      notes: [`It never writes to GitHub. An issue is a stranger's text: read each draft before ${t} accept.`],
      examples: [`${t} import github --label bug --dry-run`, `${t} import github 12 15`],
    },
    { name: 'accept', summary: 'Accept a draft, or approve a ticket\'s plan; either makes it ready to run.', positionals: [id] },
    {
      name: 'move', summary: 'Change a ticket’s status.',
      positionals: [id, { name: 'status', values: statuses }, { name: 'version', desc: 'The release that finished it, when the status is done.', optional: true }],
      examples: [`${t} move ${prefix}141 in-progress`, `${t} move ${prefix}141 done 2.0.44`],
    },
    runSpec(ctx),
    {
      name: 'verify', invoke: verify, summary: 'Run one focused check, keeping its full log on disk.',
      positionals: [{ name: 'kind', values: Object.keys(ctx.config.verify.commands) }, { name: 'arguments', rest: true, optional: true }],
    },
    { name: 'ports', summary: 'Check that the ports in ports.probe are free.', positionals: [{ name: 'name', values: Object.keys(ctx.config.ports?.probe ?? {}), rest: true, optional: true }] },
    { name: 'gate', summary: 'Run the gate alone, without a ticket.' },
    {
      name: 'merge', summary: `Merge finished tickets into ${ctx.config.git.main}: their pull requests with gh, or their branches here. Checks a branch again when ${ctx.config.git.main} has moved.`,
      positionals: [{ ...id, rest: true }],
      options: [{ name: 'release', desc: 'With release.when "after-merge": release them afterwards.' }],
    },
    { name: 'release', summary: 'With release.when "after-merge": release the finished tickets that have reached main.' },
    {
      name: 'sync', summary: `Bring in what is new on ${ctx.config.git.remote}, so the board shows tickets changed elsewhere. Pushes nothing.`,
      notes: ['Ticket edits not committed yet are committed first. Any other uncommitted change to a file Git tracks stops it, and so does a run in the same checkout.'],
    },
    { name: 'summary', summary: 'What the last unattended run did.', options: [json] },
    { name: 'verify-main', summary: 'Run the afterRelease checks on main, in a worktree of their own, filing a ticket for a new failure.' },
    { name: 'status', summary: 'What each run is doing, in this checkout and its worktrees.', options: [json] },
    {
      name: 'stop', summary: 'Stop the run of a ticket, wherever it was started. It does what Ctrl-C does there: the work so far is kept.', positionals: [{ ...id, rest: true }],
      notes: ['Other tickets of a --parallel run go on. A run that works through the queue in one checkout ends with the ticket it is on.'],
      examples: [`${t} stop ${prefix}141`],
    },
    { name: 'agents', summary: 'How much of each agent’s usage is left, and whether it can take work.', options: [json] },
    {
      name: 'settings', summary: 'Read and change the settings, as the board does. A change is checked, then committed by itself.',
      positionals: [{ name: 'key', desc: 'For example git.mode. Without it, all of them.', values: GROUPS.flatMap(({ fields }) => fields.map(({ key }) => key)), optional: true }, { name: 'value', desc: 'The new value. Several for a list or for commands, each quoted.', rest: true, optional: true }],
      options: [{ name: 'default', desc: 'Put this setting back to its default.' }, json],
      examples: [`${t} settings`, `${t} settings agents.default codex`, `${t} settings gate "lint: npm run lint" "test: npm test"`, `${t} settings budget.perRun --default`],
    },
    {
      name: 'ui', summary: 'The board in the browser: answer, edit and run tickets. Served on this computer only, until Ctrl-C.',
      options: [{ name: 'port', arg: 'n', desc: 'Port on 127.0.0.1. Default 4747, or a free one when that is taken.' }, { name: 'open', desc: 'Open it with the OS default app.' }, { name: 'read-only', desc: 'Show the board without letting the page change anything.' }, { name: 'allow-host', arg: 'name', desc: 'Also answer to this name, for an HTTPS proxy in front of it. Everything then needs the key, which is kept between starts.' }, { name: 'update', arg: 'command', desc: 'Ask npm every hour for a newer factory and offer it on the page, which installs it with this command and restarts. {version} stands for the version.' }],
      examples: [`${t} ui --open`, `${t} ui --port 5050`],
    },
    {
      name: 'live', summary: 'The OpenCode server behind the live view: whether it is up and where. Live runs start it themselves.',
      options: [
        { name: 'start', desc: 'Start it now.' }, { name: 'open', desc: 'Open it in the browser, signed in.' },
        { name: 'stop', desc: 'Stop it, unless a run is using it.' }, { name: 'force', desc: 'With --stop: stop the runs that use it too.' },
      ],
      examples: [`${t} live`, `${t} live --open`],
    },
    { name: 'notify', summary: 'Send a test notice, as factory ui does when an agent runs out of usage or can work again.' },
    {
      name: 'init', summary: 'Set up this folder. It only adds, and asks nothing.',
      options: [
        { name: 'yes', desc: 'For unattended use; init never asks a question.' },
        json,
        { name: 'dry-run', desc: 'Report what would happen and write nothing.' },
        { name: 'prefix', arg: 'text', desc: 'Ticket id prefix.' },
        { name: 'log', arg: 'file', desc: 'Keep a release log (default docs/LOG.md when no file is given).' },
        { name: 'adopt', arg: 'folder', desc: 'Import Markdown tickets (the usual folders when none is named).' },
      ],
    },
    { name: 'upgrade', summary: 'Rewrite the guide blocks the factory owns.', options: [{ name: 'dry-run', desc: 'Report what would change and write nothing.' }, json] },
    { name: 'doctor', summary: 'Check the setup.', options: [{ name: 'fix', desc: 'Regenerate the board and repair the managed blocks and .gitignore.' }, json] },
  ];
  return {
    run: t,
    summary: 'The ticket board and queue runner.',
    defaultCommand: 'list',
    tickets: { dir: join(ctx.root, ctx.config.paths.tickets), prefix },
    options: [epic, { name: 'status', arg: 'status', desc: 'Only tickets with this status.', values: statuses }, HELP_OPTION],
    commands,
    examples: [t, `${t} next`, `${t} show ${prefix}141 --brief`, `${t} move ${prefix}141 in-progress`],
  };
}

/** The run command as a CLI of its own, for completion when it is not typed as `<tickets> run`. */
export function runCli(ctx: Context): Cli {
  const { positionals, options = [], summary } = runSpec(ctx);
  return { run: ctx.commands.run, summary, commands: [], positionals, options: [...options, HELP_OPTION], tickets: factoryCli(ctx).tickets };
}
