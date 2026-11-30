// What the end-to-end tests drive: the server and the built web app, on a throwaway database filled from
// seed.sql, in front of a fake Camptocamp. VERSANT_TEST_DATABASE_URL names a Postgres where the database may be
// created (CI sets it; postgres://localhost/postgres on the Mac). Gives back what undoes it all.
import { execFileSync, spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { E2E_PORT, SUMMIT, SUMMIT_ROUTES } from './place.ts';

const root = fileURLToPath(new URL('..', import.meta.url));

function psql(url: string, ...args: string[]): void {
  execFileSync('psql', [url, '-q', '-v', 'ON_ERROR_STOP=1', ...args], { stdio: 'inherit' });
}

/** Camptocamp as the server asks it for a summit's page: the routes it links to the one summit it knows. */
async function fakeCamptocamp(): Promise<{ url: string; server: Server }> {
  const server = createServer((req, res) => {
    const known = req.url?.startsWith(`/waypoints/${SUMMIT}?`) || req.url === `/waypoints/${SUMMIT}`;
    const documents = SUMMIT_ROUTES.map((id) => ({ document_id: id }));
    res.writeHead(known ? 200 : 404, { 'content-type': 'application/json' });
    res.end(known ? JSON.stringify({ document_id: SUMMIT, associations: { all_routes: { documents } } }) : '{}');
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('the fake Camptocamp has no port');
  return { url: `http://127.0.0.1:${address.port}`, server };
}

/** Waits for the server's health, which it answers once every migration is applied. */
async function healthy(url: string, server: ChildProcess): Promise<void> {
  for (let i = 0; i < 120; i++) {
    if (server.exitCode !== null) throw new Error(`the server stopped (exit ${server.exitCode})`);
    const up = await globalThis.fetch(url).then(
      (r) => r.ok,
      () => false,
    );
    if (up) return;
    await sleep(250);
  }
  throw new Error(`${url} did not answer within 30 s`);
}

export default async function setup(): Promise<() => Promise<void>> {
  const admin = process.env['VERSANT_TEST_DATABASE_URL'];
  if (!admin) throw new Error('VERSANT_TEST_DATABASE_URL: a Postgres where the tests may create their database');
  const bin = process.env['VERSANT_BIN'] ?? `${root}server/target/debug/versant`;
  const web = `${root}deploy/dist/web`;
  for (const [path, how] of [
    [bin, 'cd server && cargo build'],
    [`${web}/index.html`, 'npm run build'],
  ] as const)
    if (!existsSync(path)) throw new Error(`${path} is missing: ${how}`);

  const name = `versant_e2e_${process.pid}`;
  psql(admin, '-c', `CREATE DATABASE ${name}`);
  const db = new URL(admin);
  db.pathname = `/${name}`;
  const camptocamp = await fakeCamptocamp();
  const server = spawn(bin, ['serve', '--addr', `127.0.0.1:${E2E_PORT}`, '--web', web], {
    env: { ...process.env, DATABASE_URL: db.href, VERSANT_C2C_API: camptocamp.url, RUST_LOG: 'warn' },
    stdio: 'inherit',
  });
  const stop = async (): Promise<void> => {
    server.kill();
    await new Promise((done) => camptocamp.server.close(done));
    psql(admin, '-c', `DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  };
  try {
    await healthy(`http://127.0.0.1:${E2E_PORT}/api/health`, server);
    psql(db.href, '-f', `${root}e2e/seed.sql`);
  } catch (e) {
    await stop();
    throw e;
  }
  return stop;
}
