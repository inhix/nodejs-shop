import { BadRequestException, HttpStatus, NotFoundException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import {
  defaultProblemCode,
  ProblemException,
  toProblemDetails,
} from './problem-details.filter.js';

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
});

describe('defaultProblemCode', () => {
  it('turns the status phrase into snake_case', () => {
    expect(defaultProblemCode(422)).toBe('unprocessable_entity');
    expect(defaultProblemCode(418)).toBe('i_m_a_teapot');
    expect(defaultProblemCode(599)).toBe('error');
  });
});
