/** Foreground daemon lifecycle: lock, database, HTTP bind, runtime file, scheduler. */

import { createDataDir, lockPath, makeRuntimeFile, removeRuntimeIfPid, runtimePath, writeRuntimeAtomic, type Config } from './config.ts';
import { DaemonLock, openMigrated } from './db.ts';
import { Engine } from './engine/engine.ts';
import { createServer } from './http/server.ts';
import { VERSION } from './version.ts';
import { existsSync } from 'node:fs';

export async function serve(config: Config): Promise<void> {
  createDataDir(config);
  const lock = DaemonLock.acquire(lockPath(config));
  const db = openMigrated(`${config.dataDir}/lightflow.db`);
  const engine = new Engine(db);
  const runtime = makeRuntimeFile(config, config.port, VERSION);

  let closed = false;
  let server: ReturnType<typeof Bun.serve> | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  let resolveDone: () => void = () => {};
  const done = new Promise<void>((resolve) => { resolveDone = resolve; });

  const close = (): void => {
    if (closed) return;
    closed = true;
    if (timer !== null) clearInterval(timer);
    try {
      server?.stop(true);
    } catch {
      // Already stopped.
    }
    removeRuntimeIfPid(runtimePath(config), process.pid);
    try {
      db.close();
    } catch {
      // Already closed.
    }
    lock.release();
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    console.log('[lightflow] daemon stopped');
    resolveDone();
  };

  const onSignal = (): void => close();

  const requestShutdown = (): void => {
    setTimeout(close, 50);
  };

  server = createServer({ engine, config, runtime, requestShutdown }, config.port);
  runtime.port = server.port ?? config.port;
  writeRuntimeAtomic(runtime, runtimePath(config));

  engine.tick();
  timer = setInterval(() => {
    try {
      engine.tick();
    } catch (error) {
      console.error(`[lightflow] scheduler tick failed: ${(error as Error).message}`);
    }
  }, 250);

  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);

  console.log(`[lightflow] daemon listening on http://${runtime.host}:${runtime.port} (data ${config.dataDir})`);
  await done;
}

export function daemonRuntimeExists(config: Config): boolean {
  return existsSync(runtimePath(config));
}
