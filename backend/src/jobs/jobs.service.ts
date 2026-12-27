import {
  Injectable,
  Logger,
  OnModuleInit,
  OnModuleDestroy,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { ConfigService } from '@nestjs/config';

import { execFile, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import * as path from 'node:path';
import * as fs from 'node:fs';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class JobsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(JobsService.name);
  private isScraperRunning = false;
  private standaloneInterval: NodeJS.Timeout | null = null;

  constructor(
    @InjectQueue('scrape-queue') private readonly scrapeQueue: Queue,
    private readonly configService: ConfigService,
    private readonly prisma: PrismaService,
  ) {
    this.scrapeQueue?.on?.('error', () => {
      // Silent error handler to catch BullMQ queue error events when Redis is offline
    });
  }

  private resolveScraperPath(): string | null {
    return (
      [
        path.resolve(process.cwd(), '../scraper/run_all.py'),
        path.resolve(process.cwd(), 'scraper/run_all.py'),
        path.resolve(__dirname, '../../../../scraper/run_all.py'),
        path.resolve(__dirname, '../../../scraper/run_all.py'),
      ].find((p) => fs.existsSync(p)) ?? null
    );
  }

  private isSqlite(): boolean {
    const envDbUrl = process.env.DATABASE_URL;
    return (
      !envDbUrl || envDbUrl.startsWith('file:') || envDbUrl.endsWith('.db')
    );
  }

  private isPythonAvailable(pythonBin: string): boolean {
    const checkImports = this.isSqlite()
      ? 'import bs4, requests, langdetect'
      : 'import bs4, requests, langdetect, psycopg2';
    const result = spawnSync(pythonBin, ['-c', checkImports], {
      stdio: 'ignore',
      timeout: 5000,
    });
    return !result.error && result.status === 0;
  }

  private async markStandaloneScrapeFailed(
    providerId: string | undefined,
    jobId: string,
    reason: string,
  ): Promise<void> {
    const message = `Local scraper failed: ${reason}`.slice(0, 500);
    try {
      await Promise.all([
        this.prisma.log.updateMany({
          where: {
            jobId,
            status: 'RUNNING',
            ...(providerId ? { providerId } : {}),
          },
          data: {
            status: 'FAILED',
            message,
            finishedAt: new Date(),
          },
        }),
        this.prisma.provider.updateMany({
          where: {
            lastStatus: 'RUNNING',
            ...(providerId ? { id: providerId } : { isEnabled: true }),
          },
          data: { lastStatus: 'FAILED' },
        }),
      ]);
    } catch (dbError) {
      this.logger.error(
        `Failed to update RUNNING status after scraper failure: ${dbError}`,
      );
    }
  }

  public triggerPythonScraper(providerId?: string, jobId?: string): boolean {
    if (this.isScraperRunning) {
      this.logger.warn('Python Scraper is already running; skipping duplicate trigger.');
      return false;
    }

    const scraperPath = this.resolveScraperPath();
    if (!scraperPath) {
      this.logger.error('Python Scraper script (scraper/run_all.py) not found.');
      return false;
    }

    const pythonBin = process.env.SCRAPER_PYTHON_BIN || 'python3';
    if (!this.isPythonAvailable(pythonBin)) {
      this.logger.error(`Python binary '${pythonBin}' is not available.`);
      return false;
    }

    const dbPath =
      [
        path.resolve(process.cwd(), 'dev.db'),
        path.resolve(process.cwd(), 'backend/dev.db'),
        path.resolve(__dirname, '../../../dev.db'),
        path.resolve(__dirname, '../../dev.db'),
      ].find((p) => fs.existsSync(p)) || path.resolve(process.cwd(), 'dev.db');

    const envDbUrl = process.env.DATABASE_URL;
    const isSqlite = this.isSqlite();
    const dbTarget = isSqlite ? dbPath : envDbUrl;

    const args = providerId
      ? [scraperPath, '--provider', providerId]
      : [scraperPath];

    this.isScraperRunning = true;
    this.logger.log(`🐍 Triggering Python Scraper: ${pythonBin} ${args.join(' ')}`);

    execFile(
      pythonBin,
      args,
      {
        env: { ...process.env, DATABASE_URL: dbTarget },
        timeout: 10 * 60 * 1000,
        maxBuffer: 5 * 1024 * 1024,
      },
      (error, stdout, stderr) => {
        this.isScraperRunning = false;
        if (error) {
          this.logger.error(`Python Scraper execution error: ${error.message}`);
          if (stderr) {
            this.logger.error(`Scraper stderr:\n${stderr.slice(-500)}`);
          }
          if (jobId) {
            void this.markStandaloneScrapeFailed(
              providerId,
              jobId,
              error.message,
            );
          }
          return;
        }
        this.logger.log(`✅ Python Scraper execution completed cleanly.`);
        if (stdout) {
          this.logger.log(`Scraper log summary:\n${stdout.slice(-300)}`);
        }
      },
    );
    return true;
  }

  onModuleInit() {
    const intervalMinutes = this.configService.get<number>(
      'SCRAPE_INTERVAL_MINUTES',
      30,
    );
    const intervalMs = intervalMinutes * 60 * 1000;
    const isRedisDisabled =
      this.configService.get<string>('ENABLE_REDIS') === 'false';

    if (isRedisDisabled) {
      this.logger.log(
        `⏰ Standalone mode: Scheduled live Python scraper every ${intervalMinutes} minutes`,
      );
      this.standaloneInterval = setInterval(() => {
        this.triggerPythonScraper();
      }, intervalMs);
      this.standaloneInterval.unref();
      return;
    }

    // In Redis mode, the Python scraper owns scheduled scrape-all and
    // validate-active-courses jobs because JobConsumer only polls the
    // BullMQ `wait` list (not BullMQ's `delayed` repeatable sorted set).
    this.logger.log(
      '⏰ Redis mode: Scheduled jobs are managed by the Python scraper worker',
    );
  }

  onModuleDestroy() {
    if (this.standaloneInterval) {
      clearInterval(this.standaloneInterval);
      this.standaloneInterval = null;
    }
  }

  private assertLocalScraperReady(reason: string): void {
    if (this.isScraperRunning) {
      throw new ServiceUnavailableException(
        'A local scraper run is already in progress. Please wait for it to finish.',
      );
    }

    const scraperPath = this.resolveScraperPath();
    const pythonBin = process.env.SCRAPER_PYTHON_BIN || 'python3';
    if (!scraperPath || !this.isPythonAvailable(pythonBin)) {
      throw new ServiceUnavailableException(
        `Scrape job cannot start: ${reason} and the local Python scraper (or its dependencies) is unavailable on this server.`,
      );
    }
  }

  private getOptionalStringConfig(key: string): string {
    const value = this.configService.get<unknown>(key);
    return typeof value === 'string' ? value.trim() : '';
  }

  private getGitHubDispatchConfig(): {
    token: string;
    repo: string;
    workflowFile: string;
    ref: string;
  } | null {
    const token = this.getOptionalStringConfig('GITHUB_DISPATCH_TOKEN');
    const repo = this.getOptionalStringConfig('GITHUB_REPO');

    if (!token && !repo) {
      return null;
    }
    if (!token) {
      throw new ServiceUnavailableException(
        'GitHub Actions dispatch is misconfigured: GITHUB_DISPATCH_TOKEN is missing.',
      );
    }
    if (!repo || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
      throw new ServiceUnavailableException(
        'GitHub Actions dispatch is misconfigured: GITHUB_REPO must be formatted as owner/repo.',
      );
    }

    const workflowFile =
      this.getOptionalStringConfig('GITHUB_WORKFLOW_FILE') || 'scrape.yml';
    if (!/^[A-Za-z0-9_.-]+\.ya?ml$/.test(workflowFile)) {
      throw new ServiceUnavailableException(
        'GitHub Actions dispatch is misconfigured: GITHUB_WORKFLOW_FILE must be a valid workflow filename.',
      );
    }

    const ref = this.getOptionalStringConfig('GITHUB_WORKFLOW_REF') || 'main';
    if (!ref || /[\r\n]/.test(ref)) {
      throw new ServiceUnavailableException(
        'GitHub Actions dispatch is misconfigured: GITHUB_WORKFLOW_REF is invalid.',
      );
    }

    return { token, repo, workflowFile, ref };
  }

  private async dispatchGitHubWorkflow(
    providerId?: string,
  ): Promise<string> {
    const config = this.getGitHubDispatchConfig();
    if (!config) {
      throw new ServiceUnavailableException(
        'GitHub Actions dispatch is not configured.',
      );
    }

    const url = `https://api.github.com/repos/${config.repo}/actions/workflows/${config.workflowFile}/dispatches`;
    const body = providerId
      ? { ref: config.ref, inputs: { provider: providerId } }
      : { ref: config.ref };

    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${config.token}`,
          'X-GitHub-Api-Version': '2022-11-28',
          'Content-Type': 'application/json',
          'User-Agent': 'udemy-course-finder-backend',
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
      });
    } catch (error) {
      this.logger.error(
        `GitHub Actions dispatch request failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      throw new ServiceUnavailableException(
        'GitHub Actions scrape dispatch failed due to a network error or timeout.',
      );
    }

    if (!response.ok) {
      this.logger.error(
        `GitHub Actions dispatch failed with HTTP ${response.status} for ${config.repo}/${config.workflowFile}`,
      );
      throw new ServiceUnavailableException(
        `GitHub Actions dispatch failed (HTTP ${response.status}).`,
      );
    }

    const jobId = `gh-dispatch-${randomUUID()}`;
    this.logger.log(
      `🚀 Dispatched GitHub Actions workflow ${config.workflowFile} (${config.ref}) job ${jobId}${providerId ? ` for provider ${providerId}` : ' (all providers)'}`,
    );
    return jobId;
  }

  private async enqueueWithoutRedis(
    providerId: string | undefined,
    reason: string,
    deferLocalStart = false,
  ): Promise<string> {
    if (this.getGitHubDispatchConfig()) {
      return this.dispatchGitHubWorkflow(providerId);
    }
    return this.enqueueStandaloneScrape(providerId, reason, deferLocalStart);
  }

  private enqueueStandaloneScrape(
    providerId: string | undefined,
    reason: string,
    deferLocalStart = false,
  ): string {
    this.assertLocalScraperReady(reason);
    const jobId = `standalone-${randomUUID()}`;
    if (!deferLocalStart) {
      this.startLocalScrape(providerId, jobId);
    }
    return jobId;
  }

  public startLocalScrape(providerId: string | undefined, jobId: string): void {
    const started = this.triggerPythonScraper(providerId, jobId);
    if (!started) {
      void this.markStandaloneScrapeFailed(
        providerId,
        jobId,
        'Local Python scraper could not be started',
      );
    }
  }

  /**
   * Enqueue a scrape job for one or all providers.
   */
  async enqueueScrapeJob(
    providerId?: string,
    options?: { deferLocalStart?: boolean },
  ): Promise<string> {
    const jobName = providerId ? 'scrape-single' : 'scrape-all';
    const data = providerId ? { providerId } : {};
    const isRedisDisabled =
      this.configService.get<string>('ENABLE_REDIS') === 'false';

    if (isRedisDisabled) {
      return this.enqueueWithoutRedis(
        providerId,
        'Redis is disabled',
        options?.deferLocalStart,
      );
    }

    try {
      const job = await this.scrapeQueue.add(jobName, data, {
        removeOnComplete: { count: 50 },
        removeOnFail: { count: 100 },
        attempts: 1,
      });

      this.logger.log(
        `📤 Enqueued ${jobName} job ${job.id} ${providerId ? `for provider ${providerId}` : '(all providers)'}`,
      );

      return (job.id as string) ?? 'local-job-id';
    } catch (error) {
      this.logger.warn(`Failed to enqueue job (Redis offline): ${error}`);
      return this.enqueueWithoutRedis(
        providerId,
        'Redis is offline',
        options?.deferLocalStart,
      );
    }
  }

  /**
   * Enqueue a provider connectivity test job.
   */
  async enqueueTestJob(providerId: string): Promise<string> {
    if (this.configService.get<string>('ENABLE_REDIS') === 'false') {
      throw new ServiceUnavailableException(
        'Provider connectivity test queue is unavailable because Redis is disabled.',
      );
    }

    try {
      const job = await this.scrapeQueue.add(
        'test-provider',
        { providerId },
        {
          removeOnComplete: { count: 20 },
          removeOnFail: { count: 20 },
          attempts: 1,
        },
      );

      this.logger.log(
        `🧪 Enqueued test job ${job.id} for provider ${providerId}`,
      );
      return (job.id as string) ?? 'local-test-id';
    } catch (error) {
      this.logger.warn(`Failed to enqueue test job (Redis offline): ${error}`);
      throw new ServiceUnavailableException(
        'Provider connectivity test queue is unavailable because Redis is offline.',
      );
    }
  }

  /**
   * Get the status of a job by its ID.
   */
  async getJobStatus(jobId: string): Promise<{
    jobId: string;
    status: string;
    data: Record<string, unknown>;
    result: Record<string, unknown> | null;
    failedReason: string | null;
    progress: number;
  }> {
    try {
      const job = await this.scrapeQueue.getJob(jobId);

      if (!job) {
        return {
          jobId,
          status: 'not_found',
          data: {},
          result: null,
          failedReason: null,
          progress: 0,
        };
      }

      const state = await job.getState();
      return {
        jobId,
        status: state,
        data: job.data as Record<string, unknown>,
        result: (job.returnvalue as Record<string, unknown>) || null,
        failedReason: job.failedReason || null,
        progress: (job.progress as number) || 0,
      };
    } catch {
      return {
        jobId,
        status: 'unavailable',
        data: {},
        result: null,
        failedReason: 'Job queue is unavailable',
        progress: 0,
      };
    }
  }

  /**
   * Retry a failed job.
   */
  async retryJob(
    jobId: string,
  ): Promise<{ success: boolean; message: string }> {
    try {
      const job = await this.scrapeQueue.getJob(jobId);

      if (!job) {
        return { success: false, message: `Job ${jobId} not found` };
      }

      const state = await job.getState();
      if (state !== 'failed') {
        return {
          success: false,
          message: `Job ${jobId} is in state '${state}', can only retry failed jobs`,
        };
      }

      await job.retry();
      this.logger.log(`🔄 Retried job ${jobId}`);
      return { success: true, message: `Job ${jobId} retried` };
    } catch (error) {
      return { success: false, message: `Queue offline: ${error}` };
    }
  }

  /**
   * Get queue statistics.
   */
  async getQueueStats(): Promise<{
    waiting: number;
    active: number;
    completed: number;
    failed: number;
    delayed: number;
  }> {
    try {
      const [waiting, active, completed, failed, delayed] = await Promise.all([
        this.scrapeQueue.getWaitingCount(),
        this.scrapeQueue.getActiveCount(),
        this.scrapeQueue.getCompletedCount(),
        this.scrapeQueue.getFailedCount(),
        this.scrapeQueue.getDelayedCount(),
      ]);

      return { waiting, active, completed, failed, delayed };
    } catch {
      return { waiting: 0, active: 0, completed: 0, failed: 0, delayed: 0 };
    }
  }
}
