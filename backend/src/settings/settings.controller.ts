import {
  Controller,
  Get,
  Body,
  Patch,
  Param,
  ForbiddenException,
  BadRequestException,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiBearerAuth,
} from '@nestjs/swagger';
import { IsString, MaxLength } from 'class-validator';
import { SettingsService } from './settings.service';
import { CurrentUser } from '../common/decorators';

const ALLOWED_SETTING_KEYS = new Set(['proxies']);

export class UpdateSettingDto {
  @IsString()
  @MaxLength(10000)
  value!: string;
}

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

  private assertAllowedKey(key: string): void {
    if (!ALLOWED_SETTING_KEYS.has(key)) {
      throw new BadRequestException(`Unsupported setting key: ${key}`);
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
    this.assertAllowedKey(key);
    const value = await this.settingsService.getSetting(key);
    return { key, value };
  }

  @Patch(':key')
  @ApiOperation({ summary: 'Update app setting value by key (Admin only)' })
  @ApiResponse({ status: 200, description: 'Updated setting value' })
  async updateSetting(
    @CurrentUser('role') role: string,
    @Param('key') key: string,
    @Body() dto: UpdateSettingDto,
  ) {
    this.assertAdmin(role);
    this.assertAllowedKey(key);
    const updatedValue = await this.settingsService.updateSetting(
      key,
      dto.value,
    );
    return { key, value: updatedValue };
  }
}
