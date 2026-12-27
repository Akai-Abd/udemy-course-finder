import { ServiceUnavailableException } from '@nestjs/common';
import { HealthController } from './health.controller';

describe('HealthController', () => {
  it('should return ok when database ping succeeds', async () => {
    const prisma = { $queryRaw: jest.fn().mockResolvedValue([{ '?column?': 1 }]) };
    const controller = new HealthController(prisma as any);

    const result = await controller.check();
    expect(result.status).toBe('ok');
    expect(result.database).toBe('connected');
    expect(prisma.$queryRaw).toHaveBeenCalled();
  });

  it('should throw ServiceUnavailableException when database ping fails', async () => {
    const prisma = { $queryRaw: jest.fn().mockRejectedValue(new Error('db down')) };
    const controller = new HealthController(prisma as any);

    await expect(controller.check()).rejects.toThrow(
      ServiceUnavailableException,
    );
  });
});
