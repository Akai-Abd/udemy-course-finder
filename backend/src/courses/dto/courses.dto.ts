import { IsOptional, IsString, IsInt, Min, Max, IsEnum, IsIn } from 'class-validator';
import { Type } from 'class-transformer';
import { ApiPropertyOptional } from '@nestjs/swagger';

export enum CourseSortBy {
  NEWEST = 'newest',
  EXPIRING_SOON = 'expiring_soon',
  RATING = 'rating',
  ALPHABETICAL = 'alphabetical',
}

export class ListCoursesDto {
  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ default: 20, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 20;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  categoryId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  providerId?: string;

  @ApiPropertyOptional({ enum: CourseSortBy, default: CourseSortBy.NEWEST })
  @IsOptional()
  @IsEnum(CourseSortBy)
  sortBy?: CourseSortBy = CourseSortBy.NEWEST;

  @ApiPropertyOptional({
    description: 'Filter by expiry: active, expired, all',
  })
  @IsOptional()
  @IsString()
  expiryStatus?: string = 'active';

  @ApiPropertyOptional({
    description: 'Filter by language: English, all, etc.',
  })
  @IsOptional()
  @IsString()
  language?: string;

  @ApiPropertyOptional({
    description: 'Filter by discovery time range: today, 24h, all',
  })
  @IsOptional()
  @IsString()
  timeRange?: string;
}

export class SearchCoursesDto extends ListCoursesDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  query?: string;
}

export class ExportCoursesDto {
  @ApiPropertyOptional({ enum: ['csv', 'json'], default: 'csv' })
  @IsOptional()
  @IsIn(['csv', 'json'])
  format?: 'csv' | 'json' = 'csv';

  @ApiPropertyOptional({ enum: ['all', 'favorites'], default: 'all' })
  @IsOptional()
  @IsIn(['all', 'favorites'])
  type?: 'all' | 'favorites' = 'all';
}

export class ReportExpiredDto {
  @ApiPropertyOptional({ description: 'Optional provider ID to scope the report' })
  @IsOptional()
  @IsString()
  providerId?: string;
}
