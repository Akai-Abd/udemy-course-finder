import { Test, TestingModule } from '@nestjs/testing';
import { CoursesRepository } from './courses.repository';
import { CourseSortBy } from './dto';
import { PrismaService } from '../prisma/prisma.service';

describe('CoursesRepository', () => {
  let repository: CoursesRepository;
  let prisma: any;

  beforeEach(async () => {
    prisma = {
      course: {
        findMany: jest.fn().mockResolvedValue([]),
        findUnique: jest.fn(),
        count: jest.fn().mockResolvedValue(0),
      },
      $queryRawUnsafe: jest.fn().mockResolvedValue([]),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CoursesRepository,
        { provide: PrismaService, useValue: prisma },
      ],
    }).compile();

    repository = module.get<CoursesRepository>(CoursesRepository);
  });

  describe('findAll', () => {
    it('should build correct query with no filters', async () => {
      prisma.course.findMany.mockResolvedValue([]);
      prisma.course.count.mockResolvedValue(0);

      const result = await repository.findAll({ page: 1, limit: 20 });

      expect(result).toEqual({
        data: [],
        total: 0,
        page: 1,
        limit: 20,
        totalPages: 0,
      });
      expect(prisma.course.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          skip: 0,
          take: 20,
        }),
      );
    });

    it('should apply category and provider filters', async () => {
      prisma.course.findMany.mockResolvedValue([]);
      prisma.course.count.mockResolvedValue(0);

      await repository.findAll({
        page: 1,
        limit: 10,
        categoryId: 'cat-1',
        providerId: 'prov-1',
      });

      expect(prisma.course.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            categoryId: 'cat-1',
            couponSources: {
              some: expect.objectContaining({
                providerId: 'prov-1',
              }),
            },
          }),
        }),
      );
    });

    it('should calculate pagination correctly', async () => {
      prisma.course.findMany.mockResolvedValue([]);
      prisma.course.count.mockResolvedValue(50);

      const result = await repository.findAll({ page: 3, limit: 10 });

      expect(prisma.course.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ skip: 20, take: 10 }),
      );
      expect(result.totalPages).toBe(5);
    });
  });

  describe('findById', () => {
    it('should return a course with relations', async () => {
      const mockCourse = { id: 'c1', title: 'Test' };
      prisma.course.findUnique.mockResolvedValue(mockCourse);

      const result = await repository.findById('c1');

      expect(result).toEqual(mockCourse);
      expect(prisma.course.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'c1' },
          include: expect.any(Object),
        }),
      );
    });

    it('should return null when not found', async () => {
      prisma.course.findUnique.mockResolvedValue(null);

      const result = await repository.findById('nonexistent');
      expect(result).toBeNull();
    });
  });

  describe('search', () => {
    it('should build OR clause for text search', async () => {
      prisma.course.findMany.mockResolvedValue([]);
      prisma.course.count.mockResolvedValue(0);

      await repository.search({ query: 'python', page: 1, limit: 20 });

      expect(prisma.course.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            OR: expect.arrayContaining([
              expect.objectContaining({ title: expect.any(Object) }),
              expect.objectContaining({ description: expect.any(Object) }),
              expect.objectContaining({ instructor: expect.any(Object) }),
            ]),
          }),
        }),
      );
    });

    it('should not include OR clause when no query provided', async () => {
      prisma.course.findMany.mockResolvedValue([]);
      prisma.course.count.mockResolvedValue(0);

      await repository.search({ page: 1, limit: 20 });

      const calledWith = prisma.course.findMany.mock.calls[0][0];
      expect(calledWith.where.OR).toBeUndefined();
    });

    it('should use case-insensitive matching on PostgreSQL', async () => {
      const prevUrl = process.env.DATABASE_URL;
      process.env.DATABASE_URL = 'postgresql://user:pass@localhost:5432/app';
      try {
        prisma.course.findMany.mockResolvedValue([]);
        prisma.course.count.mockResolvedValue(0);

        await repository.search({ query: 'Python', page: 1, limit: 20 });

        expect(prisma.course.findMany).toHaveBeenCalledWith(
          expect.objectContaining({
            where: expect.objectContaining({
              OR: [
                { title: { contains: 'Python', mode: 'insensitive' } },
                { description: { contains: 'Python', mode: 'insensitive' } },
                { instructor: { contains: 'Python', mode: 'insensitive' } },
              ],
            }),
          }),
        );
      } finally {
        if (prevUrl === undefined) {
          delete process.env.DATABASE_URL;
        } else {
          process.env.DATABASE_URL = prevUrl;
        }
      }
    });

    it('should omit mode insensitive on SQLite', async () => {
      const prevUrl = process.env.DATABASE_URL;
      process.env.DATABASE_URL = 'file:./dev.db';
      try {
        prisma.course.findMany.mockResolvedValue([]);
        prisma.course.count.mockResolvedValue(0);

        await repository.search({ query: 'Python', page: 1, limit: 20 });

        expect(prisma.course.findMany).toHaveBeenCalledWith(
          expect.objectContaining({
            where: expect.objectContaining({
              OR: [
                { title: { contains: 'Python' } },
                { description: { contains: 'Python' } },
                { instructor: { contains: 'Python' } },
              ],
            }),
          }),
        );
      } finally {
        if (prevUrl === undefined) {
          delete process.env.DATABASE_URL;
        } else {
          process.env.DATABASE_URL = prevUrl;
        }
      }
    });

    it('should use UTC start of day for timeRange=today', async () => {
      prisma.course.findMany.mockResolvedValue([]);
      prisma.course.count.mockResolvedValue(0);

      await repository.findAll({ page: 1, limit: 20, timeRange: 'today' });

      const calledWith = prisma.course.findMany.mock.calls[0][0];
      const gte: Date = calledWith.where.createdAt.gte;
      expect(gte.getUTCHours()).toBe(0);
      expect(gte.getUTCMinutes()).toBe(0);
      expect(gte.getUTCSeconds()).toBe(0);
      expect(gte.getUTCMilliseconds()).toBe(0);
    });
  });

  describe('countActive', () => {
    it('should count active, free, non-expired courses', async () => {
      prisma.course.count.mockResolvedValue(42);

      const result = await repository.countActive();

      expect(result).toBe(42);
      expect(prisma.course.count).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            couponSources: {
              some: expect.objectContaining({
                isActive: true,
                isFree: true,
              }),
            },
          }),
        }),
      );
    });
  });

  describe('countExpiringSoon', () => {
    it('should count courses expiring within threshold', async () => {
      prisma.course.count.mockResolvedValue(3);

      const result = await repository.countExpiringSoon(24);

      expect(result).toBe(3);
      expect(prisma.course.count).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            couponSources: {
              some: expect.objectContaining({
                isActive: true,
                isFree: true,
                expiresAt: expect.any(Object),
              }),
            },
          }),
        }),
      );
    });
  });

  describe('sortBy expiring_soon', () => {
    const withDatabaseUrl = async (url: string, fn: () => Promise<void>) => {
      const prevUrl = process.env.DATABASE_URL;
      process.env.DATABASE_URL = url;
      try {
        await fn();
      } finally {
        if (prevUrl === undefined) {
          delete process.env.DATABASE_URL;
        } else {
          process.env.DATABASE_URL = prevUrl;
        }
      }
    };

    it('should query via parameterized PostgreSQL CTE instead of invalid Prisma _min orderBy and preserve SQL order', async () => {
      await withDatabaseUrl(
        'postgresql://user:pass@localhost:5432/app',
        async () => {
          prisma.$queryRawUnsafe
            .mockResolvedValueOnce([{ id: 'c2' }, { id: 'c1' }])
            .mockResolvedValueOnce([{ count: BigInt(2) }]);
          prisma.course.findMany.mockResolvedValueOnce([
            { id: 'c1', title: 'Later' },
            { id: 'c2', title: 'Soonest' },
          ]);

          const result = await repository.findAll({
            page: 1,
            limit: 12,
            sortBy: CourseSortBy.EXPIRING_SOON,
            expiryStatus: 'active',
          });

          expect(result.total).toBe(2);
          expect(result.totalPages).toBe(1);
          expect(result.data.map((c) => c.id)).toEqual(['c2', 'c1']);
          expect(prisma.$queryRawUnsafe).toHaveBeenCalledTimes(2);

          const [rankSql, ...rankParams] = prisma.$queryRawUnsafe.mock.calls[0];
          const [countSql, ...countParams] =
            prisma.$queryRawUnsafe.mock.calls[1];

          expect(rankSql).toContain('MIN(CASE WHEN');
          expect(rankSql).toContain('IS NULL THEN 1 ELSE 0 END ASC');
          expect(rankSql).toContain('min_expires_at ASC');
          expect(rankSql).toContain('created_at DESC');
          expect(rankSql).toContain('cs.is_active = true');
          expect(rankSql).toContain('cs.is_free = true');
          expect(rankSql).toContain('$1');
          expect(rankParams.slice(-2)).toEqual([12, 0]);
          expect(countSql).toContain('COUNT(*)');
          expect(countParams.length).toBeGreaterThan(0);

          const findManyArg = prisma.course.findMany.mock.calls[0][0];
          expect(findManyArg.orderBy).toBeUndefined();
          expect(findManyArg.where).toEqual({ id: { in: ['c2', 'c1'] } });
        },
      );
    });

    it('should return empty result without calling findMany when no rows match', async () => {
      await withDatabaseUrl(
        'postgresql://user:pass@localhost:5432/app',
        async () => {
          prisma.$queryRawUnsafe
            .mockResolvedValueOnce([])
            .mockResolvedValueOnce([{ count: 0 }]);

          const result = await repository.findAll({
            page: 2,
            limit: 10,
            sortBy: CourseSortBy.EXPIRING_SOON,
            expiryStatus: 'active',
          });

          expect(result).toEqual({
            data: [],
            total: 0,
            page: 2,
            limit: 10,
            totalPages: 0,
          });
          expect(prisma.course.findMany).not.toHaveBeenCalled();
        },
      );
    });

    it('should escape LIKE wildcards and forward all filters on PostgreSQL', async () => {
      await withDatabaseUrl(
        'postgresql://user:pass@localhost:5432/app',
        async () => {
          prisma.$queryRawUnsafe
            .mockResolvedValueOnce([])
            .mockResolvedValueOnce([{ count: 0 }]);

          await repository.search({
            query: '100%_py\\',
            page: 2,
            limit: 5,
            categoryId: 'cat-1',
            providerId: 'prov-1',
            expiryStatus: 'expired',
            language: 'Non-English',
            timeRange: '24h',
            sortBy: CourseSortBy.EXPIRING_SOON,
          });

          const [rankSql, ...rankParams] = prisma.$queryRawUnsafe.mock.calls[0];
          expect(rankSql).toContain('ILIKE');
          expect(rankSql).toContain("ESCAPE '\\'");
          expect(rankSql).toContain('c.category_id =');
          expect(rankSql).toContain('cs.provider_id =');
          expect(rankSql).toContain('c.language !=');
          expect(rankSql).toContain('c.created_at >=');
          expect(rankParams).toContain('%100\\%\\_py\\\\%');
          expect(rankParams).toContain('cat-1');
          expect(rankParams).toContain('prov-1');
          expect(rankParams).toContain('English');
          expect(rankParams.slice(-2)).toEqual([5, 5]);
        },
      );
    });

    it('should generate SQLite-compatible CTE SQL with julianday, numeric booleans, LIKE, and matching param counts', async () => {
      await withDatabaseUrl('file:./memory-test.db', async () => {
        prisma.$queryRawUnsafe
          .mockResolvedValueOnce([{ id: 'soonest' }, { id: 'later' }])
          .mockResolvedValueOnce([{ count: 2 }]);
        prisma.course.findMany.mockResolvedValueOnce([
          { id: 'later', title: 'Later' },
          { id: 'soonest', title: 'Soonest' },
        ]);

        const activeResult = await repository.findAll({
          page: 1,
          limit: 10,
          sortBy: CourseSortBy.EXPIRING_SOON,
          expiryStatus: 'active',
          query: '50%_off',
          providerId: 'p1',
        });

        expect(activeResult.total).toBe(2);
        expect(activeResult.data.map((c) => c.id)).toEqual([
          'soonest',
          'later',
        ]);

        const [rankSql, ...rankParams] = prisma.$queryRawUnsafe.mock.calls[0];
        const [countSql, ...countParams] = prisma.$queryRawUnsafe.mock.calls[1];

        expect(rankSql).not.toContain('$1');
        expect(rankSql).not.toContain('ILIKE');
        expect(rankSql).toContain('julianday(cs.expires_at)');
        expect(rankSql).toContain('julianday(created_at) DESC');
        expect(rankSql).toContain('cs.is_active = 1');
        expect(rankSql).toContain('cs.is_free = 1');
        expect(rankSql).toContain("LIKE ? ESCAPE '\\'");
        expect(rankSql).toContain('cs.provider_id = ?');
        expect((rankSql.match(/\?/g) ?? []).length).toBe(rankParams.length);
        expect(rankParams).toContain('%50\\%\\_off%');
        expect(rankParams).toContain('p1');
        expect(rankParams.slice(-2)).toEqual([10, 0]);
        expect(typeof rankParams[1]).toBe('string');

        expect(countSql).toContain('SELECT COUNT(*) AS count');
        expect(countSql).not.toContain('::bigint');
        expect((countSql.match(/\?/g) ?? []).length).toBe(countParams.length);

        prisma.$queryRawUnsafe.mockClear();
        prisma.$queryRawUnsafe
          .mockResolvedValueOnce([])
          .mockResolvedValueOnce([{ count: 0 }]);

        await repository.findAll({
          page: 1,
          limit: 10,
          sortBy: CourseSortBy.EXPIRING_SOON,
          expiryStatus: 'all',
        });

        const [allSql, ...allParams] = prisma.$queryRawUnsafe.mock.calls[0];
        expect(allSql).toContain('MIN(CASE WHEN 1 = 1 THEN');
        expect(allSql).not.toContain('EXISTS (');
        expect((allSql.match(/\?/g) ?? []).length).toBe(allParams.length);

        prisma.$queryRawUnsafe.mockClear();
        prisma.$queryRawUnsafe
          .mockResolvedValueOnce([])
          .mockResolvedValueOnce([{ count: 0 }]);

        await repository.findAll({
          page: 1,
          limit: 10,
          sortBy: CourseSortBy.EXPIRING_SOON,
          expiryStatus: 'expired',
          providerId: 'p2',
        });

        const [expProvSql, ...expProvParams] =
          prisma.$queryRawUnsafe.mock.calls[0];
        expect(expProvSql).toContain('cs.provider_id = ? AND NOT (');
        expect(expProvSql).toContain('cs_f.provider_id = ? AND NOT (');
        expect((expProvSql.match(/\?/g) ?? []).length).toBe(
          expProvParams.length,
        );
      });
    });
  });
});
