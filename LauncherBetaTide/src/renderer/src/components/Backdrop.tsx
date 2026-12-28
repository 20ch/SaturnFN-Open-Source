import { cx } from '../ui';

/* Liner tints the whole window with the artwork you are looking at. Here each page has its own season picture,
 * blurred into a wash, and switching page cross-fades from one water colour to the next. */
export type Scene = 'ocean' | 'sunset' | 'chapter' | 'saturn';

const SOURCES: Record<Scene, string> = {
  ocean: './assets/ocean.png',
  sunset: './assets/season-world.jpg',
  chapter: './assets/chapter-2-icon.webp',
  saturn: './assets/saturn-logo.png',
};

export function Backdrop({ scene }: { scene: Scene }) {
  return <div className="backdrop" aria-hidden>
    {(Object.keys(SOURCES) as Scene[]).map(key => <div key={key} data-scene={key} className={cx('backdrop-layer', key === scene && 'is-on')}
      style={{ backgroundImage: `url(${SOURCES[key]})` }} />)}
    <div className="backdrop-shade" />
  </div>;
}
