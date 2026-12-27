import {
  Controller,
  Get,
  Patch,
  Post,
  Param,
  Body,
  Query,
  ForbiddenException,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiBearerAuth,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { ProvidersService } from './providers.service';
import { UpdateProviderDto, TriggerScrapeDto } from './dto';
import { CurrentUser } from '../common/decorators';

@ApiTags('Providers')
@ApiBearerAuth()
@Controller('providers')
export class ProvidersController {
  constructor(private readonly providersService: ProvidersService) {}

  private assertAdmin(role: string): void {
    if (role !== 'ADMIN') {
      throw new ForbiddenException('Admin access required');
    }
  }

  @Get()
  @ApiOperation({ summary: 'List all scraper sources with status' })
  @ApiResponse({ status: 200, description: 'List of providers' })
  async findAll() {
    return this.providersService.findAll();
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Update provider (enable/disable, timeout)' })
  @ApiResponse({ status: 200, description: 'Updated provider' })
  async update(
    @CurrentUser('role') role: string,
    @Param('id') id: string,
    @Body() dto: UpdateProviderDto,
  ) {
    this.assertAdmin(role);
    return this.providersService.update(id, dto);
  }

  @Post('scrape')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @ApiOperation({ summary: 'Trigger a manual scrape' })
  @ApiResponse({ status: 200, description: 'Scrape job enqueued' })
  @ApiResponse({ status: 429, description: 'Too many scrape requests' })
  async triggerScrape(
    @CurrentUser('role') role: string,
    @Body() dto: TriggerScrapeDto,
  ) {
    this.assertAdmin(role);
    return this.providersService.triggerScrape(dto.providerId);
  }

  @Post(':id/test')
  @ApiOperation({ summary: 'Test provider connectivity' })
  @ApiResponse({ status: 200, description: 'Test result' })
  async test(@CurrentUser('role') role: string, @Param('id') id: string) {
    this.assertAdmin(role);
    return this.providersService.testProvider(id);
  }

  @Post(':id/retry')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @ApiOperation({ summary: 'Retry failed scrape job' })
  @ApiResponse({ status: 200, description: 'Retry enqueued' })
  @ApiResponse({ status: 429, description: 'Too many retry requests' })
  async retry(@CurrentUser('role') role: string, @Param('id') id: string) {
    this.assertAdmin(role);
    return this.providersService.retryProvider(id);
  }

  @Get(':id/logs')
  @ApiOperation({ summary: 'Get provider run logs' })
  @ApiResponse({ status: 200, description: 'Paginated logs' })
  async getLogs(
    @Param('id') id: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    const parsedPage = Number.parseInt(page ?? '1', 10);
    const parsedLimit = Number.parseInt(limit ?? '20', 10);
    const safePage = Number.isFinite(parsedPage) && parsedPage > 0 ? parsedPage : 1;
    const safeLimit =
      Number.isFinite(parsedLimit) && parsedLimit > 0
        ? Math.min(parsedLimit, 100)
        : 20;
    return this.providersService.getLogs(id, safePage, safeLimit);
  }

  @Get(':id/stats')
  @ApiOperation({ summary: 'Get provider aggregate stats' })
  @ApiResponse({ status: 200, description: 'Provider statistics' })
  async getStats(@Param('id') id: string) {
    return this.providersService.getStats(id);
  }
}
