/** One run through the project's OpenCode server. */
import { closeSync, mkdirSync, openSync, writeSync } from 'node:fs';
import { dirname } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { LiveQuestion, RunRequest } from '../providers/types.ts';
import { isAlive } from '../runner-status/status.ts';
import { ApiError, call, callDetached, subscribe, type Field, type Form, type Permission, type ServerEvent } from './client.ts';
import { translator, type Message } from './events.ts';
import { activeSessions, ensureServer, findServer, type LiveServer } from './server.ts';

export type LiveRun = { launched: boolean; failure?: string; sleptSeconds?: number; sessionId?: string };

export type LiveOptions = {
  signal?: AbortSignal;
  permissions?: unknown[];
  /** How long the session must be quiet after an execution ends before the run is over. */
  settleMs?: number;
  /** The same after a person stopped it in the live view: they may be about to say what to do instead. */
  interruptGraceMs?: number;
  heartbeatMs?: number;
};

const CONTINUE = 'The server running this session restarted. Continue the task from where you were; check what is already done before repeating anything.';
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
/** How long an interrupted session has to report its end. */
const INTERRUPT_MS = 3_000;
/** An input that was queued and never wakes the session is not waited for longer than this. */
const INBOX_MS = 5_000;
/** A timer this much later than due means the computer slept. */
const SLEEP_GAP_MS = 15_000;

const after = (ms: number) => (ms < 60_000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60_000)} min`);

type Outcome = { outcome: 'succeeded' | 'failed' | 'interrupted'; error?: { type: string; message: string }; reason?: string };

type Job = { id: string; kind: string; persistent?: boolean; time: { started: number } };
type SessionInfo = { data: { id: string; parentID?: string; metadata?: { factory?: number; pid?: number } } };
type List<T> = { data: T[]; cursor?: { next?: string | null } };

/** Meant for OpenCode itself, not for what it runs. */
const SERVER_ONLY = ['OPENCODE_PASSWORD', 'OPENCODE_CONFIG_CONTENT'];

/** The environment the session's commands get: this run's, so that parallel runs keep their own. */
function variables(env: NodeJS.ProcessEnv): Record<string, string> {
  const all = { PATH: process.env.PATH, HOME: process.env.HOME, ...env };
  return Object.fromEntries(Object.entries(all).filter((entry): entry is [string, string] => entry[1] !== undefined && !SERVER_ONLY.includes(entry[0])));
}

/** One text and one list of choices, however many questions the form holds. */
function asQuestion(id: string, fields: Field[], askedAt: string): LiveQuestion {
  const words = (field: Field) => field.description ?? field.title ?? field.key;
  const text = fields.length === 1 ? words(fields[0]!) : fields.map((field, index) => {
    const options = index && field.options?.length ? ` (${field.options.map((option) => option.label).join(' / ')})` : '';
    return `${index + 1}. ${words(field)}${options}`;
  }).join('\n');
  return { id, text, askedAt, options: fields[0]?.options ?? [] };
}

/**
 * The first question takes the answer, by option or in the person's own words. With one line for each question, each
 * takes its line; otherwise the others are told to read the first.
 */
function asAnswer(fields: Field[], answer: string): Record<string, string | string[]> {
  const lines = answer.split('\n').map((line) => line.trim()).filter(Boolean);
  const each = fields.length > 1 && lines.length === fields.length;
  return Object.fromEntries(fields.map((field, index) => {
    const value = each ? lines[index]! : index === 0 ? answer : `No separate answer. The person's whole answer was: ${answer}`;
    return [field.key, field.type === 'multiselect' ? [value] : value];
  }));
}

/**
 * Creates (or, with `resume`, goes on in) a session, sends the prompt and follows it to its end. `onEvent` gets events in
 * the shape of `opencode run --format json`, which are also what goes to `tracePath`.
 */
