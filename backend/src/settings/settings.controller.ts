import {
  Controller,
  Get,
  Body,
  Patch,
  Param,
  ForbiddenException,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiBearerAuth,
} from '@nestjs/swagger';
import { SettingsService } from './settings.service';
import { CurrentUser } from '../common/decorators';

@ApiTags('Settings')
@ApiBearerAuth()
@Controller('settings')
export class SettingsController {
  constructor(private readonly settingsService: SettingsService) {}

  private assertAdmin(role: string): void {
    if (role !== 'ADMIN') {
      throw new ForbiddenException('Admin access required');
    }
  }

  @Get(':key')
  @ApiOperation({ summary: 'Get app setting value by key (Admin only)' })
  @ApiResponse({ status: 200, description: 'Setting value' })
  async getSetting(
    @CurrentUser('role') role: string,
    @Param('key') key: string,
  ) {
    this.assertAdmin(role);
    const value = await this.settingsService.getSetting(key);
    return { key, value };
  }

  @Patch(':key')
  @ApiOperation({ summary: 'Update app setting value by key (Admin only)' })
  @ApiResponse({ status: 200, description: 'Updated setting value' })
  async updateSetting(
    @CurrentUser('role') role: string,
    @Param('key') key: string,
    @Body('value') value: string,
  ) {
    this.assertAdmin(role);
    const updatedValue = await this.settingsService.updateSetting(key, value);
    return { key, value: updatedValue };
  }
}
