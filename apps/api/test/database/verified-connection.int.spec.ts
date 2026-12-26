import { X509Certificate } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { PostgreSqlContainer } from '@testcontainers/postgresql';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { createPool } from '../../src/database/database.module.js';
import { composeImage } from '../support/images.js';

const BUNDLE = 'certs/aws-rds-eu-central-1.crt';
const AWS_AUTHORITIES = fileURLToPath(new URL(`../../${BUNDLE}`, import.meta.url));
const DATABASE_MODULE = fileURLToPath(
  new URL('../../../../infra/modules/database/passwords.tf', import.meta.url),
);
const MAKE_CERTIFICATE = `openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj /CN=test \
  -addext subjectAltName=DNS:localhost -keyout /tmp/server.key -out /tmp/server.crt 2>/dev/null \
  && chown postgres /tmp/server.key && chmod 600 /tmp/server.key`;

/** `sslmode=verify-full&sslrootcert=…`, as infra/modules/database puts it into DATABASE_URL. */
describe('a checked database connection (real Postgres with TLS)', () => {
  let container: StartedPostgreSqlContainer;
  let folder: string;
  let authority: string;

  beforeAll(async () => {
    container = await new PostgreSqlContainer(composeImage('postgres')).start();
    expect((await container.exec(['sh', '-c', MAKE_CERTIFICATE])).exitCode).toBe(0);
    const { output } = await container.exec(['cat', '/tmp/server.crt']);
    folder = await mkdtemp(join(tmpdir(), 'shop-tls-'));
    authority = join(folder, 'authority.crt');
    await writeFile(authority, output);
    const pool = createPool(container.getConnectionUri());
    await pool.query(`ALTER SYSTEM SET ssl_cert_file = '/tmp/server.crt'`);
    await pool.query(`ALTER SYSTEM SET ssl_key_file = '/tmp/server.key'`);
    await pool.query('ALTER SYSTEM SET ssl = on');
    await pool.query('SELECT pg_reload_conf()');
    await pool.end();
    // The server takes the new settings a moment later.
    await vi.waitFor(() => encrypted('localhost', authority), { timeout: 10_000, interval: 100 });
  });

  afterAll(async () => {
    await container.stop();
    await rm(folder, { recursive: true });
  });

  async function encrypted(host: string, rootCertificate?: string): Promise<unknown> {
    const url = new URL(container.getConnectionUri());
    url.hostname = host;
    url.searchParams.set('sslmode', 'verify-full');
    if (rootCertificate !== undefined) url.searchParams.set('sslrootcert', rootCertificate);
    const pool = createPool(url.toString());
    try {
      const { rows } = await pool.query<{ ssl: boolean }>(
        'SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()',
      );
      return rows[0]?.ssl;
    } finally {
      await pool.end();
    }
  }

  it('connects encrypted to a server whose authority it was given', async () => {
    expect(await encrypted('localhost', authority)).toBe(true);
  });

  it('refuses a server from any other authority, or under another name', async () => {
    await expect(encrypted('localhost', AWS_AUTHORITIES)).rejects.toThrow(/self-signed/);
    await expect(encrypted('localhost')).rejects.toThrow(/self-signed/);
    await expect(encrypted('127.0.0.1', authority)).rejects.toThrow(/does not match/);
  });

  it('has AWS’s authorities where the infrastructure looks for them', async () => {
    expect(await readFile(DATABASE_MODULE, 'utf8')).toContain(`sslrootcert=/app/${BUNDLE}"`);
    const bundle = await readFile(AWS_AUTHORITIES, 'utf8');
    const certificates = bundle.match(/-----BEGIN[^]+?-----END CERTIFICATE-----/g) ?? [];
    expect(certificates.length).toBeGreaterThan(0);
    for (const certificate of certificates) {
      const { ca, subject } = new X509Certificate(certificate);
      expect(ca).toBe(true);
      expect(subject).toContain('Amazon RDS eu-central-1 Root CA');
    }
  });
});
