import { cx } from '../ui';

// A small gradient palette per page avoids resampling and blurring full-size images on every window resize.
const scenes = ['ocean', 'sunset', 'arena', 'chapter', 'saturn'] as const;
export type Scene = typeof scenes[number];

export function Backdrop({ scene }: { scene: Scene }) {
  return <div className="backdrop" aria-hidden>
    {scenes.map(key => <div key={key} data-scene={key} className={cx('backdrop-layer', key === scene && 'is-on')} />)}
    <div className="backdrop-shade" />
  </div>;
}
