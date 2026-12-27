import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Course } from '@prisma/client';
import { CoursesRepository, PaginatedResult } from './courses.repository';
import { ListCoursesDto, SearchCoursesDto } from './dto';
import { PrismaService } from '../prisma/prisma.service';
import { RedisCacheService } from '../common/cache/redis-cache.service';
import { EmbeddingsService } from '../embeddings/embeddings.service';
import { getActiveFilter } from '../common/helpers/active-filter.helper';

export function mapCourseToResponse(
  course: any,
  targetProviderId?: string,
): any {
  if (!course) return null;

  let source = null;

  if (targetProviderId) {
    source = course.couponSources?.find(
      (s: any) => s.providerId === targetProviderId,
    );
  }

  if (!source) {
    const activeSources =
      course.couponSources?.filter(
        (s: any) =>
          s.isActive &&
          s.isFree &&
          (!s.expiresAt ||
            new Date(s.expiresAt as string | number | Date) >= new Date()),
      ) || [];

    source =
      activeSources.length > 0
        ? activeSources[0]
        : course.couponSources?.[0] || {};
  }

  return {
    id: course.id,
    title: course.title,
    description: course.description,
    udemyUrl: course.udemyUrl,
    udemyCourseId: course.udemyCourseId,
    categoryId: course.categoryId,
    language: course.language,
    thumbnailUrl: course.thumbnailUrl,
    rating: course.rating,
    instructor: course.instructor,
    priceOriginal: course.priceOriginal,
    createdAt: course.createdAt,
    updatedAt: course.updatedAt,
    category: course.category,
    _count: course._count,

    // Flattened fields
    couponUrl: source.couponUrl || '',
    providerId: source.providerId || '',
    isFree: source.isFree !== undefined ? source.isFree : true,
    expiresAt: source.expiresAt || null,
    firstSeenAt: source.firstSeenAt || course.createdAt,
    lastVerifiedAt: source.lastVerifiedAt || course.updatedAt,
    isActive: source.isActive !== undefined ? source.isActive : false,
    provider:
      source.provider ||
      (source.providerId
        ? { id: source.providerId, name: 'Unknown' }
        : undefined),
    similarity: course.similarity,

    // Full relation for advanced usage
    couponSources: course.couponSources,
  };
}

@Injectable()
export class CoursesService {
  private readonly logger = new Logger(CoursesService.name);

  constructor(
    private readonly coursesRepository: CoursesRepository,
    private readonly prisma: PrismaService,
    private readonly cache: RedisCacheService,
    private readonly embeddingsService: EmbeddingsService,
  ) {}

  async findAll(dto: ListCoursesDto): Promise<PaginatedResult<Course>> {
    const result = await this.coursesRepository.findAll({
      page: dto.page ?? 1,
      limit: dto.limit ?? 20,
      categoryId: dto.categoryId,
      providerId: dto.providerId,
      sortBy: dto.sortBy,
      expiryStatus: dto.expiryStatus,
      language: dto.language,
      timeRange: dto.timeRange,
    });
    return {
      ...result,
      data: result.data.map((c) => mapCourseToResponse(c, dto.providerId)),
    };
  }

  async findById(id: string): Promise<Course> {
    const course = await this.coursesRepository.findById(id);
    if (!course) {
      throw new NotFoundException(`Course with id ${id} not found`);
    }
    return mapCourseToResponse(course);
  }

  async search(dto: SearchCoursesDto): Promise<PaginatedResult<Course>> {
    const result = await this.coursesRepository.search({
      query: dto.query,
      page: dto.page ?? 1,
      limit: dto.limit ?? 20,
      categoryId: dto.categoryId,
      providerId: dto.providerId,
      sortBy: dto.sortBy,
      expiryStatus: dto.expiryStatus,
      language: dto.language,
      timeRange: dto.timeRange,
    });
    return {
      ...result,
      data: result.data.map((c) => mapCourseToResponse(c, dto.providerId)),
    };
  }

  async getDashboardStats(userId?: string) {
    const cacheKey = `dashboard:stats:${userId ?? 'global'}`;
    const cached = await this.cache.get(cacheKey);
    if (cached) return cached;

    const [
      totalCourses,
      activeCourses,
      expiringSoon,
      totalFavorites,
      activeSources,
    ] = await Promise.all([
      this.prisma.course.count(),
      this.coursesRepository.countActive(),
      this.coursesRepository.countExpiringSoon(),
      userId
        ? this.prisma.favorite.count({ where: { userId } })
        : this.prisma.favorite.count(),
      this.prisma.provider.count({ where: { isEnabled: true } }),
    ]);

    const result = {
      totalCourses,
      activeCourses,
      expiringSoon,
      totalFavorites,
      activeSources,
    };

    await this.cache.set(cacheKey, result, 60);
    return result;
  }

