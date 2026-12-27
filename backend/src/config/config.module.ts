import { Module } from '@nestjs/common';
import { ConfigModule as NestConfigModule } from '@nestjs/config';

export function validateEnv(
  config: Record<string, unknown>,
): Record<string, unknown> {
  const errors: string[] = [];
  const nodeEnv = String(config.NODE_ENV ?? 'development');

  if (nodeEnv === 'production') {
    for (const key of ['DATABASE_URL', 'JWT_SECRET', 'JWT_REFRESH_SECRET']) {
      const value = config[key];
      if (typeof value !== 'string' || value.trim().length === 0) {
        errors.push(`${key} is required in production`);
      }
    }
  }

  if (config.BACKEND_PORT !== undefined && config.BACKEND_PORT !== '') {
    const port = Number(config.BACKEND_PORT);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      errors.push('BACKEND_PORT must be an integer between 1 and 65535');
    }
  }

  if (
    config.SCRAPE_INTERVAL_MINUTES !== undefined &&
    config.SCRAPE_INTERVAL_MINUTES !== ''
  ) {
    const interval = Number(config.SCRAPE_INTERVAL_MINUTES);
    if (!Number.isInteger(interval) || interval < 1) {
      errors.push('SCRAPE_INTERVAL_MINUTES must be an integer >= 1');
    }
  }

  if (errors.length > 0) {
    throw new Error(`Environment validation failed:\n- ${errors.join('\n- ')}`);
  }

  return config;
}

@Module({
  imports: [
    NestConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['.env'],
      validate: validateEnv,
    }),
  ],
})
export class ConfigModule {}
