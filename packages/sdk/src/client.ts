import {
  collectorExposureEventSchema,
  trackEventSchema,
  userContextSchema,
  type CollectorEvent,
  type EventProperties,
  type ExperimentConfig,
  type ExposureEvent,
  type FlagConfig,
  type FlagType,
  type FlagValue,
  type FlagValueByType,
  type SegmentConfig,
  type UserContext,
} from '@lever/schemas';

import { Backoff } from './backoff.js';
import { ConfigCache, parseStreamMessage } from './config-cache.js';
import { StreamConnection } from './connection.js';
import { defaultEvaluator, type Evaluator } from './evaluator.js';
import { EventQueue } from './event-queue.js';
import { EventSender } from './event-sender.js';
import { ExposureDedup } from './exposure-dedup.js';
import { ExposureHub, type ExposureListener } from './exposure.js';
import { consoleLogger, OncePerKey, type LeverLogger } from './logger.js';
import { ClientCounters, type LeverClientMetrics } from './metrics.js';
import {
  DEFAULT_READY_TIMEOUT_MS,
  resolveOptions,
  type LeverClientOptions,
  type ResolvedOptions,
} from './options.js';
import type { SseMessage } from './sse.js';
import { SDK_VERSION } from './version.js';

/** `unauthorized`: the API key was rejected (401, 403 or 404), so waiting longer cannot help. */
export type ReadyResult = 'ready' | 'timeout' | 'closed' | 'unauthorized';

export interface LeverClient {
  /**
   * Resolves when the first valid configuration arrives, on timeout, or as soon as the API key is
   * rejected. Never rejects (D2).
   */
  ready(options?: { timeoutMs?: number }): Promise<ReadyResult>;
  /** Value of a flag for the user, or the default (AC-5.1, D7). Never throws. */
  getFlag(key: string, user: UserContext, defaultValue: boolean): boolean;
  getFlag(key: string, user: UserContext, defaultValue: string): string;
  getFlag(key: string, user: UserContext, defaultValue: number): number;
  getFlag<T extends FlagValueByType['json']>(key: string, user: UserContext, defaultValue: T): T;
  /** Variant key of the user (AC-5.2); null without config or for an unknown experiment (D6). */
  getVariant(key: string, user: UserContext): string | null;
  /**
   * Adds a listener called on every variant assignment (AC-5.7): a running experiment and a user
   * inside its segment (D10). Returns the function that removes the listener.
   */
  onExposure(listener: (event: ExposureEvent) => void): () => void;
  /**
   * Records a custom event for the user (002/AC-1.1). Returns at once and never throws: the event
   * is queued and sent in the background. An invalid event is dropped with a warning (AC-1.7).
   * A no-op when the client has no `events` option.
   */
  track(name: string, user: UserContext, properties?: EventProperties): void;
  /** Sends what is queued; resolves when it was sent, dropped or sending stopped. Never rejects. */
  flush(): Promise<void>;
  /** Counters and config age for the app to expose (spec 001 section 10, D11). */
  getMetrics(): LeverClientMetrics;
  /**
   * Stops the stream and timers and makes a last, time-limited attempt to send queued events
   * (`events.closeTimeoutMs`). Evaluations keep using the last configuration. Never rejects.
   */
  close(): Promise<void>;
}

/** Injected by the tests only; the public client always uses the defaults (sdk plan, D13). */
export interface ClientDeps {
  evaluator: Evaluator;
  now: () => number;
  random: () => number;
}

export const defaultDeps: ClientDeps = {
  evaluator: defaultEvaluator,
  now: Date.now,
  random: Math.random,
};

function matchesFlagType(type: FlagType, value: FlagValue): boolean {
  switch (type) {
    case 'boolean':
      return typeof value === 'boolean';
    case 'string':
      return typeof value === 'string';
    case 'number':
      return typeof value === 'number';
    case 'json':
      return typeof value === 'object' && value !== null;
  }
}

