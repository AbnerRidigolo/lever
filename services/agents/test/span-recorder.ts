import { node } from '@opentelemetry/sdk-node';
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  type ReadableSpan,
} from '@opentelemetry/sdk-trace-base';

const exporter = new InMemorySpanExporter();
new node.NodeTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] }).register();

/** Spans finished in this test file; importing the module installs the tracer provider. */
export const spans = {
  all: (): ReadableSpan[] => exporter.getFinishedSpans(),
  reset: (): void => {
    exporter.reset();
  },
  named(name: string): ReadableSpan {
    const span = exporter.getFinishedSpans().find((candidate) => candidate.name === name);
    if (span === undefined) throw new Error(`span ${name} not found`);
    return span;
  },
};