export async function runLive(
  request: RunRequest & { live: NonNullable<RunRequest['live']> }, model: { providerID: string; id: string; variant?: string },
  onEvent: (event: Record<string, unknown>) => void, options: LiveOptions = {},
): Promise<LiveRun> {
  const { live, cwd, timeoutMs, idleMs, env = process.env, onHeartbeat, resume } = request;
  const { signal, permissions, settleMs = 750, interruptGraceMs = 60_000, heartbeatMs = 30_000 } = options;
  if (signal?.aborted) return { launched: false, failure: 'stopped' };

  const serve = () => ensureServer({ gitDir: live.gitDir, root: live.root, port: live.port, env });
  let server: LiveServer;
  let session: string;
  try {
    server = await serve();
    const metadata = { factory: 1, ticket: live.ticket, pid: process.pid };
    if (resume) {
      session = resume;
      await call(server, 'PATCH', `/api/session/${session}`, { metadata, ...permissions && { permissions } });
      await call(server, 'POST', `/api/session/${session}/model`, { model });
    } else {
      session = (await call<SessionInfo>(server, 'POST', '/api/session', {
        title: `${live.ticket} ${live.title}`, model, location: { directory: cwd }, metadata, ...permissions && { permissions },
      })).data.id;
    }
  } catch (error) {
    const gone = resume && error instanceof ApiError && error.status === 404;
    return { launched: false, failure: gone ? `OpenCode no longer has the session ${resume}` : (error as Error).message };
  }

  let trace: number | undefined;
  if (request.tracePath) {
    mkdirSync(dirname(request.tracePath), { recursive: true });
    trace = openSync(request.tracePath, 'w');
  }
  const lines = translator(session, (line) => {
    if (trace !== undefined) writeSync(trace, `${JSON.stringify(line)}\n`);
    onEvent(line);
  });

  const startedAt = Date.now();
  let startAt = startedAt;
  let lastOutputAt = startedAt;
  let aliveAt = startedAt;
  let seenAt = startedAt;
  let sleptMs = 0;
  /** The first prompt, which everything of this run comes after. */
  let first: string | undefined;
  let admittedAt = startedAt;
  let ended: Outcome | undefined;
  let endedAt = 0;
  let retryAt = 0;
  let inboxSince = 0;
  let jobs = false;
  let restarted = false;
  let launched = false;
  let failure: string | undefined;
  /** Why this side is stopping the run; nothing more is followed once it is set. */
  let stopped: { failure: string; signal?: NodeJS.Signals } | undefined;
  const openTools = new Set<string>();
  const questions = new Map<string, { question: LiveQuestion; session: string; form: string; timer: NodeJS.Timeout }>();
  /** This session and its subagents'. Other sessions on the server are someone else's. */
  const owned = new Map<string, Promise<boolean>>([[session, Promise.resolve(true)]]);
  const owns = (id: string): Promise<boolean> => {
    let known = owned.get(id);
    if (!known) {
      known = call<SessionInfo>(server, 'GET', `/api/session/${id}`).then(
        ({ data }) => (data.parentID ? owns(data.parentID) : false),
        () => { owned.delete(id); return false; },
      );
      owned.set(id, known);
    }
    return known;
  };

  const tell = () => live.onQuestion?.([...questions.values()].at(-1)?.question ?? null);
  const settle = (id: string) => {
    const asked = questions.get(id);
    if (!asked) return;
    clearTimeout(asked.timer);
    questions.delete(id);
    aliveAt = Date.now();
    tell();
  };

  const ask = async (form: Form) => {
    if (form.sessionID === 'global' || !await owns(form.sessionID)) return;
    const path = `/api/session/${form.sessionID}/form/${form.id}`;
    if (form.metadata?.kind !== 'question') {
      await call(server, 'DELETE', path).catch(() => {});
      failure ??= `Cancelled a request for input this run cannot answer: ${form.title}`;
      return;
    }
    const id = form.sessionID === session ? form.id : `${form.sessionID}/${form.id}`;
    if (questions.has(id)) return;
    const question = asQuestion(id, form.fields, new Date().toISOString());
    const timer = setTimeout(() => {
      const message = `Nobody answered within ${after(live.questionMs)}. Stop work now and finish with status "blocked", with this question in \`question\`: ${question.text}`;
      void call(server, 'DELETE', `${path}?message=${encodeURIComponent(message)}`).catch(() => {}).then(() => settle(id));
    }, live.questionMs);
    questions.set(id, { question, session: form.sessionID, form: form.id, timer });
    tell();
  };

  const allow = async (asked: Permission) => {
    if (!await owns(asked.sessionID)) return;
    // What `run --auto` does: everything the config does not deny, except what must be asked of a person.
    const yes = asked.metadata?.required !== true;
    await call(server, 'POST', `/api/session/${asked.sessionID}/permission/${asked.id}/reply`, {
      decision: yes ? 'once' : 'reject',
      ...!yes && { message: 'This run cannot ask the user for permission, so the request was rejected. Continue without this action.' },
    }).catch(() => {});
  };

  const receive = async ({ type, data, ...event }: ServerEvent) => {
    if (type === 'permission.asked') return allow(data as Permission);
    if (type === 'form.created') return ask(data.form!);
    if (type === 'form.replied' || type === 'form.cancelled') return settle(data.sessionID === session ? data.id! : `${data.sessionID}/${data.id}`);
    if (typeof data.sessionID !== 'string' || !await owns(data.sessionID)) return;
    lastOutputAt = aliveAt = Date.now();
    const running = `${data.assistantMessageID} ${data.id}`;
    if (type === 'session.tool.called') openTools.add(running);
    if (type === 'session.tool.success' || type === 'session.tool.failed') openTools.delete(running);
    if (type === 'session.step.started') retryAt = 0;
    if (type === 'session.retry.scheduled') retryAt = data.at ?? 0;
    if (data.sessionID !== session) return;
    if (type === 'session.execution.started') ended = undefined;
    if (type.startsWith('session.execution.') && type !== 'session.execution.started') {
      openTools.clear();
      retryAt = 0;
      ended = { outcome: type.slice('session.execution.'.length) as Outcome['outcome'], error: data.error, reason: data.reason };
      endedAt = Date.now();
    }
    lines.event({ type, data, ...event });
  };

  // In order, though telling whose an event is can take a request.
  let queue = Promise.resolve();
  const closing = new AbortController();
  let lost = false;
  const follow = async () => {
    lost = false;
    const { done } = await subscribe(server, (event) => {
      queue = queue.then(() => receive(event)).catch((error) => { console.error(`OpenCode event ${event.type}: ${(error as Error).message}`); });
    }, closing.signal);
    void done.then(() => { lost = true; });
    // Anything asked while nothing was listening.
    for (const asked of (await call<List<Permission>>(server, 'GET', `/api/session/${session}/permission`).catch(() => ({ data: [] }))).data) await allow(asked);
    for (const form of (await call<List<Form>>(server, 'GET', `/api/session/${session}/form`).catch(() => ({ data: [] }))).data) await ask(form);
  };

  /** This run's stored messages, oldest first. */
  const messages = async () => {
    const found: Message[] = [];
    let cursor: string | undefined;
    do {
      const page: List<Message> = await call<List<Message>>(server, 'GET', `/api/session/${session}/message?limit=200&${cursor ? `cursor=${encodeURIComponent(cursor)}` : 'order=desc'}`);
      for (const message of page.data) {
        found.push(message);
        if (message.id === first) return found.reverse();
      }
      cursor = page.cursor?.next ?? undefined;
    } while (cursor);
    return found.reverse();
  };

  const jobList = async () => (await call<List<Job>>(server, 'GET', `/api/experimental/job?sessionID=${session}&descendants=true`).catch(() => ({ data: [] as Job[] }))).data
    .filter((job) => job.time.started >= admittedAt);

  const quiet = async () => {
    const running = await activeSessions(server);
    for (const id of running) if (await owns(id)) return false;
    jobs = (await jobList()).some((job) => !(job.kind === 'shell' && job.persistent === true));
    if (jobs) return false;
    const waiting = (await call<List<unknown>>(server, 'GET', `/api/session/${session}/inbox`)).data.length;
    if (!waiting) return true;
    inboxSince ||= Date.now();
    return Date.now() - inboxSince > INBOX_MS;
  };

  const prompt = async (text: string) => {
    const { data } = await call<{ data: { id: string; time?: { created?: number } } }>(server, 'POST', `/api/session/${session}/prompt`, { text, delivery: 'steer' });
    first ??= data.id;
    admittedAt = Math.min(admittedAt, data.time?.created ?? admittedAt);
  };
  const setEnvironment = () => call(server, 'PUT', `/api/session/${session}/environment`, { variables: variables(env) });

  /** After the stream was lost: find the server, or another, and see where the session stands. */
  const recover = async () => {
    const before = server.pid;
    server = await serve();
    closing.signal.throwIfAborted();
    const same = server.pid === before;
    // A new server has forgotten the environment.
    if (!same) await setEnvironment();
    await follow();
    if (!same) openTools.clear();
    // A server that just started may still be picking its sessions up again.
    if (!same) await sleep(1_000);
    await queue;
    const stored = await messages();
    lines.reconcile(stored);
    if ((await activeSessions(server)).includes(session)) {
      ended = undefined;
      return;
    }
    const last = stored.findLast((message) => message.type === 'idle' || message.type === 'assistant' || message.type === 'user');
    const finished = last?.type === 'idle' && (last.outcome !== 'interrupted' || ended?.reason === 'user' || same);
    if (finished) {
      ended ??= { outcome: last.outcome!, error: last.error };
      endedAt ||= Date.now();
    } else if (ended?.reason !== 'user') {
      if (restarted) throw new Error('the OpenCode server stopped again');
      restarted = true;
      ended = undefined;
      console.error(`The OpenCode server stopped; continuing session ${session}.`);
      await prompt(CONTINUE);
    }
  };

  let interrupting: Promise<unknown> | undefined;
  const stop = (why: NonNullable<typeof stopped>) => {
    if (stopped) return;
    stopped = why;
    interrupting = call(server, 'POST', `/api/session/${session}/interrupt`, undefined, INTERRUPT_MS).catch(() => {});
  };
  const onAbort = () => stop({ failure: 'stopped' });
  const onSignal = (name: NodeJS.Signals) => {
    release();
    // The runner ends right after this, before a request of its own would be sent.
    callDetached(server, 'POST', `/api/session/${session}/interrupt`);
    stop({ failure: name, signal: name });
  };
  const release = () => { for (const name of SIGNALS) process.off(name, onSignal); };
  for (const name of SIGNALS) process.on(name, onSignal);
  signal?.addEventListener('abort', onAbort, { once: true });

  const tickMs = Math.max(10, Math.min(250, ...[timeoutMs, idleMs, settleMs, live.questionMs].map((ms) => (ms ? ms / 5 : 250))));
  let beatAt = startedAt;
  const clock = setInterval(() => {
    const now = Date.now();
    const gap = now - seenAt;
    seenAt = now;
    if (gap - tickMs > SLEEP_GAP_MS) {
      sleptMs += gap - tickMs;
      startAt += gap - tickMs;
      aliveAt = now;
    } else if (questions.size) {
      // Time spent waiting for a person counts towards neither limit.
      startAt += gap;
      aliveAt = now;
    }
    if (now - beatAt >= heartbeatMs) {
      beatAt = now;
      try {
        onHeartbeat?.({ lastOutputAt, sleptMs });
      } catch (error) {
        console.error(`Heartbeat failed: ${(error as Error).message}`);
      }
    }
    if (ended || stopped || !launched) return;
    if (openTools.size || jobs || retryAt > now) aliveAt = Math.max(aliveAt, now);
    if (timeoutMs && now - startAt >= timeoutMs) stop({ failure: `timed out after ${after(timeoutMs)}` });
    else if (idleMs && now - aliveAt >= idleMs) stop({ failure: `stalled: no output for ${after(idleMs)}` });
  }, tickMs);

  try {
    await follow();
    await setEnvironment();
    live.onSession?.(session);
    if (!stopped) {
      await prompt(request.prompt);
      launched = true;
      startAt = aliveAt = Date.now();
    }
    while (launched && !stopped) {
      await sleep(Math.min(tickMs, 100));
      if (stopped) break;
      if (lost) {
        try {
          await recover();
        } catch (error) {
          failure ??= `lost the OpenCode server: ${(error as Error).message}`;
          break;
        }
        continue;
      }
      const grace = ended?.outcome === 'interrupted' && ended.reason === 'user' ? interruptGraceMs : settleMs;
      if (!ended || Date.now() - endedAt < grace) continue;
      // A request that fails here means the server is going; the stream says so next.
      const over = await quiet().catch(() => false);
      if (over && ended && !lost) break;
      endedAt = Date.now() - grace + settleMs;
    }
    await interrupting;
    // Its last words, such as what it spent, follow the interrupt.
    for (const until = Date.now() + INTERRUPT_MS; stopped && launched && !ended && !lost && Date.now() < until;) await sleep(20);
    await queue;
    // A provider's error is passed on even when this side stopped the run: limits are read from it.
    if (ended && ended.outcome !== 'succeeded' && (!stopped || ended.outcome === 'failed')) {
      lines.error(ended.error ?? { type: 'aborted', message: `Session interrupted: ${ended.reason ?? 'unknown'}` });
      failure ??= 'exit 1';
    }
    // Persistent shells outlive the turn by design; `run` stops the ones it started, and so does this.
    for (const job of await jobList()) {
      if (job.kind === 'shell' && job.persistent === true) await call(server, 'POST', `/api/experimental/job/${job.id}/cancel?quiet=true`).catch(() => {});
    }
  } catch (error) {
    failure ??= (error as Error).message;
    if (launched) await call(server, 'POST', `/api/session/${session}/interrupt`, undefined, INTERRUPT_MS).catch(() => {});
  } finally {
    clearInterval(clock);
    release();
    signal?.removeEventListener('abort', onAbort);
    closing.abort();
    if (questions.size) {
      for (const asked of questions.values()) {
        clearTimeout(asked.timer);
        await call(server, 'DELETE', `/api/session/${asked.session}/form/${asked.form}`, undefined, INTERRUPT_MS).catch(() => {});
      }
      questions.clear();
      tell();
    }
    if (trace !== undefined) closeSync(trace);
    trace = undefined;
  }

  // With no other handler, the signal still has to end this process.
  if (stopped?.signal && process.listenerCount(stopped.signal) === 0) process.kill(process.pid, stopped.signal);
  failure = stopped?.failure ?? failure;
  return { launched, sessionId: session, ...failure !== undefined && { failure }, ...sleptMs >= 1000 && { sleptSeconds: Math.round(sleptMs / 1000) } };
}

