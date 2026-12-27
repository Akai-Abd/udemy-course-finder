import { EmbeddingsService } from './embeddings.service';

describe('EmbeddingsService', () => {
  const origDbUrl = process.env.DATABASE_URL;
  const origFlag = process.env.ENABLE_SEMANTIC_SEARCH;

  afterEach(() => {
    if (origDbUrl === undefined) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = origDbUrl;
    }
    if (origFlag === undefined) {
      delete process.env.ENABLE_SEMANTIC_SEARCH;
    } else {
      process.env.ENABLE_SEMANTIC_SEARCH = origFlag;
    }
  });

  it('should report disabled in SQLite mode by default', () => {
    process.env.DATABASE_URL = 'file:./dev.db';
    delete process.env.ENABLE_SEMANTIC_SEARCH;

    const service = new EmbeddingsService();
    expect(service.isEnabled()).toBe(false);
  });

  it('should report disabled when ENABLE_SEMANTIC_SEARCH is false', () => {
    process.env.DATABASE_URL = 'postgresql://user:pass@localhost:5432/app';
    process.env.ENABLE_SEMANTIC_SEARCH = 'false';

    const service = new EmbeddingsService();
    expect(service.isEnabled()).toBe(false);
  });

  it('should report enabled on PostgreSQL when not explicitly disabled', () => {
    process.env.DATABASE_URL = 'postgresql://user:pass@localhost:5432/app';
    delete process.env.ENABLE_SEMANTIC_SEARCH;

    const service = new EmbeddingsService();
    expect(service.isEnabled()).toBe(true);
  });

  it('should not eagerly initialize model during onModuleInit', async () => {
    process.env.DATABASE_URL = 'postgresql://user:pass@localhost:5432/app';
    delete process.env.ENABLE_SEMANTIC_SEARCH;

    const service = new EmbeddingsService();
    await service.onModuleInit();

    expect((service as any).extractor).toBeUndefined();
  });

  it('should reject generate() cleanly when disabled', async () => {
    process.env.DATABASE_URL = 'file:./dev.db';
    delete process.env.ENABLE_SEMANTIC_SEARCH;

    const service = new EmbeddingsService();
    await expect(service.generate('python')).rejects.toThrow(/disabled/i);
  });
});
