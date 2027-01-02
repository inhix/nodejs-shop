import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { saveOpeningHours } from './opening-hours-actions';
import { openingHoursValues, parseDaysOff } from './opening-hours-state';

vi.mock('next/cache', () => ({ refresh: vi.fn() }));
vi.mock('next/headers', () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () => Promise.resolve({ get: () => undefined }),
}));

const day = { opens: '09:00', closes: '18:00' };
const HOURS = {
  week: { mon: day, tue: day, wed: day, thu: day, fri: day, sat: null, sun: null },
  daysOff: [
    { from: '2027-08-24', to: '2027-08-24' },
    { from: '2027-12-30', to: '2028-01-08' },
  ],
};

describe('days off', () => {
  it('are written the way they are typed', () => {
    const { daysOff } = openingHoursValues({ hours: HOURS, version: 2 });
    expect(daysOff).toBe('24.08.2027\n30.12.2027 – 08.01.2028');
    expect(parseDaysOff(daysOff)).toEqual(HOURS.daysOff);
  });

  it('take any dash, short dates and empty lines', () => {
    expect(parseDaysOff('\n 1.8.2027-14.8.2027 \n\n24.08.2027')).toEqual([
      { from: '2027-08-01', to: '2027-08-14' },
      { from: '2027-08-24', to: '2027-08-24' },
    ]);
  });
});

describe('saveOpeningHours (#820)', () => {
  beforeEach(() => {
    vi.stubEnv('API_URL', 'http://api.test');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  function formOf(changes: Record<string, string> = {}): FormData {
    const form = new FormData();
    const fields: Record<string, string> = { version: '2', daysOff: '24.08.2027' };
    for (const name of ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']) {
      if (name !== 'sat' && name !== 'sun') fields[`${name}Open`] = 'on';
      fields[`${name}Opens`] = '09:00';
      fields[`${name}Closes`] = '18:00';
    }
    for (const [name, value] of Object.entries({ ...fields, ...changes })) form.set(name, value);
    return form;
  }

  it('sends the open days, and nothing for a closed one', async () => {
    const sent: unknown[] = [];
    vi.stubGlobal('fetch', async (request: Request) => {
      sent.push(await request.json());
      return Response.json({ hours: HOURS, version: 3 });
    });
    expect(await saveOpeningHours({}, formOf())).toEqual({ saved: true });
    expect(sent).toEqual([
      { version: 2, hours: { week: HOURS.week, daysOff: HOURS.daysOff.slice(0, 1) } },
    ]);
  });

  it('marks the wrong fields and keeps what was typed', async () => {
    vi.stubGlobal('fetch', () => Promise.reject(new Error('Nothing may be sent')));
    const state = await saveOpeningHours(
      {},
      formOf({ monCloses: '08:00', friOpens: '', daysOff: '31.02.2027' }),
    );
    expect(state.errors).toEqual(['mon', 'fri', 'daysOff']);
    expect(state.typed?.week.mon).toEqual({ open: true, opens: '09:00', closes: '08:00' });
    expect(state.typed?.daysOff).toBe('31.02.2027');
  });
});