/** Where a question is: a subagent's carries its session in the id. */
const formAt = (session: string, question: string) => {
  const [form, owner = session] = question.split('/').reverse();
  return `/api/session/${owner}/form/${form}`;
};

/** Answers a question of a live run. False when it was answered or withdrawn meanwhile. */
export async function answerLive({ gitDir, session, question, answer }: { gitDir: string; session: string; question: string; answer: string }): Promise<boolean> {
  const server = await findServer({ gitDir });
  if (!server) return false;
  const path = formAt(session, question);
  try {
    const { data } = await call<{ data: Form }>(server, 'GET', path);
    if (data.state?.status !== 'pending') return false;
    await call(server, 'POST', `${path}/reply`, { answer: asAnswer(data.fields, answer) });
    return true;
  } catch (error) {
    if (error instanceof ApiError && (error.status === 404 || error.status === 409)) return false;
    throw error;
  }
}

/** Stops sessions whose runner is gone. */
export async function stopSession({ gitDir, session }: { gitDir: string; session: string }): Promise<boolean> {
  const server = await findServer({ gitDir });
  if (!server) return false;
  return call<{ interrupted?: boolean }>(server, 'POST', `/api/session/${session}/interrupt`).then((answer) => answer?.interrupted !== false, () => false);
}

/** Interrupts every running session of factory's whose runner is gone, and says which. */
export async function stopOrphans({ gitDir }: { gitDir: string }): Promise<string[]> {
  const server = await findServer({ gitDir });
  if (!server) return [];
  const stopped: string[] = [];
  for (const session of await activeSessions(server)) {
    const metadata = (await call<SessionInfo>(server, 'GET', `/api/session/${session}`).catch(() => undefined))?.data.metadata;
    if (metadata?.factory !== 1 || typeof metadata.pid !== 'number' || isAlive(metadata.pid)) continue;
    if (await stopSession({ gitDir, session })) stopped.push(session);
  }
  return stopped;
}

/** A link that signs a browser or the phone app in once, within five minutes, without showing the password. */
export async function pairingCode(server: LiveServer): Promise<string> {
  return (await call<{ code: string }>(server, 'POST', '/api/pair')).code;
}

/** The address that opens one session in a browser, signed in. `base` is where the browser reaches the server. */
export async function openAddress({ gitDir, session, base }: { gitDir: string; session: string; base?: string }): Promise<{ web: string; app: string } | undefined> {
  const server = await findServer({ gitDir });
  if (!server) return undefined;
  const root = (base ?? server.url).replace(/\/+$/, '');
  return { web: `${root}/?session=${session}#pair=${await pairingCode(server)}`, app: `opencode://session/${session}` };
}
