import { stdSerializers } from 'pino';
import { describe, expect, it } from 'vitest';

import { serializeRequest } from './request-serializer.js';

/** What pino's own request serializer produces, which pino-http hands to ours. */
const serializedByPino = {
  id: 'req-1',
  method: 'GET',
  url: '/admin/users?email=someone%40example.com&limit=20',
  query: { email: 'someone@example.com', limit: '20' },
  params: {},
  headers: {
    host: 'api.internal',
    'user-agent': 'Mozilla/5.0',
    authorization: 'Bearer secret-token',
    cookie: 'session=secret',
    'x-api-key': 'another-secret',
    'x-forwarded-for': '203.0.113.9',
  },
  remoteAddress: '10.0.0.1',
  remotePort: 51_234,
};

describe('serializeRequest', () => {
  it('logs the path without its query string, and no query object (#100)', () => {
    const logged = serializeRequest(serializedByPino);
    expect(logged.url).toBe('/admin/users');
    expect(logged).not.toHaveProperty('query');
    expect(JSON.stringify(logged)).not.toContain('someone');
  });

  it('logs only allow-listed headers, so unknown credential headers never appear', () => {
    expect(serializeRequest(serializedByPino)).toEqual({
      id: 'req-1',
      method: 'GET',
      url: '/admin/users',
      headers: { host: 'api.internal', 'user-agent': 'Mozilla/5.0' },
      remoteAddress: '10.0.0.1',
      remotePort: 51_234,
    });
  });

  it('also takes a raw request, serializing it with pino first', () => {
    const raw = {
      id: 'req-2',
      method: 'POST',
      url: '/auth/login?next=%2Fme',
      headers: { 'content-type': 'application/json', cookie: 'session=secret' },
      socket: { remoteAddress: '10.0.0.2', remotePort: 1 },
    };
    expect(stdSerializers.req).toBeTypeOf('function');
    const logged = serializeRequest(raw);
    expect(logged.url).toBe('/auth/login');
    expect(logged.headers).toEqual({ 'content-type': 'application/json' });
  });
});
