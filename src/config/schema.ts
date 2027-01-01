/**
 * The shape of factory.config.json. `schema.json` at the package root is generated from this for editors;
 * tests/config.test.ts keeps the two in step.
 */
import { z } from 'zod';
import {
  DEFAULT_COMMANDS, DEFAULT_IDLE_MINUTES, DEFAULT_MAX_MINUTES, DEFAULT_PRIORITIES, DEFAULT_PROTECTED, DEFAULT_STATUSES,
  DEFAULT_SUMMARY_PATTERN, DEFAULT_TYPES,
} from './defaults.ts';

const text = z.string().min(1);
const line = z.string().regex(/^[^\r\n]+$/);
const key = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/);
/** A path inside the project: relative, with no `.` or `..` parts. */
const path = z.string().regex(/^(?![A-Za-z]:|\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[^\\\r\n/]+(?:\/[^\\\r\n/]+)*$/);
const port = z.number().int().min(1).max(65535);
const minutes = z.number().int().positive();
/** Model aliases added to an agent's own, or pointed elsewhere. */
const aliases = z.record(key, line);
export const AGENTS = ['codex', 'claude', 'agy', 'opencode'] as const;
const route = z.enum(['direct', 'opencode']).default('direct');
/** An argument array: the executable first. */
const command = z.tuple([text], z.string());
const status = z.strictObject({ id: key, label: line });
const pattern = text.refine((value) => {
  try {
    new RegExp(value, 'm');
    return true;
  } catch {
    return false;
  }
}, 'Expected a valid regular expression');

const gateStep = z.strictObject({
  name: key,
  run: command,
  report: z.enum(['vitest-json', 'junit', 'plain']).optional(),
  /** Where a `junit` step writes its report. */
  reportFile: path.optional(),
  rerunTimeouts: z.boolean().optional(),
});

export const configSchema = z.strictObject({
  $schema: text.optional(),
  project: z.strictObject({
    name: line.optional(),
    ticketPrefix: key,
    ticketDigits: z.number().int().min(1).max(16).default(3),
  }),
  paths: z.strictObject({
    tickets: path.default('docs/tickets'),
    /** Defaults to BOARD.md in the tickets folder. */
    board: path.optional(),
    guide: path.default('AGENTS.md'),
    log: path.optional(),
    logArchive: path.optional(),
    runs: path.default('.cache/ticket-runs'),
  }).prefault({}),
  tickets: z.strictObject({
    statuses: z.strictObject({ needsHuman: status.default(DEFAULT_STATUSES.needsHuman), inProgress: status, ready: status, backlog: status, done: status, wontfix: status }).default(DEFAULT_STATUSES),
    types: z.array(key).min(1).default(DEFAULT_TYPES),
    priorities: z.array(key).min(1).default(DEFAULT_PRIORITIES),
  }).prefault({}),
  git: z.strictObject({
    main: line.default('main'),
    remote: line.default('origin'),
    tag: text.regex(/^[^\s]*\{version\}[^\s]*$/).default('v{version}'),
    mode: z.enum(['local', 'merge', 'pr']).default('local'),
    push: z.boolean().default(true),
    /** How often a run gives its conflicts with a newer main to the agent before a person has to settle them. 0: never. */
    conflictRounds: z.number().int().min(0).max(3).default(0),
  }).prefault({}),
  version: z.strictObject({ source: path.default('none') }).prefault({}),
  log: z.strictObject({
    keep: z.number().int().positive().default(40),
    heading: line.default('Log'),
    stateHeading: line.default('Current state'),
    versionRow: line.default('Version'),
    archiveHeading: line.default('Log archive'),
  }).optional(),
  install: command.optional(),
  commands: z.strictObject({
    tickets: line.default(DEFAULT_COMMANDS.tickets),
    run: line.default(DEFAULT_COMMANDS.run),
    verify: line.default(DEFAULT_COMMANDS.verify),
  }).prefault({}),
  gate: z.array(gateStep).default([]),
  /** In `run`, the word `{changed}` stands for the files the ticket changed. A step stopped at `maxSeconds` is left to the gate. */
  quickCheck: z.array(z.strictObject({ name: key, run: command, maxSeconds: z.number().int().min(1).max(3600).optional() })).default([]),
  /** Agents also say in everyday words what a ticket is for, what to look at and what the choices are. */
  plainWords: z.boolean().default(false),
  /** Agent reruns after a failed quick check, apart from --retries. */
  quickCheckRetries: z.number().int().min(0).max(3).default(1),
  verify: z.strictObject({
    logPrefix: key.default('factory-verify-'),
    summaryPattern: pattern.default(DEFAULT_SUMMARY_PATTERN),
    commands: z.record(key, z.strictObject({ run: command, failurePattern: pattern.optional() })).default({}),
  }).prefault({}),
  ports: z.strictObject({
    reserved: z.array(port).default([]),
    probe: z.record(key, port).default({}),
    perRun: z.strictObject({ base: port, size: z.number().int().positive() }).optional(),
  }).optional(),
  designs: z.strictObject({
    folder: path,
    /** How a person exports a design; `{name}` is its folder's name. */
    command: line,
    /** Steps that replace the gate on a design ticket, such as drawing its pictures. `{name}` and `{folder}` are filled in. */
    check: z.array(z.strictObject({ name: key, run: command })).default([]),
    /** Who draws, as `<agent>/<model>[/<effort>]`. Left out, whoever the ticket recommends. */
    agent: line.optional(),
  }).optional(),
  agents: z.strictObject({
    default: z.enum(AGENTS).default('claude'),
    /** How each agent runs: by its own CLI, or through OpenCode. */
    through: z.strictObject({ claude: route, codex: route, agy: route }).prefault({}),
    codexClientName: text.default('factory_runner'),
    /** Alias to model id, by agent: adds to the built-in aliases or replaces them. */
    models: z.strictObject({ claude: aliases.optional(), codex: aliases.optional(), agy: aliases.optional(), opencode: aliases.optional() }).optional(),
    /** Claude Code's built-in tools for a ticket run. An empty list keeps every default tool, skill and MCP server. */
    claudeTools: z.array(key).optional(),
    /** Stop an agent CLI that runs longer than this. */
    maxMinutes: minutes.default(DEFAULT_MAX_MINUTES),
    idleMinutes: minutes.default(DEFAULT_IDLE_MINUTES),
    /** Claude Code options worth a trial; left out, its own defaults apply. */
    claude: z.strictObject({
      promptCacheTtl: z.enum(['5m', '1h']).optional(),
      /** Compact the conversation at this many tokens. */
      autoCompactTokens: z.number().int().min(100_000).optional(),
    }).optional(),
    opencode: z.strictObject({
      /** Run through one OpenCode server for the project, which its web page and phone app can open. */
      live: z.boolean().default(false),
      /** The port of that server. */
      port: port.default(4799),
      /** Where a browser reaches that server when it is not on this computer, such as an address on a private network. */
      url: z.url({ protocol: /^https?$/ }).optional(),
      /** How long a question to a person holds a live run. */
      questionMinutes: minutes.default(30),
      /** Stop a run when OpenCode would wait longer than this before trying the model again. */
      maxRetryWaitMinutes: minutes.default(5),
    }).prefault({}),
    limits: z.strictObject({
      /** Do not start an agent once a usage window is this full. Above 100, never hold back. */
      stopAt: z.number().positive().default(95),
      warnAt: z.number().positive().default(60),
      /** Wait for a limit to reset instead of stopping. */
      wait: z.boolean().default(false),
      /** Agents that take over, in this order, when a run in a worktree of its own (`--parallel`, the board) meets a limit. */
      handoff: z.array(z.enum(AGENTS)).default([]),
    }).prefault({}),
  }).prefault({}),
  runner: z.strictObject({
    /** Hold a wake lock while `factory run` works, so an idle computer does not sleep mid-run. */
    keepAwake: z.boolean().default(true),
  }).prefault({}),
  release: z.strictObject({
    requireCriteria: z.boolean().default(true),
    when: z.enum(['in-run', 'after-merge']).default('in-run'),
    /** How long a run or `factory release` waits for another release to finish. */
    lockWaitMinutes: minutes.default(60),
    /** Run the gate again before a merge when only ticket files changed on main meanwhile. For a gate that reads them. */
    gateAfterTicketEdits: z.boolean().default(false),
  }).prefault({}),
  protected: z.array(text).default(DEFAULT_PROTECTED),
  review: z.strictObject({
    enabled: z.boolean().default(false),
    /** `<agent>[/<model>[/<effort>]]`, default claude/opus. */
    agent: text.optional(),
    /** Times changes go back to the builder before a person is asked. */
    maxRounds: z.number().int().min(0).max(3).default(1),
  }).prefault({}),
  plan: z.strictObject({ approval: z.boolean().default(false) }).prefault({}),
  /** What runs may spend, in one unit; costs in different units are never added together. */
  budget: z.strictObject({
    perRun: z.number().positive().optional(),
    perTicket: z.number().positive().optional(),
    unit: z.enum(['usd', 'credits']).default('usd'),
    /** The likely cost of an attempt when too little history says. */
    assume: z.number().positive().optional(),
  }).optional(),
  /** The project's own steps around `factory merge`: on the branch, whose changes go in with it, and on the merged main. */
  merge: z.strictObject({
    before: z.array(z.strictObject({ name: key, run: command })).default([]),
    after: z.array(z.strictObject({ name: key, run: command })).default([]),
  }).prefault({}),
  /** Slow checks run on main after a release, apart from the gate. */
  afterRelease: z.array(z.strictObject({ name: key, run: command })).default([]),
  /** What `factory ui` tells you about, and by which command. The ntfy address is in the environment instead. */
  notify: z.strictObject({
    on: z.array(z.enum(['limit', 'review', 'checks', 'question', 'stopped', 'waiting', 'created', 'started', 'finished', 'moved'])).default(['limit']),
    run: command.optional(),
  }).prefault({}),
  /** Paragraphs that open every agent prompt. Left out, the runner uses its own generic ones. */
  prompt: z.strictObject({ rules: z.array(text).optional() }).prefault({}),
}).superRefine((config, ctx) => {
  const unique = (values: string[], at: string[]) => {
    if (new Set(values).size !== values.length) ctx.addIssue({ code: 'custom', path: at, message: 'Values must be unique' });
  };
  unique(Object.values(config.tickets.statuses).map(({ id }) => id), ['tickets', 'statuses']);
  unique(config.tickets.types, ['tickets', 'types']);
  unique(config.tickets.priorities, ['tickets', 'priorities']);
  unique(config.gate.map(({ name }) => name), ['gate']);
  for (const side of ['before', 'after'] as const) {
    if (config.git.mode === 'merge' && config.merge[side].length) ctx.addIssue({ code: 'custom', path: ['merge', side], message: 'Needs git.mode "pr" or "local": with "merge" a run merges by itself, without these steps' });
  }
  config.gate.forEach(({ report, rerunTimeouts }, index) => {
    if (rerunTimeouts && (!report || report === 'plain')) {
      ctx.addIssue({ code: 'custom', path: ['gate', index, 'rerunTimeouts'], message: 'Requires a report that names failing tests' });
    }
  });
  for (const [name, value] of Object.entries(config.ports?.probe ?? {})) {
    if (config.ports?.reserved.includes(value)) {
      ctx.addIssue({ code: 'custom', path: ['ports', 'probe', name], message: 'Probe port is reserved' });
    }
  }
});

type Parsed = z.infer<typeof configSchema>;
/** A validated config with every default filled in. */
export type Config = Omit<Parsed, 'paths'> & { paths: Parsed['paths'] & { board: string } };
export type ConfigInput = z.input<typeof configSchema>;

export type GateStep = z.infer<typeof gateStep>;