  async getRecommendations(userId: string): Promise<Course[]> {
    // Single fetch for favorites — get both courseId and categoryId
    const favorites = await this.prisma.favorite.findMany({
      where: { userId },
      select: { courseId: true, course: { select: { categoryId: true } } },
    });

    // Single fetch for history — get both courseId and categoryId
    const history = await this.prisma.history.findMany({
      where: { userId },
      select: { courseId: true, course: { select: { categoryId: true } } },
    });

    // Build category weights and exclusion IDs from the same data
    const categoryCounts: Record<string, number> = {};
    const addCount = (catId: string | null, weight: number) => {
      if (catId) {
        categoryCounts[catId] = (categoryCounts[catId] || 0) + weight;
      }
    };

    const excludedCourseIds = new Set<string>();

    favorites.forEach((f) => {
      addCount(f.course?.categoryId, 3);
      excludedCourseIds.add(f.courseId);
    });
    history.forEach((h) => {
      addCount(h.course?.categoryId, 1);
      excludedCourseIds.add(h.courseId);
    });

    const sortedCategories = Object.entries(categoryCounts)
      .sort((a, b) => b[1] - a[1])
      .map(([catId]) => catId);

    const excludedIds = [...excludedCourseIds];
    const activeFilter = getActiveFilter();

    let recommended: Course[] = [];

    if (sortedCategories.length > 0) {
      recommended = await this.prisma.course.findMany({
        where: {
          language: 'English',
          id: { notIn: excludedIds },
          categoryId: { in: sortedCategories },
          couponSources: { some: activeFilter },
        },
        orderBy: [{ rating: 'desc' }, { createdAt: 'desc' }],
        take: 10,
        include: {
          couponSources: {
            include: {
              provider: { select: { id: true, name: true } },
            },
          },
          category: { select: { id: true, name: true, slug: true } },
          _count: { select: { history: true } },
        },
      });
    }

    // Backfill if we have fewer than 10 recommendations
    if (recommended.length < 10) {
      const needed = 10 - recommended.length;
      const alreadyRecommendedIds = recommended.map((r) => r.id);
      const backfill = await this.prisma.course.findMany({
        where: {
          language: 'English',
          id: { notIn: [...excludedIds, ...alreadyRecommendedIds] },
          couponSources: { some: activeFilter },
        },
        orderBy: [{ rating: 'desc' }, { createdAt: 'desc' }],
        take: needed,
        include: {
          couponSources: {
            include: {
              provider: { select: { id: true, name: true } },
            },
          },
          category: { select: { id: true, name: true, slug: true } },
          _count: { select: { history: true } },
        },
      });
      recommended = [...recommended, ...backfill];
    }

    return recommended.map((c) => mapCourseToResponse(c));
  }

