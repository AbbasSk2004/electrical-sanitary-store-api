import { validateEnvironment } from './env.validation';

/**
 * Boot-time validation. The behaviour under test is deliberately harsh: a
 * misconfigured server must refuse to start rather than run with a default secret
 * or a wildcard origin.
 */
const VALID_ENVIRONMENT = {
  DATABASE_URL: 'mysql://root@127.0.0.1:3306/store_db',
  JWT_SECRET: 'a'.repeat(48),
  CORS_ORIGINS: 'http://localhost:3000',
  // ADMIN_USERNAME / ADMIN_PASSWORD are seed-only and deliberately not required
  // at runtime — the admin account lives in the database.
  NODE_ENV: 'development',
};

describe('validateEnvironment', () => {
  it('accepts a complete environment', () => {
    expect(() => validateEnvironment({ ...VALID_ENVIRONMENT })).not.toThrow();
  });

  it.each(['DATABASE_URL', 'JWT_SECRET', 'CORS_ORIGINS'])(
    'refuses to start without %s',
    (missing) => {
      const environment = { ...VALID_ENVIRONMENT } as Record<string, unknown>;
      delete environment[missing];

      expect(() => validateEnvironment(environment)).toThrow(/FATAL: invalid environment/);
      expect(() => validateEnvironment(environment)).toThrow(missing);
    },
  );

  it('treats a blank value as missing', () => {
    expect(() => validateEnvironment({ ...VALID_ENVIRONMENT, JWT_SECRET: '   ' })).toThrow(/FATAL/);
  });

  it('rejects a JWT secret that is too short to be meaningful', () => {
    expect(() => validateEnvironment({ ...VALID_ENVIRONMENT, JWT_SECRET: 'short' })).toThrow(
      /at least 32 characters/,
    );
  });

  it('rejects an obvious placeholder secret regardless of letter case', () => {
    for (const placeholder of [
      'PLACEHOLDER-PLACEHOLDER-PLACEHOLDER-12',
      'my-change-me-value-that-is-long-enough',
      'the-secret-for-this-shop-should-be-random',
    ]) {
      expect(() => validateEnvironment({ ...VALID_ENVIRONMENT, JWT_SECRET: placeholder })).toThrow(
        /placeholder/i,
      );
    }
  });

  it('accepts a genuinely random secret', () => {
    // The shape produced by crypto.randomBytes(48).toString('base64url').
    //
    // A *fixture* value, never a real one. Copying an actual deployment secret into a
    // test would put it in version control, which is precisely what the validator these
    // tests cover exists to prevent.
    expect(() =>
      validateEnvironment({
        ...VALID_ENVIRONMENT,
        JWT_SECRET: 'Zm9vYmFyLXRoaXMtaXMtYS10ZXN0LWZpeHR1cmUtbm90LWEtcmVhbC1rZXk',
      }),
    ).not.toThrow();
  });

  it('rejects a wildcard CORS origin, which cannot be combined with credentials', () => {
    expect(() => validateEnvironment({ ...VALID_ENVIRONMENT, CORS_ORIGINS: '*' })).toThrow(
      /must not contain "\*"/,
    );
  });

  it('rejects a CORS entry that is not a bare origin', () => {
    expect(() =>
      validateEnvironment({ ...VALID_ENVIRONMENT, CORS_ORIGINS: 'http://localhost:3000/admin' }),
    ).toThrow(/bare origin/);

    // A scheme-less value parses as a URL whose protocol is `localhost:`, so it is
    // rejected as "not a bare origin" — which is the accurate description.
    expect(() =>
      validateEnvironment({ ...VALID_ENVIRONMENT, CORS_ORIGINS: 'localhost:3000' }),
    ).toThrow(/bare origin/);
  });

  it('accepts several origins, and one with a trailing slash', () => {
    expect(() =>
      validateEnvironment({
        ...VALID_ENVIRONMENT,
        CORS_ORIGINS: 'https://shop.example.com, https://www.shop.example.com/',
      }),
    ).not.toThrow();
  });

  it('rejects an invalid port', () => {
    for (const port of ['0', '70000', 'abc']) {
      expect(() => validateEnvironment({ ...VALID_ENVIRONMENT, PORT: port })).toThrow(
        /PORT must be/,
      );
    }
  });

  it('rejects an invalid session lifetime', () => {
    expect(() => validateEnvironment({ ...VALID_ENVIRONMENT, JWT_EXPIRES_IN: 'forever' })).toThrow(
      /JWT_EXPIRES_IN is invalid/,
    );
  });

  it('rejects a partially configured object store instead of half-enabling uploads', () => {
    expect(() =>
      validateEnvironment({
        ...VALID_ENVIRONMENT,
        CLOUDINARY_CLOUD_NAME: 'demo',
        CLOUDINARY_API_KEY: '123',
      }),
    ).toThrow(/partially configured/);
  });

  it('accepts a fully configured object store', () => {
    expect(() =>
      validateEnvironment({
        ...VALID_ENVIRONMENT,
        CLOUDINARY_CLOUD_NAME: 'demo',
        CLOUDINARY_API_KEY: '123',
        CLOUDINARY_API_SECRET: 'shh',
      }),
    ).not.toThrow();
  });

  it('reports every problem at once, so a first run is not a guessing game', () => {
    let message = '';
    try {
      validateEnvironment({ NODE_ENV: 'development' });
    } catch (error) {
      message = (error as Error).message;
    }

    expect(message).toContain('DATABASE_URL');
    expect(message).toContain('JWT_SECRET');
    expect(message).toContain('CORS_ORIGINS');
  });

  it('removes blank values rather than storing the string "undefined"', () => {
    const result = validateEnvironment({ ...VALID_ENVIRONMENT, COOKIE_DOMAIN: '' });

    // Object.assign(process.env, { COOKIE_DOMAIN: undefined }) would store the
    // literal string "undefined" and quietly break cookie handling.
    expect('COOKIE_DOMAIN' in result).toBe(false);
    expect(result.DATABASE_URL).toBe(VALID_ENVIRONMENT.DATABASE_URL);
  });

  describe('production cookie safety', () => {
    const PRODUCTION = { ...VALID_ENVIRONMENT, NODE_ENV: 'production' };

    it('refuses to run in production with COOKIE_SECURE explicitly false', () => {
      expect(() => validateEnvironment({ ...PRODUCTION, COOKIE_SECURE: 'false' })).toThrow(
        /COOKIE_SECURE=false is not allowed in production/,
      );
    });

    it('accepts production with Secure left unset, derived from NODE_ENV', () => {
      expect(() => validateEnvironment({ ...PRODUCTION, COOKIE_SAME_SITE: 'none' })).not.toThrow();
    });

    it('allows an insecure cookie only outside production', () => {
      expect(() =>
        validateEnvironment({ ...VALID_ENVIRONMENT, COOKIE_SECURE: 'false' }),
      ).not.toThrow();
    });

    it('requires Secure when SameSite=None, at any environment', () => {
      expect(() =>
        validateEnvironment({
          ...VALID_ENVIRONMENT,
          COOKIE_SECURE: 'false',
          COOKIE_SAME_SITE: 'none',
        }),
      ).toThrow(/requires a Secure cookie/);
    });

    it('rejects a SameSite value the browser would not understand', () => {
      expect(() =>
        validateEnvironment({ ...VALID_ENVIRONMENT, COOKIE_SAME_SITE: 'never' }),
      ).toThrow(/COOKIE_SAME_SITE must be one of/);
    });

    it('rejects a COOKIE_SECURE value that is neither true nor false', () => {
      expect(() => validateEnvironment({ ...VALID_ENVIRONMENT, COOKIE_SECURE: 'yes' })).toThrow(
        /COOKIE_SECURE must be "true" or "false"/,
      );
    });
  });

  describe('connection pool sizing', () => {
    it('rejects a non-integer pool size', () => {
      expect(() =>
        validateEnvironment({ ...VALID_ENVIRONMENT, DATABASE_POOL_SIZE: 'many' }),
      ).toThrow(/DATABASE_POOL_SIZE must be a positive integer/);
    });

    it('rejects minimumIdle greater than the pool size', () => {
      expect(() =>
        validateEnvironment({
          ...VALID_ENVIRONMENT,
          DATABASE_POOL_SIZE: '2',
          DATABASE_POOL_MIN_IDLE: '5',
        }),
      ).toThrow(/DATABASE_POOL_MIN_IDLE cannot exceed/);
    });

    it('accepts a well-formed pool configuration', () => {
      expect(() =>
        validateEnvironment({
          ...VALID_ENVIRONMENT,
          DATABASE_POOL_SIZE: '5',
          DATABASE_POOL_MIN_IDLE: '1',
        }),
      ).not.toThrow();
    });
  });
});