/**
 * Error class name only: messages can carry input values. Guarded: a hostile thrown value can
 * make `instanceof` or property reads throw.
 */
function errorName(error: unknown): string {
  try {
    return error instanceof Error ? error.constructor.name : typeof error;
  } catch {
    return 'unknown';
  }
}

interface EventDelivery {
  queue: EventQueue;
  sender: EventSender;
  dedup: ExposureDedup;
  closeTimeoutMs: number;
}

class Client implements LeverClient {
  private readonly logger: LeverLogger;
  private readonly cache: ConfigCache;
  private readonly connection: StreamConnection;
  private readonly exposures: ExposureHub;
  private readonly counters = new ClientCounters();
  private readonly warned = new OncePerKey();
  /** Event warnings have their own cap, so dynamic event names cannot silence evaluation ones. */
  private readonly eventWarned = new OncePerKey();
  private readonly readyWaiters = new Set<(result: ReadyResult) => void>();
  private readonly events: EventDelivery | null;
  private closed = false;

  constructor(
    options: ResolvedOptions,
    private readonly deps: ClientDeps,
  ) {
    this.logger = options.logger ?? consoleLogger;
    this.cache = new ConfigCache(deps.now);
    this.exposures = new ExposureHub(this.logger);
    this.connection = new StreamConnection({
      baseUrl: options.baseUrl,
      apiKey: options.apiKey,
      heartbeatTimeoutMs: options.heartbeatTimeoutMs,
      backoff: new Backoff(options.backoff, deps.random),
      logger: this.logger,
      onMessage: (message) => this.handleMessage(message),
      onStateChange: (state) => {
        if (state !== 'unauthorized') return;
        for (const finish of [...this.readyWaiters]) finish('unauthorized');
      },
    });
    this.connection.start();
    this.events = options.events ? this.createEventDelivery(options) : null;
  }

  ready({
    timeoutMs = DEFAULT_READY_TIMEOUT_MS,
  }: { timeoutMs?: number } = {}): Promise<ReadyResult> {
    if (this.closed) return Promise.resolve('closed');
    if (this.cache.current !== null) return Promise.resolve('ready');
    if (this.connection.state === 'unauthorized') return Promise.resolve('unauthorized');
    return new Promise((resolve) => {
      const finish = (result: ReadyResult): void => {
        clearTimeout(timer);
        this.readyWaiters.delete(finish);
        resolve(result);
      };
      const timer = setTimeout(() => {
        finish('timeout');
      }, timeoutMs);
      this.readyWaiters.add(finish);
    });
  }

  getFlag(key: string, user: UserContext, defaultValue: boolean): boolean;
  getFlag(key: string, user: UserContext, defaultValue: string): string;
  getFlag(key: string, user: UserContext, defaultValue: number): number;
  getFlag<T extends FlagValueByType['json']>(key: string, user: UserContext, defaultValue: T): T;
  getFlag(key: string, user: UserContext, defaultValue: FlagValue): FlagValue {
    this.counters.flagEvaluations += 1;
    if (!this.isValidUser(user)) return defaultValue;
    const loaded = this.cache.current;
    if (loaded === null) return defaultValue;

    const flag = loaded.flags.get(key);
    if (flag === undefined) {
      this.warnOnce(`flag:${key}`, { flagKey: key }, 'unknown flag; serving the default value');
      return defaultValue;
    }
    if (!matchesFlagType(flag.type, defaultValue)) {
      this.warnOnce(
        `flag-type:${key}`,
        { flagKey: key, flagType: flag.type },
        'default value does not match the flag type; serving the default value',
      );
      return defaultValue;
    }

    return this.evaluateFlag(flag, user, loaded.segments, defaultValue);
  }

