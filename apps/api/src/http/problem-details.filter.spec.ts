import { BadRequestException, HttpStatus, NotFoundException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import {
  defaultProblemCode,
  ProblemException,
  toProblemDetails,
} from './problem-details.filter.js';

describe('extensions (#100)', () => {
  it('cannot set a detail on a 5xx, or any other standard member', () => {
    const problem = toProblemDetails(
      new ProblemException(HttpStatus.SERVICE_UNAVAILABLE, {
        extensions: {
          detail: 'connect ECONNREFUSED 10.0.3.7:5432',
          requestId: 'forged',
          type: 'https://example.com/x',
          status: 200,
          checks: { postgres: 'down' },
        },
      }),
      '/health/ready',
      'req-1',
    );
    expect(problem).toEqual({
      type: 'about:blank',
      title: 'Service Unavailable',
      status: 503,
      code: 'service_unavailable',
      instance: '/health/ready',
      requestId: 'req-1',
      checks: { postgres: 'down' },
    });
  });

  it('cannot add a request ID when the request has none', () => {
    const problem = toProblemDetails(
      new ProblemException(HttpStatus.BAD_REQUEST, { extensions: { requestId: 'forged' } }),
      '/x',
      undefined,
    );
    expect(problem).not.toHaveProperty('requestId');
  });
});

describe('toProblemDetails', () => {
  it('maps an HttpException to its status with a detail message and a code', () => {
    expect(toProblemDetails(new NotFoundException('Product not found'), '/p/1', 'r1')).toEqual({
      type: 'about:blank',
      title: 'Not Found',
      status: 404,
      code: 'not_found',
      detail: 'Product not found',
      instance: '/p/1',
      requestId: 'r1',
    });
  });

  it('keeps client error details', () => {
    expect(toProblemDetails(new BadRequestException('Bad SKU'), '/x', undefined).detail).toBe(
      'Bad SKU',
    );
  });

  it('turns unknown errors into a 500 without leaking the message', () => {
    const problem = toProblemDetails(new Error('db password is hunter2'), '/x', 'r2');
    expect(problem).toEqual({
      type: 'about:blank',
      title: 'Internal Server Error',
      status: 500,
      code: 'internal_server_error',
      instance: '/x',
      requestId: 'r2',
    });
  });

  it('adds ProblemException extensions without letting them replace standard members', () => {
    const exception = new ProblemException(HttpStatus.SERVICE_UNAVAILABLE, {
      extensions: { checks: { postgres: 'down' }, status: 200, code: 'fake' },
    });
    expect(toProblemDetails(exception, '/health/ready', 'r3')).toEqual({
      type: 'about:blank',
      title: 'Service Unavailable',
      status: 503,
      code: 'service_unavailable',
      instance: '/health/ready',
      requestId: 'r3',
      checks: { postgres: 'down' },
    });
  });

  it('uses the code and detail a ProblemException gives', () => {
    const exception = new ProblemException(HttpStatus.CONFLICT, {
      code: 'out_of_stock',
      detail: 'Only 2 left',
    });
    expect(toProblemDetails(exception, '/x', undefined)).toMatchObject({
      status: 409,
      code: 'out_of_stock',
      detail: 'Only 2 left',
    });
  });

  it('treats plain errors that only claim a client status as server errors', () => {
    const error = Object.assign(new Error('internal'), { code: 'ECONNRESET', statusCode: 400 });
    const problem = toProblemDetails(error, '/x', 'r5');
    expect(problem.status).toBe(500);
    expect(problem.detail).toBeUndefined();
  });

  it('names the path only, never the query (#141)', () => {
    const problem = toProblemDetails(
      new NotFoundException(),
      '/admin/users?email=olena%40example.com&limit=20',
      'r6',
    );
    expect(problem.instance).toBe('/admin/users');
    expect(JSON.stringify(problem)).not.toContain('olena');
  });

  it('cuts the query from a framework message that repeats the URL (#141)', () => {
    const url = '/does-not-exist?email=olena%40example.com';
    const problem = toProblemDetails(new NotFoundException(`Cannot GET ${url}`), url, 'r7');
    expect(problem.detail).toBe('Cannot GET /does-not-exist');
  });
});

describe('defaultProblemCode', () => {
  it('turns the status phrase into snake_case', () => {
    expect(defaultProblemCode(422)).toBe('unprocessable_entity');
    expect(defaultProblemCode(418)).toBe('i_m_a_teapot');
    expect(defaultProblemCode(599)).toBe('error');
  });
});
