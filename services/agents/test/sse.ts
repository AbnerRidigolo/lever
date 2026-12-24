import { chatStreamEventSchema, type ChatStreamEvent } from '@lever/schemas';

export interface ReceivedStream {
  events: ChatStreamEvent[];
  comments: number;
  /** The blocks as they came. */
  raw: string;
}

/** Reads a chat stream to its end. */
export async function readStream(response: Response): Promise<ReceivedStream> {
  const raw = await response.text();
  const received: ReceivedStream = { events: [], comments: 0, raw };
  for (const block of raw.split('\n\n').filter((text) => text.length > 0)) {
    if (block.startsWith(':')) {
      received.comments += 1;
      continue;
    }
    const field = (name: string) =>
      block
        .split('\n')
        .find((line) => line.startsWith(`${name}: `))
        ?.slice(name.length + 2);
    received.events.push(
      chatStreamEventSchema.parse({
        event: field('event'),
        data: JSON.parse(field('data') ?? 'null') as unknown,
      }),
    );
  }
  return received;
}
