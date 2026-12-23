/**
 * The server's events as the lines `opencode run --format json` prints, so one reader serves both routes. The mapping
 * follows OpenCode's own non-interactive renderer.
 */
import type { Content, Fault, ServerEvent } from './client.ts';

/** A stored message of a session, as far as it is read here. */
export type Message = {
  id: string;
  type: string;
  time: { created: number; completed?: number };
  content?: ({ type: 'text' | 'reasoning'; text: string } | {
    type: 'tool'; id: string; name: string; time?: { created?: number; ran?: number; completed?: number };
    state: { status: string; input?: unknown; content?: Content[]; metadata?: unknown; error?: Fault };
  })[];
  finish?: string;
  cost?: number;
  tokens?: unknown;
  snapshot?: { start?: string; end?: string };
  outcome?: 'succeeded' | 'failed' | 'interrupted';
  error?: Fault;
};

export type Line = Record<string, unknown>;

type Tool = { partID: string; name: string; input: unknown; raw?: string; time: number; call?: object };

const partID = (eventID: string) => `prt_${eventID.replace(/^evt_/, '')}`;

/** A shell command's later content is a note to the model, not output. */
function outputText(tool: string, content: Content[] = []): string {
  const texts = content.flatMap((item) => (item.type === 'text' && item.text ? [item.text] : []));
  return tool === 'shell' || tool === 'bash' ? texts[0] ?? '' : texts.join('\n');
}

export function translator(sessionID: string, emit: (line: Line) => void) {
  const steps = new Map<string, 'started' | 'ended'>();
  const starts = new Map<string, { id: string; time: number }>();
  const tools = new Map<string, Tool>();
  const printed = new Set<string>();

  const line = (type: string, timestamp: number, data: object) => emit({ type, timestamp, sessionID, ...data });

  const step = (finish: boolean, time: number, id: string, messageID: string, rest: object) => {
    steps.set(messageID, finish ? 'ended' : 'started');
    line(finish ? 'step_finish' : 'step_start', time, { part: { id, sessionID, messageID, type: finish ? 'step-finish' : 'step-start', ...rest } });
  };

  const text = (type: 'text' | 'reasoning', key: string, id: string, messageID: string, value: string, start: number, end: number) => {
    if (printed.has(key)) return;
    printed.add(key);
    line(type, end, { part: { id, sessionID, messageID, type, text: value, time: { start, end } } });
  };

  const tool = (messageID: string, id: string, known: Tool, state: object, time: number) => {
    const key = `${messageID} ${id}`;
    if (printed.has(key)) return;
    printed.add(key);
    line('tool_use', time, { part: { partID: known.partID, sessionID, messageID, type: 'tool', id, tool: known.name, state } });
  };

  const done = (name: string, input: unknown, content: Content[] | undefined, metadata: object, time: object) =>
    ({ status: 'completed', input, output: outputText(name, content), title: name, metadata, time });

  return {
    error(error: unknown): void {
      line('error', Date.now(), { error });
    },

    event({ id, type, created = Date.now(), data }: ServerEvent): void {
      const messageID = data.assistantMessageID!;
      const textKey = () => `${type.includes('reasoning') ? 'reasoning' : 'text'} ${messageID} ${data.ordinal}`;
      const toolKey = `${messageID} ${data.id}`;
      switch (type) {
        case 'session.retry.scheduled':
          line('retry', created, { messageID, attempt: data.attempt, nextRetryAt: data.at, error: data.error });
          return;
        case 'session.step.started':
          // Each retried attempt of a step starts it again.
          if (!steps.has(messageID)) step(false, created, partID(id), messageID, { snapshot: data.snapshot });
          return;
        case 'session.step.ended':
          if (steps.get(messageID) !== 'ended') step(true, created, partID(id), messageID, { reason: data.finish, snapshot: data.snapshot, cost: data.cost, tokens: data.tokens });
          return;
        case 'session.text.started':
        case 'session.reasoning.started':
          starts.set(textKey(), { id: partID(id), time: created });
          return;
        case 'session.text.ended':
        case 'session.reasoning.ended': {
          const start = starts.get(textKey());
          text(type === 'session.text.ended' ? 'text' : 'reasoning', textKey(), start?.id ?? partID(id), messageID, data.text ?? '', start?.time ?? created, created);
          return;
        }
        case 'session.tool.input.started':
        case 'session.tool.called': {
          const known = tools.get(toolKey);
          tools.set(toolKey, {
            partID: known?.partID ?? partID(id), time: known?.time ?? created, name: data.name ?? known?.name ?? 'tool',
            input: data.input ?? {}, raw: known?.raw,
            ...type === 'session.tool.called' && { call: { executed: data.executed, state: data.native } },
          });
          return;
        }
        case 'session.tool.input.ended': {
          const known = tools.get(toolKey);
          if (known) known.raw = data.text;
          return;
        }
        case 'session.tool.success':
        case 'session.tool.failed': {
          const known = tools.get(toolKey) ?? { partID: partID(id), name: 'tool', input: {}, time: created };
          const call = { providerCall: known.call, providerResult: { executed: data.executed, state: data.native }, rawInput: known.raw };
          const time = { start: known.time, end: created };
          tool(messageID, data.id!, known, type === 'session.tool.success'
            ? done(known.name, known.input, data.content, { metadata: data.metadata, content: data.content, ...call }, time)
            : { status: 'error', input: known.input, error: data.error?.message, metadata: call, time }, created);
          return;
        }
      }
    },

    /** What the stored messages hold and no event told, after the stream was lost. */
    reconcile(messages: Message[]): void {
      for (const message of messages) {
        if (message.type !== 'assistant') continue;
        const start = message.time.created;
        const end = message.time.completed ?? start;
        const id = (part: string) => `prt_${message.id.replace(/^msg_/, '')}_${part}`;
        const seen = steps.get(message.id);
        if (!seen) step(false, start, id('step-start'), message.id, { snapshot: message.snapshot?.start });
        const ordinals = { text: 0, reasoning: 0 };
        for (const item of message.content ?? []) {
          if (item.type === 'tool') {
            const { state } = item;
            if (state.status === 'streaming' || state.status === 'running') continue;
            const time = { start: item.time?.ran ?? item.time?.created ?? start, end: item.time?.completed ?? end };
            const metadata = { metadata: state.metadata, content: state.content };
            tool(message.id, item.id, { partID: id(`tool-${item.id}`), name: item.name, input: state.input, time: time.start },
              state.status === 'completed'
                ? done(item.name, state.input, state.content, metadata, time)
                : { status: 'error', input: state.input, error: state.error?.message, metadata, time }, end);
            continue;
          }
          const kind = item.type;
          const ordinal = ordinals[kind]++;
          if (item.text) text(kind, `${kind} ${message.id} ${ordinal}`, id(`${kind}-${ordinal}`), message.id, item.text, start, end);
        }
        if (seen !== 'ended' && message.finish && message.tokens) {
          step(true, end, id('step-finish'), message.id, { reason: message.finish, snapshot: message.snapshot?.end, cost: message.cost ?? 0, tokens: message.tokens });
        }
      }
    },
  };
}
