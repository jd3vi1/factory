/**
 * The things that must hold before the queue can run unattended. What the runner's own modules know
 * (config, tickets, board, providers) comes in as `deps`, so this file depends on none of them.
 */
import { existsSync, mkdirSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { addIgnores, missingIgnores } from '../init/init.ts';
import { appendManaged } from '../init/managed.ts';
import { settingsFrom, type Settings } from '../init/settings.ts';
import { findExecutable, readText, type Exec } from '../init/system.ts';
import { lockHolder } from '../lock/lock.ts';
import { guideBlock, ticketsReadme } from '../init/templates.ts';
import { managedFiles, upgrade } from '../init/upgrade.ts';
import { ticketWarnings } from '../tickets/quality.ts';

export type Check = { id: string; ok: boolean; level: 'error' | 'warning'; message: string; fix?: string };

export type DoctorTicket = {
  id: string;
  title: string;
  status: string;
  created?: string;
  /** File name inside the tickets folder. */
  file: string;
  dependsOn?: string[];
  what?: string;
  criteria?: { text: string }[];
  recommended?: { agent: string; model?: string };
  unreleased?: boolean;
};

export type DoctorStep = { name?: string; run: string[] } | string[];

export type DoctorConfig = {
  project: { ticketPrefix: string };
  paths: { tickets: string; board: string; guide: string };
  tickets?: { statuses?: { done?: { id: string }; wontfix?: { id: string } } };
  git: { main: string; remote: string; mode: 'merge' | 'pr' | 'local'; push?: boolean; conflictRounds?: number };
  gate: DoctorStep[];
  quickCheck?: DoctorStep[];
  ports?: { reserved?: number[]; probe?: Record<string, number>; perRun?: { base: number; size: number } };
  agents?: { default?: string; through?: Record<string, string>; models?: { opencode?: Record<string, string> } };
  version?: { source: string };
  release?: { when: 'in-run' | 'after-merge' };
  commands?: Partial<Settings['commands']>;
};

export type DoctorProvider = {
  /** The CLI's executable name or path. */
  bin: string;
  /** Sign-in state if it can be read without a network call; undefined when unknown. */
  signedIn?: () => boolean | undefined;
  /** For OpenCode: the model ids built into factory. */
  models?: string[];
};

export type DoctorDeps<C extends DoctorConfig = DoctorConfig, T extends DoctorTicket = DoctorTicket> = {
  /** Throws, naming the fields, when the config is missing or invalid. */
  loadConfig: (root: string) => C;
  /** Throws, naming the file, when a ticket doesn't parse. */
  loadTickets: (root: string, config: C) => T[];
  renderBoard: (tickets: T[], config: C) => string;
  provider: (id: string) => DoctorProvider | undefined;
  exec: Exec;
  env?: NodeJS.ProcessEnv;
};

export type DoctorOptions = { fix?: boolean };

export function doctor<C extends DoctorConfig, T extends DoctorTicket>(
  root: string, deps: DoctorDeps<C, T>, options: DoctorOptions = {},
): Check[] {
  const dir = resolve(root);
  const checks: Check[] = [];
  const add = (id: string, level: Check['level'], problem: string | undefined, good: string, fix?: string) => {
    checks.push(problem ? { id, ok: false, level, message: problem, ...(fix ? { fix } : {}) } : { id, ok: true, level, message: good });
  };

  let config: C;
  try {
    config = deps.loadConfig(dir);
  } catch (error) {
    add('config', 'error', (error as Error).message, '', existsSync(join(dir, 'factory.config.json')) ? 'Fix the fields named above in factory.config.json' : 'factory init');
    return checks;
  }
  add('config', 'error', undefined, 'factory.config.json is valid');

  const settings = settingsFrom(config);
  const run = settings.commands.tickets;
  const doctorFix = 'factory doctor --fix';
  const closed = new Set([config.tickets?.statuses?.done?.id ?? 'done', config.tickets?.statuses?.wontfix?.id ?? 'wontfix']);
  const git = (...args: string[]) => deps.exec('git', args, dir);
  const inRepo = git('rev-parse', '--is-inside-work-tree').stdout.trim() === 'true';

  let tickets: T[] | undefined;
  try {
    tickets = deps.loadTickets(dir, config);
    add('tickets', 'error', undefined, `${tickets.length} tickets parse`);
  } catch (error) {
    add('tickets', 'error', (error as Error).message, '', 'Fix the file named above');
  }

  if (tickets) {
    const open = tickets.filter((ticket) => !closed.has(ticket.status));

    const seen = new Map<string, string>();
    const repeated: string[] = [];
    for (const ticket of tickets) {
      const other = seen.get(ticket.id);
      if (other) repeated.push(`${ticket.id} (${other} and ${ticket.file})`);
      seen.set(ticket.id, ticket.file);
    }
    add('ids', 'error', repeated.length ? `Ids used twice: ${repeated.join(', ')}` : undefined, 'Ticket ids are unique', 'Give one of the two a new id');

    if (inRepo) {
      const collisions = idCollisions(dir, config, tickets, deps.exec);
      add('id-branches', 'error', collisions.length ? `Different tickets share an id: ${collisions.join('; ')}` : undefined,
        'No id means two tickets across branches and worktrees', 'Renumber the newer ticket on its branch before merging');
    }

    // With release.when "after-merge" the board is written by `factory release`, so until then it is behind.
    const waiting = config.release?.when === 'after-merge' ? tickets.filter((ticket) => ticket.unreleased && closed.has(ticket.status)).map((ticket) => ticket.id) : [];
    if (waiting.length) {
      add('unreleased', 'warning', undefined, `${waiting.length} merged ${waiting.length === 1 ? 'ticket waits' : 'tickets wait'} for ${run} release (${waiting.join(', ')})`);
    }

    const expected = deps.renderBoard(tickets, config);
    let stale = readText(join(dir, config.paths.board)) !== expected;
    if (stale && options.fix && !waiting.length) {
      mkdirSync(dirname(join(dir, config.paths.board)), { recursive: true });
      writeFileSync(join(dir, config.paths.board), expected);
      stale = false;
    }
    add('board', 'error', stale && !waiting.length ? `${config.paths.board} is out of date` : undefined,
      stale ? `The board is written by ${run} release` : 'The board is current', `${run} (or ${doctorFix})`);

    const unrecommended = open.filter((ticket) => !ticket.recommended).map((ticket) => ticket.id);
    add('recommendations', 'error', unrecommended.length ? `Open tickets with no recommended agent: ${unrecommended.join(', ')}` : undefined,
      'Every open ticket has a recommendation', `${run} recommend <id> <agent>/<model>[/<effort>] "<why>"`);

    const weak = open.flatMap((ticket) => (ticket.criteria ? ticketWarnings({ criteria: ticket.criteria, what: ticket.what }).map((warning) => `${ticket.id} has ${warning}`) : []));
    add('quality', 'warning', weak.length ? weak.join('; ') : undefined, 'Open tickets can be checked', 'Split the ticket, or write criteria a reader can check');

    const problems = dependencyProblems(tickets);
    add('depends', 'error', problems.length ? problems.join('; ') : undefined, 'Dependencies exist and have no cycle', 'Edit dependsOn in the tickets named');
  }

  // Commands the gate will start.
  const commands = [...config.gate, ...(config.quickCheck ?? [])].map((step) => (Array.isArray(step) ? step : step.run)[0] ?? '');
  const lost = [...new Set(commands)].filter((command) => !findExecutable(command, dir, deps.env));
  add('commands', 'error', lost.length ? `Gate commands not found: ${lost.map((c) => `"${c}"`).join(', ')}` : undefined,
    'Gate commands exist', 'Install them, or change "gate" and "quickCheck" in factory.config.json');

  agentChecks(dir, config, deps, (tickets ?? []).filter((t) => !closed.has(t.status)), add);

  gitChecks(dir, config, deps, inRepo, add);

  const clash = config.git.mode !== 'merge' && config.release?.when === 'in-run' && (config.version?.source ?? 'none') !== 'none';
  add('release', 'warning', clash ? `With git.mode "${config.git.mode}" and releases made during the run, two unmerged branches take the same version` : undefined,
    'Releases cannot collide', `Set "release": { "when": "after-merge" } and run ${settings.commands.tickets} release after merging`);

  const clashes = portClashes(config.ports);
  add('ports', 'error', clashes.length ? clashes.join('; ') : undefined, 'Ports do not clash', 'Change "ports" in factory.config.json');

  managedCheck(dir, settings, options, add, doctorFix);

  let ignored = missingIgnores(readText(join(dir, '.gitignore')) ?? '');
  if (ignored.length && options.fix) {
    writeFileSync(join(dir, '.gitignore'), addIgnores(readText(join(dir, '.gitignore')) ?? '', ignored));
    ignored = [];
  }
  add('gitignore', 'warning', ignored.length ? `.gitignore is missing ${ignored.join(', ')}` : undefined, 'Run folders are ignored', doctorFix);

  if (inRepo) {
    const stale = staleWorktrees(dir, config.git.main, deps.exec);
    add('worktrees', 'warning', stale.length ? `Worktrees that look finished: ${stale.join(', ')}` : undefined,
      'No stale worktrees', 'git worktree remove <path>, or git worktree prune for deleted folders');
    const left = stoppedRuns(dir, config, deps.exec);
    add('stopped-runs', 'warning', left.length ? `Left by a run that stopped: ${left.map(({ id, path }) => `${id} (${path})`).join(', ')}` : undefined,
      'No worktrees left by stopped runs', `Resume with ${settings.commands.tickets} run <id> --parallel 1, or discard with git worktree remove --force <path> and git branch -D <branch>`);
  }
  return checks;
}

type Add = (id: string, level: Check['level'], problem: string | undefined, good: string, fix?: string) => void;

/** The OpenCode release factory was tried with. */
const OPENCODE_TESTED = '2.6.7';

/** The agent CLIs that the default, the routes and the open tickets call for. */
function agentChecks<C extends DoctorConfig, T extends DoctorTicket>(
  dir: string, config: C, deps: DoctorDeps<C, T>, open: T[], add: Add,
): void {
  const through = config.agents?.through ?? {};
  const openCode = () => deps.provider('opencode')?.bin ?? 'opencode';
  const found = (bin: string) => Boolean(findExecutable(bin, dir, deps.env));
  const routed = Object.keys(through).filter((id) => through[id] === 'opencode');
  const wanted = new Set([config.agents?.default, ...routed, ...open.map((t) => t.recommended?.agent)]);
  let usesOpenCode = false;
  for (const id of [...wanted].filter((name): name is string => Boolean(name))) {
    const provider = deps.provider(id);
    const viaOpenCode = id === 'opencode' || through[id] === 'opencode';
    usesOpenCode ||= viaOpenCode;
    // OpenCode runs Claude Code underneath; the other routed agents need OpenCode alone.
    const bins = !provider ? [] : !viaOpenCode || id === 'opencode' ? [provider.bin] : [openCode(), ...id === 'claude' ? [provider.bin] : []];
    const lost = bins.find((bin) => !found(bin));
    const viaLost = viaOpenCode && id !== 'opencode' && lost === openCode();
    const problem = !provider ? `"${id}" is not a known agent`
      : viaLost ? `The ${id} agent runs through OpenCode, whose CLI ("${lost}") was not found`
        : lost ? `The ${id} CLI ("${lost}") was not found`
          : !viaOpenCode && provider.signedIn?.() === false ? `The ${id} CLI is not signed in`
            : undefined;
    add(`agent-${id}`, 'warning', problem, `The ${id} CLI is available`,
      viaLost ? `Install OpenCode, or set agents.through.${id} to "direct" in factory.config.json`
        : id === 'opencode' ? 'Install OpenCode 2.x, or recommend another agent' : `Install ${id} and sign in, or recommend another agent`);
  }
  if (usesOpenCode && found(openCode())) openCodeVersion(dir, openCode(), deps, add);
  freeModels(config, deps.provider('opencode')?.models ?? [], open, add);
}

function openCodeVersion<C extends DoctorConfig, T extends DoctorTicket>(dir: string, bin: string, deps: DoctorDeps<C, T>, add: Add): void {
  const version = /\d+\.\d+\.\d+[\w.-]*/.exec(deps.exec(bin, ['--version'], dir).stdout)?.[0];
  add('opencode-version', 'warning', version?.startsWith('1.') ? `OpenCode ${version} is too old: factory needs 2.x, whose flags differ (tested with ${OPENCODE_TESTED})` : undefined,
    version === OPENCODE_TESTED ? `OpenCode ${version} is the tested version` : `OpenCode ${version ?? 'did not say its version'}; factory is tested with ${OPENCODE_TESTED}`,
    `opencode upgrade ${OPENCODE_TESTED}`);
}

/** Free models other than the built-in ones come with no word from factory on what is done with the code. */
function freeModels(config: DoctorConfig, builtIn: string[], open: DoctorTicket[], add: Add): void {
  const aliases = config.agents?.models?.opencode ?? {};
  const recommended = open.flatMap(({ recommended: r }) => (r?.agent === 'opencode' && r.model ? [aliases[r.model] ?? r.model] : []));
  const other = [...new Set([...Object.values(aliases), ...recommended])]
    .filter((model) => /^opencode\/([^/]*-free|big-pickle)$/.test(model) && !builtIn.includes(model));
  if (!other.length) return;
  add('free-models', 'warning', `Other free models may keep or train on the code they are sent: ${other.join(', ')}`, '',
    'Use a built-in or a paid model in agents.models.opencode and in recommendations, unless that is all right');
}

function gitChecks<C extends DoctorConfig, T extends DoctorTicket>(
  dir: string, config: C, deps: DoctorDeps<C, T>, inRepo: boolean, add: Add,
): void {
  const { main, remote, mode, push } = config.git;
  const git = (...args: string[]) => deps.exec('git', args, dir);
  if (!inRepo) return add('git', 'error', 'This folder is not a Git repository', '', 'git init, then commit');
  const hasMain = git('rev-parse', '--verify', '--quiet', `refs/heads/${main}`).status === 0;
  add('git', 'error', hasMain ? undefined : `There is no "${main}" branch with a commit`, `The main branch "${main}" exists`,
    'Commit once, or set "git.main" to the branch you work from');

  if (config.git.conflictRounds) {
    const version = /(\d+)\.(\d+)[\d.]*/.exec(git('--version').stdout);
    const old = !version || Number(version[1]) < 2 || (Number(version[1]) === 2 && Number(version[2]) < 38);
    add('git-version', 'warning', old ? `Git ${version?.[0] ?? '(version unknown)'} cannot give conflicts to an agent (git.conflictRounds); they wait for a person` : undefined,
      'Git can give conflicts to an agent', 'Install Git 2.38 or newer');
  }

  const url = git('remote', 'get-url', remote);
  const hasRemote = url.status === 0;
  let problem: string | undefined;
  if (mode === 'pr') {
    problem = !hasRemote ? `git.mode is "pr" but there is no "${remote}" remote`
      : !/(^|@|\/\/)([^/@]*@)?github\.com[:/]/i.test(url.stdout.trim()) ? `git.mode is "pr" but "${remote}" is not on GitHub`
      : !findExecutable('gh', dir, deps.env) ? 'git.mode is "pr" but the gh CLI was not found'
      : undefined;
  } else if (mode === 'merge' && push !== false && !hasRemote) {
    problem = `git.mode is "merge" with push, but there is no "${remote}" remote`;
  }
  add('git-mode', 'error', problem, `git.mode "${mode}" can work here`,
    mode === 'merge' ? 'Add the remote, or set "git.push" to false' : 'Add a GitHub remote and install gh, or set "git.mode" to "local"');
}

/** An id naming different tickets on different branches or worktrees: they clash when merged. */
function idCollisions(dir: string, config: DoctorConfig, tickets: DoctorTicket[], exec: Exec): string[] {
  const folder = config.paths.tickets;
  const stem = new RegExp(`^(${config.project.ticketPrefix}-\\d+)-.+\\.json$`);
  type Copy = { where: string; file: string; read: () => string | undefined };
  const copies = new Map<string, Copy[]>();
  const add = (where: string, file: string, read: Copy['read']) => {
    const id = stem.exec(file)?.[1];
    if (id) copies.set(id, [...(copies.get(id) ?? []), { where, file, read }]);
  };

  for (const ticket of tickets) add('this checkout', ticket.file, () => readText(join(dir, folder, ticket.file)));

  const branches = exec('git', ['for-each-ref', '--format=%(refname:short)', 'refs/heads'], dir).stdout.split('\n').filter(Boolean);
  for (const branch of branches) {
    const listed = exec('git', ['ls-tree', '--name-only', branch, '--', `${folder}/`], dir).stdout.split('\n').filter(Boolean);
    for (const path of listed) {
      add(`branch ${branch}`, path.slice(path.lastIndexOf('/') + 1), () => exec('git', ['show', `${branch}:./${path}`], dir).stdout);
    }
  }

  const prefix = exec('git', ['rev-parse', '--show-prefix'], dir).stdout.trim();
  for (const tree of worktrees(dir, exec)) {
    const other = join(tree.path, prefix, folder);
    if (!existsSync(other)) continue;
    for (const file of readdirSync(other)) add(`worktree ${tree.path}`, file, () => readText(join(other, file)));
  }

  const collisions: string[] = [];
  for (const [id, found] of copies) {
    const byFile = new Map(found.map((copy) => [copy.file, copy]));
    if (byFile.size < 2) continue;
    // A different file name may still be one ticket, renamed: same title and date.
    const identities = new Map<string, Copy>();
    for (const copy of byFile.values()) identities.set(identity(copy.read()) ?? copy.file, copy);
    if (identities.size > 1) {
      collisions.push(`${id}: ${[...identities.values()].map((c) => `${c.file} in ${c.where}`).join(' and ')}`);
    }
  }
  return collisions;
}

function identity(source: string | undefined): string | undefined {
  try {
    const { title, created } = JSON.parse(source ?? '') as { title?: unknown; created?: unknown };
    return typeof title === 'string' ? JSON.stringify([title, created]) : undefined;
  } catch {
    return undefined;
  }
}

function dependencyProblems(tickets: DoctorTicket[]): string[] {
  const byId = new Map(tickets.map((ticket) => [ticket.id, ticket]));
  const problems: string[] = [];
  const done = new Set<string>();
  const path: string[] = [];
  const visit = (id: string) => {
    if (done.has(id)) return;
    const at = path.indexOf(id);
    if (at >= 0) {
      problems.push(`dependsOn cycle: ${[...path.slice(at), id].join(' -> ')}`);
      return;
    }
    path.push(id);
    for (const next of byId.get(id)?.dependsOn ?? []) {
      if (byId.has(next)) visit(next);
      else problems.push(`${id} depends on ${next}, which does not exist`);
    }
    path.pop();
    done.add(id);
  };
  for (const ticket of tickets) visit(ticket.id);
  return problems;
}

function portClashes(ports: DoctorConfig['ports']): string[] {
  const reserved = ports?.reserved ?? [];
  const probes = Object.entries(ports?.probe ?? {});
  const clashes = probes.filter(([, port]) => reserved.includes(port)).map(([name, port]) => `probe port "${name}" (${port}) is reserved`);
  if (ports?.perRun) {
    const { base, size } = ports.perRun;
    const inRange = (port: number) => port >= base && port < base + size;
    clashes.push(...reserved.filter(inRange).map((port) => `reserved port ${port} is inside the per-run range ${base}-${base + size - 1}`));
    clashes.push(...probes.filter(([, port]) => inRange(port) && !reserved.includes(port))
      .map(([name, port]) => `probe port "${name}" (${port}) is inside the per-run range ${base}-${base + size - 1}`));
  }
  return clashes;
}

function managedCheck(dir: string, settings: Settings, options: DoctorOptions, add: Add, doctorFix: string): void {
  if (options.fix) {
    upgrade(dir);
    const guide = managedFiles(dir, settings).find((file) => file.path === settings.guide);
    if (guide?.state === 'missing') writeFileSync(join(dir, settings.guide), appendManaged(readText(join(dir, settings.guide)) ?? '# Agent guide\n', guideBlock(settings)));
    const readme = join(dir, settings.tickets, 'README.md');
    if (existsSync(join(dir, settings.tickets)) && !existsSync(readme)) writeFileSync(readme, ticketsReadme(settings));
  }
  // A tickets README the project wrote itself has no block, and that is its choice.
  const wrong = managedFiles(dir, settings).filter((file) => file.state !== 'current'
    && !(file.state === 'missing' && file.path !== settings.guide && existsSync(join(dir, file.path))));
  add('managed', 'warning', wrong.length ? wrong.map((file) => file.problem ? `${file.path}: ${file.problem}` : `${file.path} is ${file.state === 'stale' ? 'out of date' : 'missing its factory block'}`).join('; ') : undefined,
    'Managed blocks are current', wrong.some((file) => file.state === 'broken') ? 'Fix the markers by hand, then factory upgrade' : doctorFix);
}

type Worktree = { path: string; head: string; branch?: string; prunable: boolean };

/** Worktrees other than the one being checked. */
function worktrees(dir: string, exec: Exec): Worktree[] {
  const here = exec('git', ['rev-parse', '--show-toplevel'], dir).stdout.trim();
  const real = (path: string) => {
    try {
      return realpathSync(path);
    } catch {
      return path;
    }
  };
  return exec('git', ['worktree', 'list', '--porcelain'], dir).stdout.split('\n\n').filter(Boolean).map((block) => {
    const lines = block.split('\n');
    const value = (key: string) => lines.find((line) => line.startsWith(`${key} `))?.slice(key.length + 1);
    return {
      path: value('worktree') ?? '',
      head: value('HEAD') ?? '',
      branch: value('branch')?.replace('refs/heads/', ''),
      prunable: lines.some((line) => line.startsWith('prunable')),
    };
  }).filter((tree) => tree.path && real(tree.path) !== real(here));
}

/** Deleted folders, and clean worktrees whose branch `main` has moved past. */
function staleWorktrees(dir: string, main: string, exec: Exec): string[] {
  const tip = exec('git', ['rev-parse', '--verify', '--quiet', `refs/heads/${main}`], dir).stdout.trim();
  return worktrees(dir, exec).filter((tree) => {
    if (tree.prunable) return true;
    if (!tip || tree.branch === main || tree.head === tip) return false;
    if (exec('git', ['merge-base', '--is-ancestor', tree.head, tip], dir).status !== 0) return false;
    const status = exec('git', ['status', '--porcelain'], tree.path);
    return status.status === 0 && status.stdout.trim() === '';
  }).map((tree) => tree.path);
}

/** Worktrees a run made for tickets that no process holds any more and that still carry work. */
function stoppedRuns(dir: string, config: DoctorConfig, exec: Exec): { id: string; path: string }[] {
  const common = exec('git', ['rev-parse', '--git-common-dir'], dir).stdout.trim();
  const locks = join(resolve(dir, common), 'factory', 'locks');
  const ticketBranch = new RegExp(`^[^/]+/(${config.project.ticketPrefix}-\\d+)$`);
  return worktrees(dir, exec).flatMap((tree) => {
    const id = tree.branch && ticketBranch.exec(tree.branch)?.[1];
    if (!id || tree.prunable || !/[\\/]\.claude[\\/]worktrees[\\/](ticket-|tickets-batch)/.test(tree.path) || lockHolder(locks, `ticket-${id}`)) return [];
    const dirty = exec('git', ['status', '--porcelain'], tree.path).stdout.trim() !== '';
    const ahead = exec('git', ['rev-list', '--count', `refs/heads/${config.git.main}..${tree.head}`], dir).stdout.trim() !== '0';
    return dirty || ahead ? [{ id, path: tree.path }] : [];
  });
}
