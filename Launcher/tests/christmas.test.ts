import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Garland, isChristmasSeason } from '../src/renderer/src/components/Christmas';

describe('Christmas decoration', () => {
  it('is in season from 1 December to Epiphany', () => {
    expect(isChristmasSeason(new Date(2026, 10, 30, 23, 59))).toBe(false);
    expect(isChristmasSeason(new Date(2026, 11, 1, 0, 0))).toBe(true);
    expect(isChristmasSeason(new Date(2026, 11, 25, 12, 0))).toBe(true);
    expect(isChristmasSeason(new Date(2027, 0, 6, 23, 59))).toBe(true);
    expect(isChristmasSeason(new Date(2027, 0, 7, 0, 0))).toBe(false);
    expect(isChristmasSeason(new Date(2027, 6, 14))).toBe(false);
  });

  it('hangs a string of every bulb colour across the window, hidden from assistive technology', () => {
    const html = renderToStaticMarkup(createElement(Garland));
    expect(html).toContain('class="garland"');
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain('class="garland-wire"');
    for (const color of ['holly', 'candle', 'pine', 'frost']) expect(html).toContain(`data-color="${color}"`);
    expect((html.match(/class="bulb"/g) ?? []).length).toBeGreaterThan(20);
  });
});
