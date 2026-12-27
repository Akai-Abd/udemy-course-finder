import { Injectable, OnModuleInit, Logger } from '@nestjs/common';

@Injectable()
export class EmbeddingsService implements OnModuleInit {
  private readonly logger = new Logger(EmbeddingsService.name);
  private extractor: any;
  private initPromise: Promise<void> | null = null;

  isEnabled(): boolean {
    const flag = process.env.ENABLE_SEMANTIC_SEARCH?.toLowerCase();
    if (flag === 'false') {
      return false;
    }
    if (flag === 'true') {
      return true;
    }
    const dbUrl = process.env.DATABASE_URL || 'file:./dev.db';
    return !(dbUrl.startsWith('file:') || dbUrl.endsWith('.db'));
  }

  onModuleInit(): void {
    if (!this.isEnabled()) {
      this.logger.log(
        'Semantic embeddings disabled (SQLite mode or ENABLE_SEMANTIC_SEARCH=false). Skipping model load.',
      );
      return;
    }
    this.logger.log(
      'Semantic embeddings enabled (lazy-loading Xenova/all-MiniLM-L6-v2 on first use).',
    );
  }

  private async ensureInitialized(): Promise<void> {
    if (this.extractor) {
      return;
    }
    if (!this.initPromise) {
      this.initPromise = this.loadPipeline().finally(() => {
        this.initPromise = null;
      });
    }
    await this.initPromise;
  }

  private async loadPipeline(): Promise<void> {
    this.logger.log('Initializing local HuggingFace embedding pipeline...');
    try {
      const { pipeline } = await import('@huggingface/transformers');
      this.extractor = await pipeline(
        'feature-extraction',
        'Xenova/all-MiniLM-L6-v2',
      );
      this.logger.log('✅ Embedding pipeline initialized successfully');
    } catch (error: any) {
      this.logger.error(
        `❌ Failed to initialize embedding pipeline: ${error?.message || error}`,
        error?.stack,
      );
      throw new Error('Embedding pipeline could not be initialized.');
    }
  }

  async generate(text: string): Promise<number[]> {
    if (!this.isEnabled()) {
      throw new Error('Semantic embeddings are disabled in this environment.');
    }

    await this.ensureInitialized();

    const cleanText = text.replace(/\s+/g, ' ').trim();
    if (!cleanText) {
      return new Array(384).fill(0);
    }

    try {
      const output = await this.extractor(cleanText, {
        pooling: 'mean',
        normalize: true,
      });

      return Array.from(output.data as ArrayLike<number>);
    } catch (error) {
      this.logger.error(
        `Error generating embedding for text: "${text.substring(0, 50)}...":`,
        error,
      );
      throw error;
    }
  }
}
