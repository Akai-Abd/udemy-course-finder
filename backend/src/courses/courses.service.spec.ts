import { Test, TestingModule } from '@nestjs/testing';
import { NotFoundException } from '@nestjs/common';
import { CoursesService } from './courses.service';
import { CoursesRepository } from './courses.repository';
import { PrismaService } from '../prisma/prisma.service';
import { RedisCacheService } from '../common/cache/redis-cache.service';
import { EmbeddingsService } from '../embeddings/embeddings.service';

describe('CoursesService', () => {
  let service: CoursesService;
  let repository: jest.Mocked<Partial<CoursesRepository>>;
  let prisma: any;
  let cache: jest.Mocked<Partial<RedisCacheService>>;
  let embeddings: jest.Mocked<Partial<EmbeddingsService>>;

  beforeEach(async () => {
    repository = {
      findAll: jest.fn(),
      findById: jest.fn(),
      search: jest.fn(),
      countActive: jest.fn(),
      countExpiringSoon: jest.fn(),
    };

    prisma = {
      course: { count: jest.fn().mockResolvedValue(100) },
      favorite: { count: jest.fn().mockResolvedValue(5) },
      provider: { count: jest.fn().mockResolvedValue(9) },
    };

    cache = {
      get: jest.fn().mockResolvedValue(null),
      set: jest.fn().mockResolvedValue(undefined),
    };

    embeddings = {
      generate: jest.fn().mockResolvedValue([0.1, 0.2, 0.3]),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CoursesService,
        { provide: CoursesRepository, useValue: repository },
        { provide: PrismaService, useValue: prisma },
        { provide: RedisCacheService, useValue: cache },
        { provide: EmbeddingsService, useValue: embeddings },
      ],
    }).compile();

    service = module.get<CoursesService>(CoursesService);
  });

  describe('findAll', () => {
    it('should delegate to repository with correct params', async () => {
      const mockResult = {
        data: [],
        total: 0,
        page: 1,
        limit: 20,
        totalPages: 0,
      };
      repository.findAll!.mockResolvedValue(mockResult);

      const result = await service.findAll({ page: 2, limit: 10 });

      expect(repository.findAll).toHaveBeenCalledWith({
        page: 2,
        limit: 10,
        categoryId: undefined,
        providerId: undefined,
        sortBy: undefined,
        expiryStatus: undefined,
      });
      expect(result).toEqual(mockResult);
    });

    it('should use default pagination when not provided', async () => {
      const mockResult = {
        data: [],
        total: 0,
        page: 1,
        limit: 20,
        totalPages: 0,
      };
      repository.findAll!.mockResolvedValue(mockResult);

      await service.findAll({});

      expect(repository.findAll).toHaveBeenCalledWith(
        expect.objectContaining({ page: 1, limit: 20 }),
      );
    });
  });

  describe('findById', () => {
    it('should return a course when found', async () => {
      const mockCourse = { id: 'course-1', title: 'Test Course' };
      repository.findById!.mockResolvedValue(mockCourse as any);

      const result = await service.findById('course-1');
      expect(result).toMatchObject(mockCourse);
    });

    it('should throw NotFoundException when not found', async () => {
      repository.findById!.mockResolvedValue(null);

      await expect(service.findById('nonexistent')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('search', () => {
    it('should delegate to repository with correct params', async () => {
      const mockResult = {
        data: [],
        total: 0,
        page: 1,
        limit: 20,
        totalPages: 0,
      };
      repository.search!.mockResolvedValue(mockResult);

      await service.search({ query: 'python', page: 1 });

      expect(repository.search).toHaveBeenCalledWith(
        expect.objectContaining({ query: 'python', page: 1, limit: 20 }),
      );
    });
  });

  describe('getDashboardStats', () => {
    it('should return cached stats if available', async () => {
      const cached = { totalCourses: 50, activeCourses: 40 };
      cache.get!.mockResolvedValue(cached);

      const result = await service.getDashboardStats('user-1');
      expect(result).toEqual(cached);
      expect(repository.countActive).not.toHaveBeenCalled();
    });

    it('should compute and cache stats when not cached', async () => {
      cache.get!.mockResolvedValue(null);
      repository.countActive!.mockResolvedValue(80);
      repository.countExpiringSoon!.mockResolvedValue(5);

      const result = await service.getDashboardStats('user-1');

      expect(result).toEqual({
        totalCourses: 100,
        activeCourses: 80,
        expiringSoon: 5,
        totalFavorites: 5,
        activeSources: 9,
      });
      expect(cache.set).toHaveBeenCalledWith(
        'dashboard:stats:user-1',
        expect.any(Object),
        60,
      );
    });

    it('should use global favorite count when no userId', async () => {
      cache.get!.mockResolvedValue(null);
      repository.countActive!.mockResolvedValue(80);
      repository.countExpiringSoon!.mockResolvedValue(5);

      await service.getDashboardStats();

      expect(prisma.favorite.count).toHaveBeenCalledWith();
    });
  });

  describe('semanticSearch', () => {
    it('should not pass unused vector parameter to the count query', async () => {
      prisma.$queryRawUnsafe = jest
        .fn()
        .mockResolvedValueOnce([{ course_id: 'c1', similarity: 0.9 }])
        .mockResolvedValueOnce([{ count: BigInt(1) }]);
      prisma.course.findMany = jest.fn().mockResolvedValue([
        { id: 'c1', title: 'Vector Course', couponSources: [] },
      ]);

      const result = await service.semanticSearch({
        query: 'machine learning',
        page: 1,
        limit: 10,
      });

      expect(result.total).toBe(1);
      expect(result.data).toHaveLength(1);
      const similarityCall = prisma.$queryRawUnsafe.mock.calls[0];
      const countCall = prisma.$queryRawUnsafe.mock.calls[1];
      expect(similarityCall[0]).toContain('c.language =');
      expect(similarityCall[0]).toContain('cs.is_active = true');
      expect(countCall[0]).toContain('c.language =');
      expect(countCall[0]).not.toContain('<=>');
      // Count call has only filter params (no vector param)
      expect(countCall.slice(1)).not.toContain('[0.1,0.2,0.3]');
    });

    it('should forward category, provider, language, expiryStatus, and timeRange filters to SQL', async () => {
      prisma.$queryRawUnsafe = jest
        .fn()
        .mockResolvedValueOnce([{ course_id: 'c1', similarity: 0.88 }])
        .mockResolvedValueOnce([{ count: BigInt(1) }]);
      prisma.course.findMany = jest.fn().mockResolvedValue([
        { id: 'c1', title: 'Filtered Course', couponSources: [] },
      ]);

      await service.semanticSearch({
        query: 'docker',
        page: 2,
        limit: 5,
        categoryId: 'cat-1',
        providerId: 'prov-1',
        language: 'Non-English',
        expiryStatus: 'expired',
        timeRange: '24h',
      });

      const [simSql, ...simParams] = prisma.$queryRawUnsafe.mock.calls[0];
      const [cntSql, ...cntParams] = prisma.$queryRawUnsafe.mock.calls[1];

      expect(simSql).toContain('c.category_id =');
      expect(simSql).toContain('cs.provider_id =');
      expect(simSql).toContain('c.language !=');
      expect(simSql).toContain('AND NOT (');
      expect(simSql).toContain('c.created_at >=');
      expect(simParams).toContain('cat-1');
      expect(simParams).toContain('prov-1');
      expect(simParams).toContain('English');
      // LIMIT 5 OFFSET 5
      expect(simParams.slice(-2)).toEqual([5, 5]);

      expect(cntSql).toContain('c.category_id =');
      expect(cntSql).toContain('cs.provider_id =');
      expect(cntSql).toContain('c.language !=');
      expect(cntSql).toContain('AND NOT (');
      expect(cntSql).toContain('c.created_at >=');
      expect(cntParams).toContain('cat-1');
      expect(cntParams).toContain('prov-1');
      expect(cntParams).toContain('English');
    });
  });

  describe('exportCourses', () => {
    it('should neutralize CSV formula characters and sanitize export type', async () => {
      repository.findAll!.mockResolvedValue({
        data: [
          {
            id: 'c1',
            title: '=cmd|"/C calc"!A0',
            udemyUrl: 'https://udemy.com/course/test',
            instructor: '+Evil',
            createdAt: new Date('2026-01-01T00:00:00.000Z'),
            couponSources: [],
          } as any,
        ],
        total: 1,
        page: 1,
        limit: 1000,
        totalPages: 1,
      });

      const result = await service.exportCourses(
        'csv',
        'bad"\r\nX:1' as any,
      );

      expect(result.filename).toMatch(/^udemy-courses-all-\d+\.csv$/);
      expect(result.data).toContain(`"'=cmd|""/C calc""!A0"`);
      expect(result.data).toContain(`"'+Evil"`);
    });
  });

  describe('reportExpired', () => {
    it('should throw NotFoundException when course does not exist', async () => {
      prisma.course.findUnique = jest.fn().mockResolvedValue(null);

      await expect(
        service.reportExpired('missing', 'ADMIN', 'u1'),
      ).rejects.toThrow(NotFoundException);
    });

    it('should disable matching coupon source only when reporter is ADMIN', async () => {
      prisma.course.findUnique = jest
        .fn()
        .mockResolvedValue({ id: 'c1', title: 'Test Course' });
      prisma.couponSource = { updateMany: jest.fn().mockResolvedValue({}) };

      const result = await service.reportExpired('c1', 'ADMIN', 'u1', 'p1');

      expect(result.success).toBe(true);
      expect(prisma.couponSource.updateMany).toHaveBeenCalledWith({
        where: { courseId: 'c1', providerId: 'p1' },
        data: { isActive: false },
      });
    });

    it('should notify admins instead of deactivating immediately for regular users', async () => {
      prisma.course.findUnique = jest
        .fn()
        .mockResolvedValue({ id: 'c1', title: 'Test Course' });
      prisma.couponSource = { updateMany: jest.fn() };
      prisma.user = {
        findMany: jest.fn().mockResolvedValue([{ id: 'admin-1' }]),
      };
      prisma.notification = { createMany: jest.fn().mockResolvedValue({}) };

      const result = await service.reportExpired('c1', 'USER', 'u1', 'p1');

      expect(result.message).toContain('admin review');
      expect(prisma.couponSource.updateMany).not.toHaveBeenCalled();
      expect(prisma.notification.createMany).toHaveBeenCalled();
    });
  });
});
