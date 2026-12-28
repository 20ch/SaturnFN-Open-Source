import { expect, test } from 'vitest';
import { cn } from '@/lib/utils';

test('vitest resolves the renderer alias', () => {
  expect(cn('a', false && 'b', 'c')).toBe('a c');
});