  getVariant(key: string, user: UserContext): string | null {
    this.counters.experimentEvaluations += 1;
    if (!this.isValidUser(user)) return null;
    const loaded = this.cache.current;
    if (loaded === null) return null;

    const experiment = loaded.experiments.get(key);
    if (experiment === undefined) {
      this.warnOnce(`experiment:${key}`, { experimentKey: key }, 'unknown experiment');
      return null;
    }

    let variantKey: string;
    try {
      variantKey = this.deps.evaluator.evaluateExperiment(experiment, user, loaded.segments);
    } catch (error) {
      this.reportEvaluationError(`experiment-error:${key}`, { experimentKey: key }, error);
      return null;
    }
    if (this.isAssigned(experiment, user, loaded.segments)) {
      const exposure: ExposureEvent = {
        type: 'exposure',
        experimentKey: experiment.key,
        variantKey,
        userId: user.id,
        configVersion: loaded.version,
        timestamp: new Date(this.deps.now()).toISOString(),
      };
      this.exposures.emit(exposure);
      this.queueExposure(exposure);
    }
    return variantKey;
  }

  onExposure(listener: ExposureListener): () => void {
    return this.exposures.add(listener);
  }

  track(name: string, user: UserContext, properties?: EventProperties): void {
    const events = this.events;
    if (events === null) return;
    if (this.closed) {
      this.dropAfterClose();
      return;
    }
    try {
      const reason = this.buildTrackEvent(name, user, properties);
      if (typeof reason === 'string') {
        this.dropInvalidTrack(name, reason);
        return;
      }
      this.enqueueEvent(events, reason, `track:${name}`);
    } catch (error) {
      // track() never throws into the app, whatever the input was. The error is logged by name
      // only: its message could echo input values.
      this.counters.eventsDropped += 1;
      this.warnEventOnce(
        'track-error',
        () => ({ errorName: errorName(error) }),
        'track failed unexpectedly; event dropped',
      );
    }
  }

  flush(): Promise<void> {
    return this.events?.sender.flush() ?? Promise.resolve();
  }

  getMetrics(): LeverClientMetrics {
    const events = this.events;
    return {
      flagEvaluations: this.counters.flagEvaluations,
      experimentEvaluations: this.counters.experimentEvaluations,
      evaluationErrors: this.counters.evaluationErrors,
      invalidMessages: this.counters.invalidMessages,
      reconnects: this.connection.reconnects,
      configVersion: this.cache.current?.version ?? null,
      configAgeMs: this.cache.ageMs(),
      connection: this.connection.state,
      events:
        events === null
          ? null
          : {
              enqueued: this.counters.eventsEnqueued,
              sent: events.sender.counters.sent,
              retried: events.sender.counters.retried,
              dropped:
                this.counters.eventsDropped + events.queue.dropped + events.sender.counters.dropped,
              rejected: events.sender.counters.rejected,
              queueSize: events.queue.size,
            },
    };
  }

  async close(): Promise<void> {
    this.closed = true;
    for (const finish of [...this.readyWaiters]) finish('closed');
    try {
      // allSettled: a failing stream close must not skip waiting for the bounded last send.
      const results = await Promise.allSettled([
        this.connection.close(),
        this.events?.sender.close(this.events.closeTimeoutMs),
      ]);
      for (const result of results) {
        if (result.status === 'rejected') {
          this.logger.error({ err: result.reason }, 'lever sdk close failed');
        }
      }
    } catch (error) {
      this.logger.error({ err: error }, 'lever sdk close failed');
    }
  }

  private createEventDelivery(options: ResolvedOptions): EventDelivery | null {
    const events = options.events;
    if (events === undefined) return null;
    const queue = new EventQueue({ maxSize: events.maxQueueSize });
    const sender = new EventSender({
      url: `${events.url.replace(/\/+$/, '')}/v1/events`,
      apiKey: options.apiKey,
      queue,
      maxBatchSize: events.maxBatchSize,
      flushIntervalMs: events.flushIntervalMs,
      backoff: new Backoff({ initialDelayMs: 500, maxDelayMs: 30_000 }, this.deps.random),
      logger: this.logger,
      now: this.deps.now,
    });
    sender.start();
    return {
      queue,
      sender,
      dedup: new ExposureDedup(events.exposureDedupSize),
      closeTimeoutMs: events.closeTimeoutMs,
    };
  }

