import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
const STORE_DIR = dirname(require.resolve('@lever/store/package.json'));

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/** The built demo store (`next start`) in stub mode, as a black box in a child process. */
export class StoreProcess {
  private child: ChildProcess | undefined;
  private output = '';

  constructor(
    private readonly databaseUrl: string,
    readonly port: number,
    private readonly overrides = '',
  ) {}

  get url(): string {
    return `http://127.0.0.1:${String(this.port)}`;
  }

  async start(): Promise<void> {
    if (!existsSync(join(STORE_DIR, '.next', 'BUILD_ID'))) {
      throw new Error('apps/store is not built: run its build before these tests');
    }
    const child = spawn(
      process.execPath,
      ['node_modules/next/dist/bin/next', 'start', '--port', String(this.port)],
      {
        cwd: STORE_DIR,
        env: {
          ...process.env,
          STORE_SESSION_SECRET: 'traffic-test-fictitious-session-secret',
          LEVER_ADAPTER: 'stub',
          LEVER_STUB_OVERRIDES: this.overrides,
          DATABASE_URL: this.databaseUrl,
          LOG_LEVEL: 'warn',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    this.child = child;
    const collect = (chunk: Buffer): void => {
      this.output = (this.output + chunk.toString('utf8')).slice(-4000);
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    const deadline = Date.now() + 60_000;
    for (;;) {
      if (child.exitCode !== null) throw new Error(`store exited: ${this.output}`);
      try {
        if ((await fetch(`${this.url}/metrics`)).ok) return;
      } catch {
        // not listening yet
      }
      if (Date.now() > deadline) throw new Error(`store did not start: ${this.output}`);
      await sleep(200);
    }
  }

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
