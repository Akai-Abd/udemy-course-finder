import { Injectable, NotFoundException, Logger } from '@nestjs/common';
import { Provider } from '@prisma/client';
import { ProvidersRepository } from './providers.repository';
import { UpdateProviderDto } from './dto';
import { JobsService } from '../jobs/jobs.service';

@Injectable()
export class ProvidersService {
  private readonly logger = new Logger(ProvidersService.name);

  constructor(
    private readonly providersRepository: ProvidersRepository,
    private readonly jobsService: JobsService,
  ) {}

  async findAll(): Promise<Provider[]> {
    return this.providersRepository.findAll();
  }

  async findById(id: string): Promise<Provider> {
    const provider = await this.providersRepository.findById(id);
    if (!provider) {
      throw new NotFoundException(`Provider with id ${id} not found`);
    }
    return provider;
  }

  async update(id: string, dto: UpdateProviderDto): Promise<Provider> {
    await this.findById(id); // throws if not found
    this.logger.log(`Updating provider ${id}: ${JSON.stringify(dto)}`);
    return this.providersRepository.update(id, dto);
  }

  async getLogs(providerId: string, page = 1, limit = 20) {
    await this.findById(providerId);
    return this.providersRepository.findLogs(providerId, page, limit);
  }

  async getStats(providerId: string) {
    await this.findById(providerId);
    return this.providersRepository.getStats(providerId);
  }

  async triggerScrape(
    providerId?: string,
  ): Promise<{ message: string; jobId: string }> {
    const provider = providerId ? await this.findById(providerId) : null;
    const jobId = await this.jobsService.enqueueScrapeJob(providerId, {
      deferLocalStart: true,
    });
    const isGitHubDispatch = jobId.startsWith('gh-dispatch-');
    const now = new Date();

    if (providerId && provider) {
      await Promise.all([
        this.providersRepository.update(providerId, {
          lastStatus: 'RUNNING',
          lastRunAt: now,
        }),
        this.providersRepository.createLog({
          provider: { connect: { id: providerId } },
          jobId,
          status: 'RUNNING',
          message: isGitHubDispatch
            ? `Dispatched ${provider.name} scrape to GitHub Actions...`
            : `Scraping ${provider.name} in background...`,
          coursesFound: 0,
          coursesAccepted: 0,
          coursesRejected: 0,
          startedAt: now,
        }),
      ]);
    } else {
      const allProviders = await this.findAll();
      const enabledProviders = allProviders.filter((p) => p.isEnabled);
      await Promise.all(
        enabledProviders.flatMap((p) => [
          this.providersRepository.update(p.id, {
            lastStatus: 'RUNNING',
            lastRunAt: now,
          }),
          this.providersRepository.createLog({
            provider: { connect: { id: p.id } },
            jobId,
            status: 'RUNNING',
            message: isGitHubDispatch
              ? `Dispatched ${p.name} scrape to GitHub Actions...`
              : `Scrape enqueued for ${p.name}...`,
            coursesFound: 0,
            coursesAccepted: 0,
            coursesRejected: 0,
            startedAt: now,
          }),
        ]),
      );
    }

    if (jobId.startsWith('standalone-')) {
      this.jobsService.startLocalScrape(providerId, jobId);
    }

    const target = providerId ? `provider ${providerId}` : 'all providers';
    this.logger.log(`Scrape triggered for ${target}, job: ${jobId}`);

    return {
      message: isGitHubDispatch
        ? `Scrape job dispatched to GitHub Actions for ${target}`
        : `Scrape job enqueued for ${target}`,
      jobId,
    };
  }

  async testProvider(
    providerId: string,
  ): Promise<{ message: string; jobId: string }> {
    const provider = await this.findById(providerId);
    const jobId = await this.jobsService.enqueueTestJob(providerId);
    const now = new Date();

    await this.providersRepository.update(providerId, {
      lastStatus: 'RUNNING',
      lastRunAt: now,
    });

    await this.providersRepository.createLog({
      provider: { connect: { id: providerId } },
      jobId,
      status: 'RUNNING',
      message: `Testing ${provider.name} endpoint connectivity...`,
      coursesFound: 0,
      coursesAccepted: 0,
      coursesRejected: 0,
      startedAt: now,
    });

    this.logger.log(`Test enqueued for provider ${providerId}, job: ${jobId}`);

    return {
      message: `Test job enqueued for provider ${providerId}`,
      jobId,
    };
  }

  async retryProvider(
    providerId: string,
  ): Promise<{ message: string; jobId: string }> {
    const provider = await this.findById(providerId);
    const jobId = await this.jobsService.enqueueScrapeJob(providerId, {
      deferLocalStart: true,
    });
    const isGitHubDispatch = jobId.startsWith('gh-dispatch-');
    const now = new Date();

    await Promise.all([
      this.providersRepository.update(providerId, {
        lastStatus: 'RUNNING',
        lastRunAt: now,
      }),
      this.providersRepository.createLog({
        provider: { connect: { id: providerId } },
        jobId,
        status: 'RUNNING',
        message: isGitHubDispatch
          ? `Dispatched retry for ${provider.name} to GitHub Actions...`
          : `Retrying scrape for ${provider.name}...`,
        coursesFound: 0,
        coursesAccepted: 0,
        coursesRejected: 0,
        startedAt: now,
      }),
    ]);

    if (jobId.startsWith('standalone-')) {
      this.jobsService.startLocalScrape(providerId, jobId);
    }

    return {
      message: isGitHubDispatch
        ? `Retry dispatched to GitHub Actions for ${provider.name}`
        : `Retry initiated for ${provider.name}`,
      jobId,
    };
  }
}