  /** Builds a valid track event, or returns the reason (paths and messages only) it is invalid. */
  private buildTrackEvent(
    name: string,
    user: UserContext,
    properties: EventProperties | undefined,
  ): CollectorEvent | string {
    const userResult = userContextSchema.safeParse(user);
    if (!userResult.success) return 'invalid user context';
    const result = trackEventSchema.safeParse({
      type: 'track',
      eventId: crypto.randomUUID(),
      name,
      userId: userResult.data.id,
      timestamp: new Date(this.deps.now()).toISOString(),
      properties: properties ?? {},
      sdk: { name: '@lever/sdk', version: SDK_VERSION },
    });
    if (result.success) return result.data;
    return result.error.issues
      .map((issue) => `${issue.path.map(String).join('.') || '(root)'}: ${issue.message}`)
      .join('; ');
  }

  private dropInvalidTrack(name: unknown, reason: string): void {
    this.counters.eventsDropped += 1;
    const label = typeof name === 'string' ? name.slice(0, 64) : typeof name;
    if (this.eventWarned.first(`track-invalid:${label}`)) {
      this.logger.warn({ eventName: label, reason }, 'invalid track event dropped');
    }
  }

  /** Queues the first exposure of each user, experiment and variant (Q11). Never throws. */
  private queueExposure(exposure: ExposureEvent): void {
    const events = this.events;
    if (events === null) return;
    if (this.closed) {
      this.dropAfterClose();
      return;
    }
    try {
      const key = JSON.stringify([exposure.userId, exposure.experimentKey, exposure.variantKey]);
      if (events.dedup.seen(key)) return;
      const result = collectorExposureEventSchema.safeParse({
        ...exposure,
        eventId: crypto.randomUUID(),
        sdk: { name: '@lever/sdk', version: SDK_VERSION },
      });
      if (!result.success) {
        this.counters.eventsDropped += 1;
        this.warnEventOnce('exposure-invalid', () => ({}), 'invalid exposure event dropped');
        return;
      }
      this.enqueueEvent(events, result.data, 'exposure');
    } catch (error) {
      this.counters.eventsDropped += 1;
      this.warnEventOnce(
        'exposure-queue',
        () => ({ errorName: errorName(error) }),
        'exposure could not be queued',
      );
    }
  }

  private enqueueEvent(events: EventDelivery, event: CollectorEvent, onceKey: string): void {
    if (events.sender.enqueue(event) === 'queued') {
      this.counters.eventsEnqueued += 1;
      return;
    }
    this.counters.eventsDropped += 1;
    this.warnEventOnce(
      `too-large:${onceKey}`,
      () => ({ eventType: event.type }),
      'event too large for a batch; dropped',
    );
  }

  /** Events after close() are not queued: nothing would send them. Counted, one warning. */
  private dropAfterClose(): void {
    this.counters.eventsDropped += 1;
    this.warnEventOnce('closed', () => ({}), 'event dropped: the client is closed');
  }

  /** Warns once per key on the event cap. Never throws, even if the fields or the logger do. */
  private warnEventOnce(
    onceKey: string,
    fields: () => Record<string, unknown>,
    message: string,
  ): void {
    try {
      if (this.eventWarned.first(onceKey)) this.logger.warn(fields(), message);
    } catch {
      // Logging must never break the hot path.
    }
  }

