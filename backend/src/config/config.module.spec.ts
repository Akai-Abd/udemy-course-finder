import { validateEnv } from './config.module';

describe('validateEnv', () => {
  it('should accept valid development config without secrets', () => {
    expect(validateEnv({ NODE_ENV: 'development', BACKEND_PORT: '4000' })).toEqual(
      { NODE_ENV: 'development', BACKEND_PORT: '4000' },
    );
  });

  it('should reject missing required secrets in production', () => {
    expect(() => validateEnv({ NODE_ENV: 'production' })).toThrow(
      /DATABASE_URL is required in production/,
    );
  });

  it('should reject invalid BACKEND_PORT or SCRAPE_INTERVAL_MINUTES', () => {
    expect(() => validateEnv({ BACKEND_PORT: '99999' })).toThrow(/BACKEND_PORT/);
    expect(() => validateEnv({ SCRAPE_INTERVAL_MINUTES: '0' })).toThrow(
      /SCRAPE_INTERVAL_MINUTES/,
    );
  });
});
