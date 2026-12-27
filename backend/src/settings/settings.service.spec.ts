import { BadRequestException } from '@nestjs/common';
import { SettingsService } from './settings.service';
import { SettingsController } from './settings.controller';

describe('SettingsService & SettingsController', () => {
  let prisma: any;
  let service: SettingsService;
  let controller: SettingsController;

  beforeEach(() => {
    prisma = {
      setting: {
        findUnique: jest.fn(),
        upsert: jest.fn().mockImplementation(({ create }) =>
          Promise.resolve({ value: create.value }),
        ),
      },
    };
    service = new SettingsService(prisma);
    controller = new SettingsController(service);
  });

  it('should mask proxy credentials on read', async () => {
    prisma.setting.findUnique.mockResolvedValue({
      value:
        'http://alice:supersecret@proxy.example.com:8080\nsocks5://open.example.com:1080',
    });

    const result = await service.getSetting('proxies');
    expect(result).toContain('http://***:***@proxy.example.com:8080');
    expect(result).not.toContain('supersecret');
    expect(result).toContain('socks5://open.example.com:1080');
  });

  it('should preserve stored proxy credentials when saving masked lines', async () => {
    prisma.setting.findUnique.mockResolvedValue({
      value: 'http://alice:supersecret@proxy.example.com:8080',
    });

    await service.updateSetting(
      'proxies',
      'http://***:***@proxy.example.com:8080\nsocks5://new.example.com:1080',
    );

    const saved = prisma.setting.upsert.mock.calls[0][0].update.value;
    expect(saved).toContain('http://alice:supersecret@proxy.example.com:8080');
    expect(saved).toContain('socks5://new.example.com:1080');
  });

  it('should reject non-allowlisted setting keys', async () => {
    await expect(
      controller.getSetting('ADMIN', 'arbitrary_key'),
    ).rejects.toThrow(BadRequestException);
    await expect(
      controller.updateSetting('ADMIN', 'arbitrary_key', { value: 'x' }),
    ).rejects.toThrow(BadRequestException);
  });
});
