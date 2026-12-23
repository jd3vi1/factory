/** OpenCode cannot enforce an answer format, so it is asked for in the prompt and read from the last message. */
import { parseData, parseResult } from './types.ts';

const shape = (schema: string) => `only one JSON object, with no text around it and no code fence, matching this JSON Schema:\n${schema}`;

export const withAnswerFormat = (prompt: string, schema: string) =>
  `${prompt}\n\nWhen the work is done, your last message must be ${shape(schema)}`;

export const askAgain = (schema: string) =>
  `Your last message was not the answer asked for. Do no other work and call no tools. Reply with ${shape(schema)}`;

const object = (text: string): object | undefined => {
  const data = parseData(text);
  return Array.isArray(data) ? undefined : data as object | undefined;
};

/** The JSON object a message holds: all of it, in its last code fence, or at the end of its prose. */
export function readAnswer(message: string): object | undefined {
  const text = message.trim();
  const fenced = [...text.matchAll(/```(?:json)?[ \t]*\n([\s\S]*?)```/g)].at(-1)?.[1];
  const whole = object(text) ?? (fenced === undefined ? undefined : object(fenced.trim()));
  if (whole || !text.endsWith('}')) return whole;
  // From the left, so that the outermost object wins over one nested in it.
  for (let at = text.indexOf('{'); at >= 0; at = text.indexOf('{', at + 1)) {
    const found = object(text.slice(at));
    if (found) return found;
  }
}

/** Whether `data` is the answer the schema asks for, as far as the runner relies on it. */
export function answers(data: unknown, schema: string): boolean {
  if (typeof data !== 'object' || data === null) return false;
  const wanted = parseData(schema) as { required?: string[]; properties?: { status?: unknown } } | undefined;
  if (wanted?.properties?.status && !parseResult(data)) return false;
  return (wanted?.required ?? []).every((key) => key === 'question' || Object.hasOwn(data, key));
}
