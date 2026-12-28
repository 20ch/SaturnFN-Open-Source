import { expect, test } from 'vitest';
import { formatBytes, formatDate, formatDuration, formatEta, formatNumber, formatSpeed } from '@shared/format';

test('sizes, speeds and durations read naturally in French', () => {
  expect(formatBytes(51971424291)).toBe('52 Go');
  expect(formatBytes(1536000)).toBe('1,5 Mo');
  expect(formatBytes(999)).toBe('999 o');
  expect(formatSpeed(1_500_000)).toBe('1,5 Mo/s');
  expect(formatDuration(30)).toBe('< 1 min');
  expect(formatDuration(3725)).toBe('1 h 2 min');
  expect(formatDuration(7200)).toBe('2 h');
  expect(formatEta(null)).toBe('—');
  expect(formatEta(190)).toBe('environ 3 min');
});

test('English sizes, speeds, estimates, counts and dates use English conventions', () => {
  expect(formatBytes(51971424291, 'en')).toBe('52 GB');
  expect(formatBytes(1536000, 'en')).toBe('1.5 MB');
  expect(formatBytes(999, 'en')).toBe('999 B');
  expect(formatSpeed(1_500_000, 'en')).toBe('1.5 MB/s');
  expect(formatEta(190, 'en')).toBe('about 3 min');
  expect(formatEta(3720, 'en')).toBe('about 1 h 2 min');
  expect(formatEta(null, 'en')).toBe('—');
  expect(formatNumber(13500, 'en')).toBe('13,500');
  expect(formatNumber(13500, 'fr')).toBe('13\u202f500');
  expect(formatDate('2026-02-16T12:30:00Z', 'en')).toContain('Feb');
  expect(formatDate('2026-02-16T12:30:00Z', 'fr')).toContain('févr.');
  expect(formatDate('invalid', 'en')).toBe('—');
});
