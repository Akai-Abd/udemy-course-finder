import { Test, TestingModule } from '@nestjs/testing';
import Database from 'better-sqlite3';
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

    it('should sort expiring_soon correctly on SQLite with mixed timestamp formats, null-last ordering, and matching coupon scoping', async () => {
      await withDatabaseUrl('file:./memory-test.db', async () => {
        const db = new Database(':memory:');
        try {
          db.exec(`
            CREATE TABLE courses (
              id TEXT PRIMARY KEY,
              title TEXT NOT NULL,
              description TEXT,
              instructor TEXT,
              category_id TEXT,
              language TEXT NOT NULL,
              created_at TEXT NOT NULL
            );
            CREATE TABLE coupon_sources (
              id TEXT PRIMARY KEY,
              course_id TEXT NOT NULL,
              provider_id TEXT NOT NULL,
              is_active INTEGER NOT NULL,
              is_free INTEGER NOT NULL,
              expires_at TEXT
            );
          `);

          const now = Date.now();
          const isoInHours = (hours: number) =>
            new Date(now + hours * 3600_000).toISOString();
          const isoInHoursOffset = (hours: number) =>
            isoInHours(hours).replace('Z', '+00:00');

          const insertCourse = db.prepare(
            'INSERT INTO courses VALUES (?, ?, ?, ?, ?, ?, ?)',
          );
          insertCourse.run(
            'soonest',
            'Soonest Active',
            null,
            null,
            'cat-1',
            'English',
            '2026-07-01 00:00:00',
          );
          insertCourse.run(
            'later',
            'Later Active With Expired Earlier',
            null,
            null,
            'cat-1',
            'English',
            '2026-07-02 00:00:00',
          );
          insertCourse.run(
            'null-old',
            'No Expiry Older',
            null,
            null,
            'cat-1',
            'English',
            '2026-07-01 00:00:00',
          );
          insertCourse.run(
            'null-new',
            'No Expiry Newer',
            null,
            null,
            'cat-1',
            'English',
            '2026-07-10T00:00:00.000Z',
          );
          insertCourse.run(
            'expired-only',
            'Only Expired',
            null,
            null,
            'cat-1',
            'English',
            '2026-07-11 00:00:00',
          );
          insertCourse.run(
            'no-source',
            'No Coupon Sources',
            null,
            null,
            'cat-1',
            'English',
            '2026-07-12 00:00:00',
          );

          const insertSource = db.prepare(
            'INSERT INTO coupon_sources VALUES (?, ?, ?, ?, ?, ?)',
          );
          // soonest: active expires in 3h (offset format like dev.db)
          insertSource.run('s1', 'soonest', 'p1', 1, 1, isoInHoursOffset(3));
          // later: active expires in 10h, PLUS an inactive coupon expiring in 1h (must be ignored for active!)
          insertSource.run('s2', 'later', 'p1', 1, 1, isoInHours(10));
          insertSource.run('s3', 'later', 'p2', 0, 1, isoInHours(1));
          // later also has a paid coupon expiring in 2h (must be ignored for active!)
          insertSource.run('s4', 'later', 'p3', 1, 0, isoInHours(2));
          // null-old & null-new: active undated
          insertSource.run('s5', 'null-old', 'p1', 1, 1, null);
          insertSource.run('s6', 'null-new', 'p1', 1, 1, null);
          // expired-only: inactive and past expiry
          insertSource.run('s7', 'expired-only', 'p1', 1, 1, isoInHours(-2));

          prisma.$queryRawUnsafe.mockImplementation(
            (sql: string, ...params: unknown[]) => {
              const bound = params.map((p) =>
                p instanceof Date ? p.toISOString() : p,
              );
              return Promise.resolve(db.prepare(sql).all(...bound));
            },
          );
          prisma.course.findMany.mockImplementation((args: any) =>
            Promise.resolve(
              (args.where.id.in as string[]).map((id) => ({ id })),
            ),
          );

          // 1. active: dated soonest first, ignoring inactive/paid earlier coupons; undated last, newest first
          const activeResult = await repository.findAll({
            page: 1,
            limit: 10,
            sortBy: CourseSortBy.EXPIRING_SOON,
            expiryStatus: 'active',
          });
          expect(activeResult.total).toBe(4);
          expect(activeResult.data.map((c) => c.id)).toEqual([
            'soonest',
            'later',
            'null-new',
            'null-old',
          ]);

          // 2. all: includes zero-source course sorted last (tiebroken newest first with undated courses)
          const allResult = await repository.findAll({
            page: 1,
            limit: 10,
            sortBy: CourseSortBy.EXPIRING_SOON,
            expiryStatus: 'all',
          });
          expect(allResult.total).toBe(6);
          expect(allResult.data.map((c) => c.id)).toEqual([
            'expired-only',
            'later', // has p2 (1h) inactive source included on 'all'
            'soonest',
            'no-source',
            'null-new',
            'null-old',
          ]);

          // 3. providerId=p1 + active: ignores p2/p3 coupons
          const providerResult = await repository.findAll({
            page: 1,
            limit: 10,
            sortBy: CourseSortBy.EXPIRING_SOON,
            expiryStatus: 'active',
            providerId: 'p1',
          });
          expect(providerResult.total).toBe(4);
          expect(providerResult.data.map((c) => c.id)).toEqual([
            'soonest',
            'later',
            'null-new',
            'null-old',
          ]);

          // 4. providerId=p2 + expired: only matches 'later'
          const expiredProviderResult = await repository.findAll({
            page: 1,
            limit: 10,
            sortBy: CourseSortBy.EXPIRING_SOON,
            expiryStatus: 'expired',
            providerId: 'p2',
          });
          expect(expiredProviderResult.total).toBe(1);
          expect(expiredProviderResult.data.map((c) => c.id)).toEqual([
            'later',
          ]);
        } finally {
          db.close();
        }
      });
    });
  });
});
