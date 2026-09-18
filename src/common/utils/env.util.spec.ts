import { readEnv, readEnvBool, readEnvInt, readEnvList } from './env.util';

describe('environment readers', () => {
  const ORIGINAL = { ...process.env };

  afterEach(() => {
    process.env = { ...ORIGINAL };
  });

  it('treats a blank value as absent, so a half-filled .env cannot boot', () => {
    process.env.PROBE_VALUE = '';
    expect(readEnv('PROBE_VALUE')).toBeUndefined();

    process.env.PROBE_VALUE = '   ';
    expect(readEnv('PROBE_VALUE')).toBeUndefined();

    process.env.PROBE_VALUE = '  real  ';
    expect(readEnv('PROBE_VALUE')).toBe('real');
  });

  it('returns undefined for a variable that was never set', () => {
    delete process.env.PROBE_VALUE;
    expect(readEnv('PROBE_VALUE')).toBeUndefined();
  });

  it('falls back when an integer is missing or malformed', () => {
    delete process.env.PROBE_NUMBER;
    expect(readEnvInt('PROBE_NUMBER', 42)).toBe(42);

    process.env.PROBE_NUMBER = 'not-a-number';
    expect(readEnvInt('PROBE_NUMBER', 42)).toBe(42);

    process.env.PROBE_NUMBER = '7';
    expect(readEnvInt('PROBE_NUMBER', 42)).toBe(7);
  });

  it('reads a boolean flag strictly', () => {
    process.env.PROBE_FLAG = 'true';
    expect(readEnvBool('PROBE_FLAG', false)).toBe(true);

    process.env.PROBE_FLAG = 'TRUE';
    expect(readEnvBool('PROBE_FLAG', false)).toBe(true);

    // Anything other than "true" is false: a typo must not silently enable a
    // security-relevant setting such as `Secure` cookies.
    process.env.PROBE_FLAG = 'yes';
    expect(readEnvBool('PROBE_FLAG', true)).toBe(false);

    delete process.env.PROBE_FLAG;
    expect(readEnvBool('PROBE_FLAG', true)).toBe(true);
  });

  it('splits, trims and drops empty list entries', () => {
    process.env.PROBE_LIST = 'http://a.test, http://b.test ,,';
    expect(readEnvList('PROBE_LIST')).toEqual(['http://a.test', 'http://b.test']);

    delete process.env.PROBE_LIST;
    expect(readEnvList('PROBE_LIST')).toEqual([]);
  });
});