  async semanticSearch(
    dto: SearchCoursesDto,
  ): Promise<PaginatedResult<Course>> {
    const searchText = dto.query;
    if (!searchText) {
      return this.search(dto);
    }

    const page = dto.page ?? 1;
    const limit = dto.limit ?? 20;
    const skip = (page - 1) * limit;

    try {
      const queryEmbedding = await this.embeddingsService.generate(searchText);
      const vectorSql = `[${queryEmbedding.join(',')}]`;

      const { whereSql, params: filterParams } =
        this.buildSemanticFilterSql(dto);
      const vectorParamIdx = filterParams.length + 1;
      const limitParamIdx = filterParams.length + 2;
      const offsetParamIdx = filterParams.length + 3;

      // Get total matching count and paginated results in parallel
      const [similarityRows, totalResult] = await Promise.all([
        this.prisma.$queryRawUnsafe<any[]>(
          `SELECT ce.course_id, 1 - (ce.embedding <=> $${vectorParamIdx}::vector) as similarity
           FROM course_embeddings ce
           JOIN courses c ON c.id = ce.course_id
           ${whereSql}
           ORDER BY ce.embedding <=> $${vectorParamIdx}::vector ASC
           LIMIT $${limitParamIdx} OFFSET $${offsetParamIdx}`,
          ...filterParams,
          vectorSql,
          limit,
          skip,
        ),
        this.prisma.$queryRawUnsafe<[{ count: bigint }]>(
          `SELECT COUNT(*)::bigint as count
           FROM course_embeddings ce
           JOIN courses c ON c.id = ce.course_id
           ${whereSql}`,
          ...filterParams,
        ),
      ]);

      const total = Number(totalResult[0]?.count ?? 0);
      const courseIds = similarityRows.map((r) => r.course_id);

      if (courseIds.length === 0) {
        return {
          data: [],
          total: 0,
          page,
          limit,
          totalPages: 0,
        };
      }

      const courses = await this.prisma.course.findMany({
        where: {
          id: { in: courseIds },
        },
        include: {
          category: true,
          couponSources: {
            include: {
              provider: true,
            },
          },
          _count: {
            select: { history: true },
          },
        },
      });

      const sortedCourses = courseIds
        .map((id) => {
          const course = courses.find((c) => c.id === id);
          if (!course) return null;
          const row = similarityRows.find((r) => r.course_id === id);
          return {
            ...course,
            similarity: row ? parseFloat(String(row.similarity)) : 0,
          };
        })
        .filter(Boolean) as any[];

      return {
        data: sortedCourses.map((c) => mapCourseToResponse(c, dto.providerId)),
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      };
    } catch (error) {
      this.logger.warn(
        `Semantic search failed, falling back to keyword search: ${error instanceof Error ? error.message : String(error)}`,
      );
      return this.search(dto);
    }
  }

  private buildSemanticFilterSql(dto: SearchCoursesDto): {
    whereSql: string;
    params: unknown[];
  } {
    const conditions: string[] = [];
    const params: unknown[] = [];

    const addParam = (value: unknown): string => {
      params.push(value);
      return `$${params.length}`;
    };

    if (dto.language === 'Non-English') {
      conditions.push(`c.language != ${addParam('English')}`);
    } else if (dto.language !== 'all') {
      conditions.push(`c.language = ${addParam(dto.language || 'English')}`);
    }

    if (dto.categoryId) {
      conditions.push(`c.category_id = ${addParam(dto.categoryId)}`);
    }

    if (dto.timeRange === 'today') {
      const startOfUtcDay = new Date();
      startOfUtcDay.setUTCHours(0, 0, 0, 0);
      conditions.push(`c.created_at >= ${addParam(startOfUtcDay)}`);
    } else if (dto.timeRange === '24h') {
      conditions.push(
        `c.created_at >= ${addParam(new Date(Date.now() - 24 * 60 * 60 * 1000))}`,
      );
    }

    const activeCond =
      'cs.is_active = true AND cs.is_free = true AND (cs.expires_at IS NULL OR cs.expires_at >= NOW())';
    const expiryStatus = dto.expiryStatus ?? 'active';

    if (dto.providerId) {
      const providerPlaceholder = addParam(dto.providerId);
      if (expiryStatus === 'active') {
        conditions.push(
          `EXISTS (SELECT 1 FROM coupon_sources cs WHERE cs.course_id = c.id AND cs.provider_id = ${providerPlaceholder} AND ${activeCond})`,
        );
      } else if (expiryStatus === 'expired') {
        conditions.push(
          `EXISTS (SELECT 1 FROM coupon_sources cs WHERE cs.course_id = c.id AND cs.provider_id = ${providerPlaceholder} AND NOT (${activeCond}))`,
        );
      } else {
        conditions.push(
          `EXISTS (SELECT 1 FROM coupon_sources cs WHERE cs.course_id = c.id AND cs.provider_id = ${providerPlaceholder})`,
        );
      }
    } else if (expiryStatus === 'active') {
      conditions.push(
        `EXISTS (SELECT 1 FROM coupon_sources cs WHERE cs.course_id = c.id AND ${activeCond})`,
      );
    } else if (expiryStatus === 'expired') {
      conditions.push(
        `NOT EXISTS (SELECT 1 FROM coupon_sources cs WHERE cs.course_id = c.id AND ${activeCond})`,
      );
    }

    return {
      whereSql: conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '',
      params,
    };
  }

