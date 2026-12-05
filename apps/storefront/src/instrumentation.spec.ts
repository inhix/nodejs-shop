import { afterEach, describe, expect, it, vi } from 'vitest';

import { register } from './instrumentation';

// Next calls register() once when the server starts; it is what refuses to boot on bad config.
// Removing the call went unnoticed while only validateConfigOrExit() was tested (#120).
describe('register', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('stops the Node server when API_URL is missing', async () => {
    vi.stubEnv('NEXT_RUNTIME', 'nodejs');
    vi.stubEnv('API_URL', undefined);
    // A real exit never returns; the mock throws so execution stops at the same point.
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('process.exit');
    });
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);

    await expect(register()).rejects.toThrow('process.exit');
    expect(exit).toHaveBeenCalledWith(1);
  });

  it('does nothing in the edge runtime, which cannot read the Node config', async () => {
    vi.stubEnv('NEXT_RUNTIME', 'edge');
    vi.stubEnv('API_URL', undefined);
    const exit = vi.spyOn(process, 'exit');

    await register();
    expect(exit).not.toHaveBeenCalled();
  });
});
