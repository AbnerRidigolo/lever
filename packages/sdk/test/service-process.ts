import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';

import { eventually } from './helpers.js';

/** A free TCP port on the loopback interface. */
export async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => {
        if (address === null || typeof address === 'string') reject(new Error('no port'));
        else resolve(address.port);
      });
    });
  });
}

export interface ServiceProcessOptions {
  /** Name used in error messages. */
  label: string;
  /** Built entry point (`dist/main.js`), run with the current Node. */
  main: string;
  /** Environment added to `process.env`. */
  env: Record<string, string>;
  port: number;
}

/**
 * A real Lever service run as a black box in a child process: no file of the service is imported
 * or changed. Started and stopped by the tests; `start` waits for `/healthz`.
 */
export class ServiceProcess {
  private child: ChildProcess | undefined;
  private output = '';

  constructor(private readonly options: ServiceProcessOptions) {}

  get port(): number {
    return this.options.port;
  }

  get url(): string {
    return `http://127.0.0.1:${this.options.port}`;
  }

  /** Starts the service and waits until `/healthz` answers. */
  async start(): Promise<void> {
    const { label, main, env } = this.options;
    const child = spawn(process.execPath, [main], {
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.child = child;
    const collect = (chunk: Buffer): void => {
      this.output = (this.output + chunk.toString('utf8')).slice(-4_000);
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);

    try {
      await eventually(
        async () => {
          if (child.exitCode !== null) {
            throw new Error(`${label} exited with ${child.exitCode}: ${this.output}`);
          }
          const response = await fetch(`${this.url}/healthz`);
          if (!response.ok) throw new Error(`healthz answered ${response.status}`);
        },
        { timeoutMs: 20_000, intervalMs: 100 },
      );
    } catch (error) {
      await this.stop();
      throw error;
    }
  }

  /** Kills the service, as a crash would. */
  async stop(): Promise<void> {
    const child = this.child;
    this.child = undefined;
    if (child === undefined) return;
    if (child.exitCode !== null || child.signalCode !== null) return;
    await new Promise<void>((resolve) => {
      child.once('exit', () => {
        resolve();
      });
      child.kill('SIGKILL');
    });
  }
}