  private evaluateFlag(
    flag: FlagConfig,
    user: UserContext,
    segments: ReadonlyMap<string, SegmentConfig>,
    defaultValue: FlagValue,
  ): FlagValue {
    let value: FlagValue;
    try {
      value = this.deps.evaluator.evaluateFlag(flag, user, segments);
    } catch (error) {
      this.reportEvaluationError(`flag-error:${flag.key}`, { flagKey: flag.key }, error);
      return defaultValue;
    }
    if (!matchesFlagType(flag.type, value)) {
      this.reportEvaluationError(
        `flag-error:${flag.key}`,
        { flagKey: flag.key },
        new TypeError(`evaluator returned a value that is not of type ${flag.type}`),
      );
      return defaultValue;
    }
    return value;
  }

  /**
   * Whether the user takes part in the experiment, so the assignment is an exposure (D10): the
   * experiment is running and the user is inside its segment, as decided by the author's
   * `matchesSegment`. Other users get the control variant but are not exposed.
   */
  private isAssigned(
    experiment: ExperimentConfig,
    user: UserContext,
    segments: ReadonlyMap<string, SegmentConfig>,
  ): boolean {
    if (experiment.status !== 'running') return false;
    if (experiment.segmentKey === null) return true;
    const segment = segments.get(experiment.segmentKey);
    // The config schema guarantees the segment exists; this only guards the type.
    if (segment === undefined) return false;
    try {
      return this.deps.evaluator.matchesSegment(segment, user);
    } catch (error) {
      this.reportEvaluationError(
        `segment-error:${experiment.key}`,
        { experimentKey: experiment.key, segmentKey: segment.key },
        error,
      );
      return false;
    }
  }

  private handleMessage(message: SseMessage): boolean {
    const parsed = parseStreamMessage(message);
    switch (parsed.kind) {
      case 'ignored':
        this.logger.debug({ event: parsed.event }, 'unknown stream event ignored');
        return false;
      case 'invalid':
        this.counters.invalidMessages += 1;
        this.logger.error(
          { event: parsed.event, reason: parsed.reason },
          'invalid stream message discarded; keeping the last valid configuration',
        );
        return false;
      case 'ping':
        this.cache.markFresh();
        return false;
      case 'config': {
        const result = this.cache.apply(parsed.config);
        if (result === 'applied') {
          this.logger.info({ version: parsed.config.version }, 'configuration applied');
          for (const finish of [...this.readyWaiters]) finish('ready');
        } else if (result === 'older') {
          this.logger.warn(
            { version: parsed.config.version, currentVersion: this.cache.current?.version },
            'older configuration ignored',
          );
        }
        return true;
      }
    }
  }

  private isValidUser(user: UserContext): boolean {
    try {
      if (userContextSchema.safeParse(user).success) return true;
    } catch {
      // A hostile object (throwing getter) is an invalid user, never an exception for the app.
    }
    this.warnOnce('invalid-user', {}, 'invalid user context; serving the default value');
    return false;
  }

  private reportEvaluationError(
    onceKey: string,
    fields: Record<string, unknown>,
    error: unknown,
  ): void {
    this.counters.evaluationErrors += 1;
    if (this.warned.first(onceKey)) {
      this.logger.error({ ...fields, err: error }, 'evaluation failed; serving the default value');
    }
  }

  private warnOnce(onceKey: string, fields: Record<string, unknown>, message: string): void {
    if (this.warned.first(onceKey)) this.logger.warn(fields, message);
  }
}

/**
 * Internal factory with injectable dependencies. Not exported by the package: the tests use it to
 * run without the author's evaluation (sdk plan, D13).
 */
export function createClient(options: LeverClientOptions, deps: ClientDeps): LeverClient {
  return new Client(resolveOptions(options), deps);
}

/**
 * Creates a Lever client (spec 001, US-5). It connects right away and never blocks: before the
 * first configuration arrives, flags return their defaults and variants return null (AC-5.5).
 * Evaluation always uses @lever/evaluation, the same code as the decision service (AC-5.8).
 */
export function createLeverClient(options: LeverClientOptions): LeverClient {
  return createClient(options, defaultDeps);
}
