import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { Course, Prisma } from '@prisma/client';
import { CourseSortBy } from './dto';
import { getActiveFilter } from '../common/helpers/active-filter.helper';

export interface PaginatedResult<T> {
  data: T[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

const COURSE_LIST_INCLUDE = {
  couponSources: {
    include: {
      provider: { select: { id: true, name: true } },
    },
  },
  category: { select: { id: true, name: true, slug: true } },
  _count: { select: { history: true } },
} satisfies Prisma.CourseInclude;

type CourseQueryParams = {
  query?: string;
  page: number;
  limit: number;
  categoryId?: string;
  providerId?: string;
  sortBy?: CourseSortBy;
  expiryStatus?: string;
  language?: string;
  timeRange?: string;
};

@Injectable()
export class CoursesRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findAll(params: {
    page: number;
    limit: number;
    categoryId?: string;
    providerId?: string;
    sortBy?: CourseSortBy;
    expiryStatus?: string;
    language?: string;
    timeRange?: string;
  }): Promise<PaginatedResult<Course>> {
    return this.findCourses(params);
  }

  async search(params: {
    query?: string;
    page: number;
    limit: number;
    categoryId?: string;
    providerId?: string;
    sortBy?: CourseSortBy;
    expiryStatus?: string;
    language?: string;
    timeRange?: string;
  }): Promise<PaginatedResult<Course>> {
    return this.findCourses(params);
  }

  async findById(id: string): Promise<Course | null> {
    return this.prisma.course.findUnique({
      where: { id },
      include: {
        couponSources: {
          include: {
            provider: { select: { id: true, name: true, baseUrl: true } },
          },
        },
        category: { select: { id: true, name: true, slug: true } },
      },
    });
  }

  async countActive(): Promise<number> {
    return this.prisma.course.count({
      where: {
        couponSources: {
          some: getActiveFilter(),
        },
      },
    });
  }

  async countExpiringSoon(hoursThreshold = 24): Promise<number> {
    const threshold = new Date();
    threshold.setHours(threshold.getHours() + hoursThreshold);

    return this.prisma.course.count({
      where: {
        couponSources: {
          some: {
            isActive: true,
            isFree: true,
            expiresAt: { gte: new Date(), lte: threshold },
          },
        },
      },
    });
  }

  private async findCourses(
    params: CourseQueryParams,
  ): Promise<PaginatedResult<Course>> {
    if (params.sortBy === CourseSortBy.EXPIRING_SOON) {
      return this.findCoursesExpiringSoon(params);
    }

    const {
      query,
      page,
      limit,
      categoryId,
      providerId,
      sortBy,
      expiryStatus,
      language,
      timeRange,
    } = params;
    const skip = (page - 1) * limit;

    const activeFilter = getActiveFilter();
    const langFilter = this.buildLanguageFilter(language);
    const isSqlite = this.isSqlite();
    const containsFilter = query
      ? isSqlite
        ? { contains: query }
        : { contains: query, mode: 'insensitive' as const }
      : undefined;

    const timeFilterGte = this.getTimeRangeStart(timeRange);

    const where: Prisma.CourseWhereInput = {
      ...(langFilter && { language: langFilter }),
      ...(timeFilterGte && { createdAt: { gte: timeFilterGte } }),
      ...(containsFilter && {
        OR: [
          { title: containsFilter },
          { description: containsFilter },
          { instructor: containsFilter },
        ],
      }),
      ...(categoryId && { categoryId }),
      ...(providerId
        ? {
            couponSources: {
              some: {
                providerId,
                ...(expiryStatus === 'active' && activeFilter),
                ...(expiryStatus === 'expired' && { NOT: activeFilter }),
              },
            },
          }
        : {
            ...(expiryStatus === 'active' && {
              couponSources: { some: activeFilter },
            }),
            ...(expiryStatus === 'expired' && {
              couponSources: { none: activeFilter },
            }),
          }),
    };

    const orderBy = this.buildSortOrder(sortBy);

    const [data, total] = await Promise.all([
      this.prisma.course.findMany({
        where,
        orderBy,
        skip,
        take: limit,
        include: COURSE_LIST_INCLUDE,
      }),
      this.prisma.course.count({ where }),
    ]);

    return {
      data,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }

  private async findCoursesExpiringSoon(
    params: CourseQueryParams,
  ): Promise<PaginatedResult<Course>> {
    const {
      query,
      page,
      limit,
      categoryId,
      providerId,
      expiryStatus,
      language,
      timeRange,
    } = params;
    const skip = (page - 1) * limit;
    const isSqlite = this.isSqlite();
    const now = new Date();
    const timeRangeStart = this.getTimeRangeStart(timeRange);
    const boolTrue = isSqlite ? '1' : 'true';
    const expiresExpr = isSqlite ? 'julianday(cs.expires_at)' : 'cs.expires_at';
    const createdAtExpr = isSqlite ? 'julianday(created_at)' : 'created_at';
    const likeOp = isSqlite ? 'LIKE' : 'ILIKE';
    const likePattern = query
      ? `%${query.replace(/[\\%_]/g, '\\$&')}%`
      : undefined;

    const toDateParam = (value: Date): Date | string =>
      isSqlite ? value.toISOString() : value;

    const buildActiveCond = (
      alias: string,
      addParam: (value: unknown) => string,
    ): string => {
      const nowParam = addParam(toDateParam(now));
      const notExpiredCond = isSqlite
        ? `julianday(${alias}.expires_at) >= julianday(${nowParam})`
        : `${alias}.expires_at >= ${nowParam}`;
      return `(${alias}.is_active = ${boolTrue} AND ${alias}.is_free = ${boolTrue} AND (${alias}.expires_at IS NULL OR ${notExpiredCond}))`;
    };

    const buildSourceMatchCond = (
      alias: string,
      addParam: (value: unknown) => string,
    ): string => {
      const parts: string[] = [];
      if (providerId) {
        parts.push(`${alias}.provider_id = ${addParam(providerId)}`);
      }
      if (expiryStatus === 'active') {
        parts.push(buildActiveCond(alias, addParam));
      } else if (expiryStatus === 'expired' && providerId) {
        parts.push(`NOT ${buildActiveCond(alias, addParam)}`);
      }
      return parts.length > 0 ? parts.join(' AND ') : '1 = 1';
    };

    const buildWhereSql = (addParam: (value: unknown) => string): string => {
      const conditions: string[] = [];

      if (language === 'Non-English') {
        conditions.push(`c.language != ${addParam('English')}`);
      } else if (language !== 'all') {
        conditions.push(`c.language = ${addParam(language || 'English')}`);
      }

      if (timeRangeStart) {
        const startParam = addParam(toDateParam(timeRangeStart));
        conditions.push(
          isSqlite
            ? `julianday(c.created_at) >= julianday(${startParam})`
            : `c.created_at >= ${startParam}`,
        );
      }

      if (likePattern) {
        const titleParam = addParam(likePattern);
        const descParam = addParam(likePattern);
        const instrParam = addParam(likePattern);
        conditions.push(
          `(c.title ${likeOp} ${titleParam} ESCAPE '\\' OR c.description ${likeOp} ${descParam} ESCAPE '\\' OR c.instructor ${likeOp} ${instrParam} ESCAPE '\\')`,
        );
      }

      if (categoryId) {
        conditions.push(`c.category_id = ${addParam(categoryId)}`);
      }

      if (providerId) {
        const existsCond = buildSourceMatchCond('cs_f', addParam);
        conditions.push(
          `EXISTS (SELECT 1 FROM coupon_sources cs_f WHERE cs_f.course_id = c.id AND ${existsCond})`,
        );
      } else if (expiryStatus === 'active') {
        conditions.push(
          `EXISTS (SELECT 1 FROM coupon_sources cs_f WHERE cs_f.course_id = c.id AND ${buildActiveCond('cs_f', addParam)})`,
        );
      } else if (expiryStatus === 'expired') {
        conditions.push(
          `NOT EXISTS (SELECT 1 FROM coupon_sources cs_f WHERE cs_f.course_id = c.id AND ${buildActiveCond('cs_f', addParam)})`,
        );
      }

      return conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    };

    const rankParams: unknown[] = [];
    const addRankParam = (value: unknown): string => {
      rankParams.push(value);
      return isSqlite ? '?' : `$${rankParams.length}`;
    };
    const sourceMatchSql = buildSourceMatchCond('cs', addRankParam);
    const rankWhereSql = buildWhereSql(addRankParam);
    const limitParam = addRankParam(limit);
    const offsetParam = addRankParam(skip);

    const rankSql = `
      WITH ranked AS (
        SELECT c.id,
               c.created_at,
               MIN(CASE WHEN ${sourceMatchSql} THEN ${expiresExpr} END) AS min_expires_at
        FROM courses c
        LEFT JOIN coupon_sources cs ON cs.course_id = c.id
        ${rankWhereSql}
        GROUP BY c.id, c.created_at
      )
      SELECT id
      FROM ranked
      ORDER BY
        CASE WHEN min_expires_at IS NULL THEN 1 ELSE 0 END ASC,
        min_expires_at ASC,
        ${createdAtExpr} DESC
      LIMIT ${limitParam} OFFSET ${offsetParam}
    `;

    const countParams: unknown[] = [];
    const addCountParam = (value: unknown): string => {
      countParams.push(value);
      return isSqlite ? '?' : `$${countParams.length}`;
    };
    const countWhereSql = buildWhereSql(addCountParam);
    const countCast = isSqlite ? 'COUNT(*)' : 'COUNT(*)::bigint';
    const countSql = `SELECT ${countCast} AS count FROM courses c ${countWhereSql}`;

    const [rankedRows, countRows] = await Promise.all([
      this.prisma.$queryRawUnsafe<{ id: string }[]>(rankSql, ...rankParams),
      this.prisma.$queryRawUnsafe<{ count: bigint | number }[]>(
        countSql,
        ...countParams,
      ),
    ]);

    const total = Number(countRows[0]?.count ?? 0);
    const orderedIds = rankedRows.map((row) => row.id);

    if (orderedIds.length === 0) {
      return {
        data: [],
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      };
    }

    const courses = await this.prisma.course.findMany({
      where: { id: { in: orderedIds } },
      include: COURSE_LIST_INCLUDE,
    });
    const byId = new Map(courses.map((course) => [course.id, course]));
    const data = orderedIds
      .map((id) => byId.get(id))
      .filter((course): course is (typeof courses)[number] => course !== undefined);

    return {
      data,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }

  private isSqlite(): boolean {
    return (process.env.DATABASE_URL || 'file:./dev.db').startsWith('file:');
  }

  private getTimeRangeStart(timeRange?: string): Date | undefined {
    if (timeRange === 'today') {
      const startOfUtcDay = new Date();
      startOfUtcDay.setUTCHours(0, 0, 0, 0);
      return startOfUtcDay;
    }
    if (timeRange === '24h') {
      return new Date(Date.now() - 24 * 60 * 60 * 1000);
    }
    return undefined;
  }

  private buildLanguageFilter(
    language?: string,
  ): string | { not: string } | undefined {
    if (language === 'all') return undefined;
    if (language === 'Non-English') return { not: 'English' };
    return language || 'English';
  }

  private buildSortOrder(
    sortBy?: CourseSortBy,
  ): Prisma.CourseOrderByWithRelationInput {
    switch (sortBy) {
      case CourseSortBy.RATING:
        return { rating: 'desc' };
      case CourseSortBy.ALPHABETICAL:
        return { title: 'asc' };
      case CourseSortBy.NEWEST:
      default:
        return { createdAt: 'desc' };
    }
  }
}
