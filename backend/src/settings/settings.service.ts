import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

const PROXY_CREDENTIAL_PATTERN = /^([a-z][a-z0-9+.-]*:\/\/)([^:@/\s]+):([^@/\s]+)@(.+)$/i;

function maskProxyLine(line: string): string {
  const trimmed = line.trim();
  if (!trimmed) return trimmed;
  return trimmed.replace(PROXY_CREDENTIAL_PATTERN, '$1***:***@$4');
}

function getProxyHostKey(line: string): string | null {
  const trimmed = line.trim();
  const match = trimmed.match(PROXY_CREDENTIAL_PATTERN);
  if (!match) return null;
  return `${match[1].toLowerCase()}${match[4]}`;
}

@Injectable()
export class SettingsService {
  constructor(private readonly prisma: PrismaService) {}

  async getSetting(key: string): Promise<string> {
    const setting = await this.prisma.setting.findUnique({
      where: { key },
    });
    const rawValue = setting ? setting.value : '';
    if (key === 'proxies' && rawValue) {
      return rawValue.split('\n').map(maskProxyLine).join('\n');
    }
    return rawValue;
  }

  async updateSetting(key: string, value: string): Promise<string> {
    let valueToStore = value;

    if (key === 'proxies') {
      const existing = await this.prisma.setting.findUnique({
        where: { key },
      });
      const existingCreds = new Map<string, string>();
      if (existing?.value) {
        for (const line of existing.value.split('\n')) {
          const hostKey = getProxyHostKey(line);
          if (hostKey && !line.includes('://***:***@')) {
            existingCreds.set(hostKey, line.trim());
          }
        }
      }

      valueToStore = value
        .split('\n')
        .map((line) => {
          const trimmed = line.trim();
          if (trimmed.includes('://***:***@')) {
            const hostKey = getProxyHostKey(trimmed);
            if (hostKey && existingCreds.has(hostKey)) {
              return existingCreds.get(hostKey)!;
            }
          }
          return trimmed;
        })
        .join('\n');
    }

    const setting = await this.prisma.setting.upsert({
      where: { key },
      update: { value: valueToStore },
      create: { key, value: valueToStore },
    });

    if (key === 'proxies' && setting.value) {
      return setting.value.split('\n').map(maskProxyLine).join('\n');
    }
    return setting.value;
  }
}