  async getSimilarCourses(courseId: string, limit = 4): Promise<Course[]> {
    try {
      const similarityRows = await this.prisma.$queryRawUnsafe<any[]>(
        `SELECT ce.course_id, 1 - (ce.embedding <=> target.embedding) as similarity
         FROM course_embeddings ce
         CROSS JOIN (SELECT embedding FROM course_embeddings WHERE course_id = $1) target
         WHERE ce.course_id != $1
         ORDER BY ce.embedding <=> target.embedding ASC
         LIMIT $2`,
        courseId,
        limit,
      );

      const courseIds = similarityRows.map((r) => r.course_id);
      if (courseIds.length === 0) return [];

      const courses = await this.prisma.course.findMany({
        where: { id: { in: courseIds } },
        include: {
          category: true,
          couponSources: {
            include: {
              provider: true,
            },
          },
          _count: {
            select: { history: true },
          },
        },
      });

      return courseIds
        .map((id) => {
          const course = courses.find((c) => c.id === id);
          if (!course) return null;
          const row = similarityRows.find((r) => r.course_id === id);
          return {
            ...course,
            similarity: row ? parseFloat(String(row.similarity)) : 0,
          };
        })
        .filter(Boolean)
        .map((c) => mapCourseToResponse(c));
    } catch {
      return [];
    }
  }

  async exportCourses(
    format: 'csv' | 'json' = 'csv',
    type: 'all' | 'favorites' = 'all',
    userId?: string,
  ) {
    const safeFormat: 'csv' | 'json' = format === 'json' ? 'json' : 'csv';
    const safeType: 'all' | 'favorites' =
      type === 'favorites' ? 'favorites' : 'all';

    let courses: any[] = [];
    if (safeType === 'favorites' && userId) {
      const favs = await this.prisma.favorite.findMany({
        where: { userId },
        include: {
          course: {
            include: {
              category: true,
              couponSources: { include: { provider: true } },
            },
          },
        },
      });
      courses = favs.map((f) => mapCourseToResponse(f.course));
    } else {
      const res = await this.coursesRepository.findAll({
        page: 1,
        limit: 1000,
      });
      courses = res.data.map((c) => mapCourseToResponse(c));
    }

    if (safeFormat === 'json') {
      return {
        data: JSON.stringify(courses, null, 2),
        filename: `udemy-courses-${safeType}-${Date.now()}.json`,
        contentType: 'application/json',
      };
    }

    const escapeCsvCell = (value: unknown): string => {
      const raw = String(value ?? '');
      const neutralized = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
      return `"${neutralized.replace(/"/g, '""')}"`;
    };

    const headers = [
      'ID',
      'Title',
      'Udemy URL',
      'Coupon URL',
      'Category',
      'Provider',
      'Rating',
      'Instructor',
      'Created At',
    ];
    const rows = courses.map((c) => [
      escapeCsvCell(c.id),
      escapeCsvCell(c.title),
      escapeCsvCell(c.udemyUrl),
      escapeCsvCell(c.couponUrl),
      escapeCsvCell(c.category?.name),
      escapeCsvCell(c.provider?.name),
      escapeCsvCell(c.rating),
      escapeCsvCell(c.instructor),
      escapeCsvCell(
        c.createdAt instanceof Date ? c.createdAt.toISOString() : c.createdAt,
      ),
    ]);

    const csvContent = [
      headers.join(','),
      ...rows.map((r) => r.join(',')),
    ].join('\n');

    return {
      data: csvContent,
      filename: `udemy-courses-${safeType}-${Date.now()}.csv`,
      contentType: 'text/csv',
    };
  }

  async reportExpired(
    id: string,
    role?: string,
    userId?: string,
    providerId?: string,
  ) {
    const course = await this.prisma.course.findUnique({
      where: { id },
      select: { id: true, title: true },
    });
    if (!course) {
      throw new NotFoundException(`Course with id ${id} not found`);
    }

    if (role === 'ADMIN') {
      await this.prisma.couponSource.updateMany({
        where: {
          courseId: id,
          ...(providerId ? { providerId } : {}),
        },
        data: { isActive: false },
      });
      return {
        success: true,
        message: 'Coupon reported and marked as expired',
      };
    }

    const admins = await this.prisma.user.findMany({
      where: { role: 'ADMIN' },
      select: { id: true },
    });
    if (admins.length > 0) {
      await this.prisma.notification.createMany({
        data: admins.map((admin) => ({
          userId: admin.id,
          type: 'SYSTEM',
          title: 'Coupon expiry reported',
          message: `A user reported "${course.title}" as expired.`,
          metadata: {
            courseId: course.id,
            providerId: providerId ?? null,
            reportedBy: userId ?? null,
          },
        })),
      });
    }
    return {
      success: true,
      message: 'Expiry report submitted for admin review',
    };
  }
}
