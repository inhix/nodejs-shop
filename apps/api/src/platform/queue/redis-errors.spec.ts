import { describe, expect, it } from 'vitest';

import { isMissingScript, isRedisTrouble } from './redis-errors.js';

/** As node-redis reports a `MULTI` in which some commands failed. */
function multiError(...replies: unknown[]): Error {
  return Object.assign(new Error('2 commands failed, see .replies and .errorIndexes'), { replies });
}

describe('Redis errors (#565)', () => {
  // Texts as Redis 7.2 sends them.
  it.each([
    "OOM command not allowed when used memory > 'maxmemory'.",
    'LOADING Redis is loading the dataset in memory',
    "READONLY You can't write against a read only replica.",
    'NOSCRIPT No matching script. Please use EVAL.',
  ])('is trouble with Redis itself, alone or inside a MULTI: %s', (message) => {
    expect(isRedisTrouble(new Error(message))).toBe(true);
    expect(isRedisTrouble(multiError('1', new Error(message)))).toBe(true);
  });

  it.each([
    ['a command Redis did not understand', new Error('ERR value is not an integer')],
    ['BullMQ refusing a job', new Error('Custom Id cannot contain :')],
    ['a code in the middle of a text', new Error('Job data rejected: OOM')],
    ['a MULTI with other failures', multiError('1', new Error('ERR syntax error'))],
    ['something that is no error', 'OOM'],
  ])('is not: %s', (_name, error) => {
    expect(isRedisTrouble(error)).toBe(false);
  });

  it('knows a missing script from other trouble', () => {
    const missing = new Error('NOSCRIPT No matching script. Please use EVAL.');
    expect(isMissingScript(multiError(missing))).toBe(true);
    expect(isMissingScript(new Error('LOADING Redis is loading the dataset'))).toBe(false);
  });
});
