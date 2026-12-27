import { Test, TestingModule } from '@nestjs/testing';
import { ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { getQueueToken } from '@nestjs/bullmq';
import * as fs from 'node:fs';
import * as childProcess from 'node:child_process';
import { JobsService } from './jobs.service';
import { PrismaService } from '../prisma/prisma.service';

jest.mock('node:fs', () => ({
  ...jest.requireActual('node:fs'),
  existsSync: jest.fn(),
}));

jest.mock('node:child_process', () => ({
  execFile: jest.fn(),
  spawnSync: jest.fn(),
}));

describe('JobsService', () => {
  let service: JobsService;
  let mockQueue: any;
  let mockConfig: { get: jest.Mock };
  let mockPrisma: any;

  beforeEach(async () => {
    jest.clearAllMocks();

    mockQueue = {
      add: jest.fn().mockResolvedValue({ id: 'job-1' }),
      on: jest.fn(),
      getJob: jest.fn(),
      getRepeatableJobs: jest.fn().mockResolvedValue([]),
      removeRepeatableByKey: jest.fn(),
      getWaitingCount: jest.fn().mockResolvedValue(0),
      getActiveCount: jest.fn().mockResolvedValue(0),
      getCompletedCount: jest.fn().mockResolvedValue(10),
      getFailedCount: jest.fn().mockResolvedValue(2),
      getDelayedCount: jest.fn().mockResolvedValue(0),
    };

    mockConfig = { get: jest.fn().mockReturnValue(30) };

    mockPrisma = {
      provider: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      log: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        JobsService,
        { provide: getQueueToken('scrape-queue'), useValue: mockQueue },
        { provide: ConfigService, useValue: mockConfig },
        { provide: PrismaService, useValue: mockPrisma },
      ],
    }).compile();

    service = module.get<JobsService>(JobsService);
  });

  describe('enqueueScrapeJob', () => {
    it('should enqueue a scrape-all job when no providerId', async () => {
      const jobId = await service.enqueueScrapeJob();

      expect(jobId).toBe('job-1');
      expect(mockQueue.add).toHaveBeenCalledWith(
        'scrape-all',
        {},
        expect.any(Object),
      );
    });

    it('should enqueue a scrape-single job for specific provider', async () => {
      const jobId = await service.enqueueScrapeJob('prov-1');

      expect(jobId).toBe('job-1');
      expect(mockQueue.add).toHaveBeenCalledWith(
        'scrape-single',
        { providerId: 'prov-1' },
        expect.any(Object),
      );
    });
  });

  describe('enqueueTestJob', () => {
    it('should enqueue a test-provider job', async () => {
      const jobId = await service.enqueueTestJob('prov-1');

      expect(jobId).toBe('job-1');
      expect(mockQueue.add).toHaveBeenCalledWith(
        'test-provider',
        { providerId: 'prov-1' },
        expect.any(Object),
      );
    });
  });

  describe('getJobStatus', () => {
    it('should return status for an existing job', async () => {
      mockQueue.getJob.mockResolvedValue({
        data: { providerId: 'prov-1' },
        getState: jest.fn().mockResolvedValue('completed'),
        returnvalue: { coursesFound: 10 },
        failedReason: null,
        progress: 100,
      });

      const result = await service.getJobStatus('job-1');

      expect(result.status).toBe('completed');
      expect(result.jobId).toBe('job-1');
    });

    it('should return not_found for missing job', async () => {
      mockQueue.getJob.mockResolvedValue(null);

      const result = await service.getJobStatus('nonexistent');

      expect(result.status).toBe('not_found');
    });
  });

  describe('retryJob', () => {
    it('should retry a failed job', async () => {
      mockQueue.getJob.mockResolvedValue({
        getState: jest.fn().mockResolvedValue('failed'),
        retry: jest.fn(),
      });

      const result = await service.retryJob('job-1');

      expect(result.success).toBe(true);
    });

    it('should return failure for non-failed job', async () => {
      mockQueue.getJob.mockResolvedValue({
        getState: jest.fn().mockResolvedValue('completed'),
      });

      const result = await service.retryJob('job-1');

      expect(result.success).toBe(false);
      expect(result.message).toContain('completed');
    });

    it('should return failure for missing job', async () => {
      mockQueue.getJob.mockResolvedValue(null);

      const result = await service.retryJob('nonexistent');

      expect(result.success).toBe(false);
    });
  });

  describe('getQueueStats', () => {
    it('should return queue statistics', async () => {
      const result = await service.getQueueStats();

      expect(result).toEqual({
        waiting: 0,
        active: 0,
        completed: 10,
        failed: 2,
        delayed: 0,
      });
    });
  });

  describe('offline Redis honesty', () => {
    it('should throw when enqueueTestJob fails because Redis is offline', async () => {
      mockQueue.add.mockRejectedValue(new Error('Redis down'));

      await expect(service.enqueueTestJob('prov-1')).rejects.toThrow(
        /unavailable|offline/i,
      );
    });

    it('should return unavailable status instead of fake completed when getJobStatus throws', async () => {
      mockQueue.getJob.mockRejectedValue(new Error('Redis down'));

      const result = await service.getJobStatus('job-1');
      expect(result.status).toBe('unavailable');
      expect(result.progress).toBe(0);
    });

    it('should throw 503 when enqueueScrapeJob cannot reach Redis and local scraper script is missing', async () => {
      mockQueue.add.mockRejectedValue(new Error('Redis down'));
      (fs.existsSync as jest.Mock).mockReturnValue(false);

      await expect(service.enqueueScrapeJob('prov-1')).rejects.toThrow(
        ServiceUnavailableException,
      );
      expect(childProcess.execFile).not.toHaveBeenCalled();
    });

    it('should throw 503 when Redis is disabled and Python binary is unavailable', async () => {
      mockConfig.get.mockImplementation((key: string, fallback?: unknown) =>
        key === 'ENABLE_REDIS' ? 'false' : fallback,
      );
      (fs.existsSync as jest.Mock).mockReturnValue(true);
      (childProcess.spawnSync as jest.Mock).mockReturnValue({
        error: new Error('ENOENT'),
        status: null,
      });

      await expect(service.enqueueScrapeJob()).rejects.toThrow(
        ServiceUnavailableException,
      );
      expect(childProcess.execFile).not.toHaveBeenCalled();
    });

    it('should mark RUNNING provider and log rows as FAILED when local scraper subprocess fails', async () => {
      mockConfig.get.mockImplementation((key: string, fallback?: unknown) =>
        key === 'ENABLE_REDIS' ? 'false' : fallback,
      );
      (fs.existsSync as jest.Mock).mockReturnValue(true);
      (childProcess.spawnSync as jest.Mock).mockReturnValue({
        error: undefined,
        status: 0,
      });

      let capturedCallback:
        | ((err: Error | null, stdout: string, stderr: string) => void)
        | undefined;
      (childProcess.execFile as unknown as jest.Mock).mockImplementation(
        (_bin: string, _args: string[], _opts: unknown, cb: any) => {
          capturedCallback = cb;
        },
      );

      const jobId = await service.enqueueScrapeJob('prov-1');
      expect(jobId).toMatch(/^standalone-/);
      expect(capturedCallback).toBeDefined();

      capturedCallback!(new Error('Exited with code 1'), '', 'boom');
      await new Promise((resolve) => setImmediate(resolve));

      expect(mockPrisma.log.updateMany).toHaveBeenCalledWith({
        where: { jobId, status: 'RUNNING', providerId: 'prov-1' },
        data: expect.objectContaining({
          status: 'FAILED',
          message: expect.stringContaining('Exited with code 1'),
          finishedAt: expect.any(Date),
        }),
      });
      expect(childProcess.spawnSync).toHaveBeenCalledWith(
        'python3',
        ['-c', 'import bs4, requests, langdetect'],
        expect.objectContaining({ stdio: 'ignore', timeout: 5000 }),
      );
      expect(mockPrisma.provider.updateMany).toHaveBeenCalledWith({
        where: { id: 'prov-1', lastStatus: 'RUNNING' },
        data: { lastStatus: 'FAILED' },
      });
    });

    it('should require psycopg2 in the Python dependency check on PostgreSQL', async () => {
      const prevUrl = process.env.DATABASE_URL;
      process.env.DATABASE_URL = 'postgresql://user:pass@localhost:5432/app';
      mockConfig.get.mockImplementation((key: string, fallback?: unknown) =>
        key === 'ENABLE_REDIS' ? 'false' : fallback,
      );
      (fs.existsSync as jest.Mock).mockReturnValue(true);
      (childProcess.spawnSync as jest.Mock).mockReturnValue({
        error: undefined,
        status: 1,
      });

      try {
        await expect(service.enqueueScrapeJob()).rejects.toThrow(
          ServiceUnavailableException,
        );
        expect(childProcess.spawnSync).toHaveBeenCalledWith(
          'python3',
          ['-c', 'import bs4, requests, langdetect, psycopg2'],
          expect.objectContaining({ stdio: 'ignore', timeout: 5000 }),
        );
        expect(childProcess.execFile).not.toHaveBeenCalled();
      } finally {
        if (prevUrl === undefined) {
          delete process.env.DATABASE_URL;
        } else {
          process.env.DATABASE_URL = prevUrl;
        }
      }
    });

    it('should defer local subprocess launch when deferLocalStart is true until startLocalScrape is called', async () => {
      mockConfig.get.mockImplementation((key: string, fallback?: unknown) =>
        key === 'ENABLE_REDIS' ? 'false' : fallback,
      );
      (fs.existsSync as jest.Mock).mockReturnValue(true);
      (childProcess.spawnSync as jest.Mock).mockReturnValue({
        error: undefined,
        status: 0,
      });
      (childProcess.execFile as unknown as jest.Mock).mockImplementation(
        () => undefined,
      );

      const jobId = await service.enqueueScrapeJob(undefined, {
        deferLocalStart: true,
      });

      expect(jobId).toMatch(/^standalone-/);
      expect(childProcess.execFile).not.toHaveBeenCalled();

      service.startLocalScrape(undefined, jobId);
      expect(childProcess.execFile).toHaveBeenCalledTimes(1);
    });

    it('should throw 503 instead of returning a fake job id when local scraper is already running', async () => {
      mockConfig.get.mockImplementation((key: string, fallback?: unknown) =>
        key === 'ENABLE_REDIS' ? 'false' : fallback,
      );
      (fs.existsSync as jest.Mock).mockReturnValue(true);
      (childProcess.spawnSync as jest.Mock).mockReturnValue({
        error: undefined,
        status: 0,
      });
      (childProcess.execFile as unknown as jest.Mock).mockImplementation(
        () => undefined,
      );

      await service.enqueueScrapeJob();
      await expect(service.enqueueScrapeJob()).rejects.toThrow(
        ServiceUnavailableException,
      );
    });
  });

  describe('GitHub Actions workflow_dispatch fallback', () => {
    const originalFetch = global.fetch;

    afterEach(() => {
      global.fetch = originalFetch;
    });

    it('should dispatch scrape.yml via GitHub API when Redis is offline and dispatch env vars are set', async () => {
      mockQueue.add.mockRejectedValue(new Error('Redis down'));
      mockConfig.get.mockImplementation((key: string, fallback?: unknown) => {
        const values: Record<string, string> = {
          GITHUB_DISPATCH_TOKEN: 'ghp_test_token',
          GITHUB_REPO: 'Akai-Abd/udemy-course-finder',
          GITHUB_WORKFLOW_FILE: 'scrape.yml',
          GITHUB_WORKFLOW_REF: 'main',
        };
        return values[key] ?? fallback;
      });
      const fetchMock = jest.fn().mockResolvedValue({ ok: true, status: 204 });
      global.fetch = fetchMock;

      const jobId = await service.enqueueScrapeJob('prov-1', {
        deferLocalStart: true,
      });

      expect(jobId).toMatch(/^gh-dispatch-/);
      expect(fetchMock).toHaveBeenCalledWith(
        'https://api.github.com/repos/Akai-Abd/udemy-course-finder/actions/workflows/scrape.yml/dispatches',
        expect.objectContaining({
          method: 'POST',
          headers: expect.objectContaining({
            Authorization: 'Bearer ghp_test_token',
            Accept: 'application/vnd.github+json',
          }),
          body: JSON.stringify({ ref: 'main', inputs: { provider: 'prov-1' } }),
        }),
      );
      expect(childProcess.execFile).not.toHaveBeenCalled();
    });

    it('should omit inputs when dispatching scrape-all via GitHub API', async () => {
      mockConfig.get.mockImplementation((key: string, fallback?: unknown) => {
        const values: Record<string, string> = {
          ENABLE_REDIS: 'false',
          GITHUB_DISPATCH_TOKEN: 'ghp_test_token',
          GITHUB_REPO: 'Akai-Abd/udemy-course-finder',
        };
        return values[key] ?? fallback;
      });
      const fetchMock = jest.fn().mockResolvedValue({ ok: true, status: 204 });
      global.fetch = fetchMock;

      const jobId = await service.enqueueScrapeJob();

      expect(jobId).toMatch(/^gh-dispatch-/);
      expect(fetchMock).toHaveBeenCalledWith(
        'https://api.github.com/repos/Akai-Abd/udemy-course-finder/actions/workflows/scrape.yml/dispatches',
        expect.objectContaining({
          body: JSON.stringify({ ref: 'main' }),
        }),
      );
    });

    it('should throw 503 when GitHub API returns an error status', async () => {
      mockConfig.get.mockImplementation((key: string, fallback?: unknown) => {
        const values: Record<string, string> = {
          ENABLE_REDIS: 'false',
          GITHUB_DISPATCH_TOKEN: 'ghp_test_token',
          GITHUB_REPO: 'Akai-Abd/udemy-course-finder',
        };
        return values[key] ?? fallback;
      });
      global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 403 });

      await expect(service.enqueueScrapeJob()).rejects.toThrow(
        /GitHub Actions dispatch failed \(HTTP 403\)/,
      );
    });

    it('should throw 503 when GITHUB_DISPATCH_TOKEN is set without a valid GITHUB_REPO', async () => {
      mockConfig.get.mockImplementation((key: string, fallback?: unknown) => {
        const values: Record<string, string> = {
          ENABLE_REDIS: 'false',
          GITHUB_DISPATCH_TOKEN: 'ghp_test_token',
          GITHUB_REPO: 'invalid-repo-value',
        };
        return values[key] ?? fallback;
      });

      await expect(service.enqueueScrapeJob()).rejects.toThrow(
        ServiceUnavailableException,
      );
    });
  });
});
