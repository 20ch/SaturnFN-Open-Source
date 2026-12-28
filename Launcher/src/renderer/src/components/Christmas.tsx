import { memo, useEffect, useId, useRef, type CSSProperties } from 'react';

/* Christmas on the island: a string of lights pinned along the top of the window, snow falling behind the glass, and a
 * bonnet on the logo. Everything is drawn here (no pictures), switched off with « Décor de Noël » and outside the season. */

/** December, and the first week of January up to Epiphany. */
export function isChristmasSeason(date = new Date()) {
  return date.getMonth() === 11 || (date.getMonth() === 0 && date.getDate() <= 6);
}

const BULBS = ['holly', 'candle', 'pine', 'frost'] as const;
const SAGS = [30, 23, 34, 26, 31, 22, 33];
const SPACING = 31;
const PIN = 2;

type Bulb = { x: number; y: number; tilt: number; color: typeof BULBS[number]; delay: number; duration: number };

function stringOfLights(width: number) {
  const swags = Math.max(3, Math.round(width / 290));
  const span = width / swags;
  const wire: string[] = [];
  const bulbs: Bulb[] = [];
  for (let swag = 0; swag < swags; swag += 1) {
    const x0 = swag * span;
    const sag = SAGS[swag % SAGS.length];
    // A quadratic curve whose control point sits at twice the sag hangs exactly sag pixels at its middle.
    wire.push(`M${x0.toFixed(1)} ${PIN} Q${(x0 + span / 2).toFixed(1)} ${PIN + sag * 2} ${(x0 + span).toFixed(1)} ${PIN}`);
    const count = Math.max(4, Math.round(span / SPACING));
    for (let index = 0; index < count; index += 1) {
      const t = (index + .5) / count;
      const slope = sag * 4 * (1 - 2 * t) / span;
      const n = bulbs.length;
      bulbs.push({
        x: x0 + t * span,
        y: PIN + sag * 4 * t * (1 - t),
        // Bulbs hang mostly straight down, leaning a little with the wire.
        tilt: Math.atan(slope) * 180 / Math.PI * .4,
        color: BULBS[n % BULBS.length],
        delay: -((n * 1.37) % 4.6),
        duration: 3.2 + (n * .61) % 2.4,
      });
    }
  }
  return { wire: wire.join(' '), bulbs };
}

// Stretch one SVG between the window edges instead of rebuilding every bulb while dragging.
export const Garland = memo(function Garland() {
  const id = useId().replace(/:/g, '');
  const { wire, bulbs } = stringOfLights(1440);
  return <svg className="garland" width="100%" height="76" viewBox="0 0 1440 76" preserveAspectRatio="none" aria-hidden focusable="false">
    <defs>{BULBS.map(color => <radialGradient key={color} id={`${id}-${color}`}>
      <stop offset="0" stopColor={`var(--bulb-${color})`} stopOpacity=".7" />
      <stop offset=".45" stopColor={`var(--bulb-${color})`} stopOpacity=".2" />
      <stop offset="1" stopColor={`var(--bulb-${color})`} stopOpacity="0" />
    </radialGradient>)}</defs>
    <path className="garland-wire" d={wire} />
    {bulbs.map((bulb, index) => <g key={index} className="bulb" data-color={bulb.color}
      transform={`translate(${bulb.x.toFixed(1)} ${bulb.y.toFixed(1)}) rotate(${bulb.tilt.toFixed(1)})`}
      style={{ '--twinkle-delay': `${bulb.delay.toFixed(2)}s`, '--twinkle-duration': `${bulb.duration.toFixed(2)}s` } as CSSProperties}>
      <circle className="bulb-glow" cx="0" cy="8" r="15" fill={`url(#${id}-${bulb.color})`} />
      <rect className="bulb-cap" x="-2.1" y="-.6" width="4.2" height="3.6" rx=".9" />
      <path className="bulb-body" d="M0 2.6c2.5 0 3.7 2.4 3.7 5.1 0 3.2-1.8 5.9-3.7 5.9s-3.7-2.7-3.7-5.9c0-2.7 1.2-5.1 3.7-5.1Z" />
      <ellipse className="bulb-shine" cx="-1.2" cy="6.4" rx=".8" ry="1.7" />
    </g>)}
  </svg>;
});

type Flake = { x: number; y: number; size: number; fall: number; sway: number; phase: number; pace: number; alpha: number };

/** Snow drifting behind the glass. One soft sprite drawn at many sizes keeps it cheap; it stops while the window is in
 * the background and stays still for people who asked macOS to reduce motion. */
export function Snowfall({ fps }: { fps: 30 | 60 }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    const context = canvas?.getContext('2d');
    if (!canvas || !context) return;
    const still = window.matchMedia('(prefers-reduced-motion: reduce)');
    const sprite = document.createElement('canvas');
    sprite.width = sprite.height = 32;
    const paint = sprite.getContext('2d')!;
    const glow = paint.createRadialGradient(16, 16, 0, 16, 16, 16);
    glow.addColorStop(0, 'rgba(255,255,255,1)');
    glow.addColorStop(.45, 'rgba(240,248,255,.8)');
    glow.addColorStop(1, 'rgba(230,242,255,0)');
    paint.fillStyle = glow;
    paint.fillRect(0, 0, 32, 32);

    let width = 0;
    let height = 0;
    let flakes: Flake[] = [];
    let frame = 0;
    let last = 0;

    const flake = (anywhere: boolean): Flake => {
      const depth = Math.random();
      const near = depth > .9;
      return {
        x: Math.random() * width,
        y: anywhere ? Math.random() * height : -12,
        size: near ? 13 + Math.random() * 9 : 3.5 + depth * depth * 8,
        fall: 14 + depth * 46,
        sway: 6 + depth * 18,
        phase: Math.random() * Math.PI * 2,
        pace: .4 + Math.random() * .9,
        // The few nearest flakes are out of focus: big and faint.
        alpha: near ? .16 : .38 + depth * .5,
      };
    };
    const resize = () => {
      // CSS scales the soft sprites while dragging. Only reallocate on crossing a size bucket.
      const nextWidth = Math.ceil(canvas.clientWidth / 128) * 128;
      const nextHeight = Math.ceil(canvas.clientHeight / 96) * 96;
      if (!nextWidth || !nextHeight || (nextWidth === width && nextHeight === height)) return;
      for (const item of flakes) {
        item.x *= nextWidth / width;
        item.y *= nextHeight / height;
      }
      if (width !== nextWidth) canvas.width = nextWidth;
      if (height !== nextHeight) canvas.height = nextHeight;
      width = nextWidth;
      height = nextHeight;
      const wanted = Math.min(150, Math.round(width * height / 13000));
      if (flakes.length > wanted) flakes.length = wanted;
      while (flakes.length < wanted) flakes.push(flake(true));
      draw();
    };
    const draw = () => {
      context.clearRect(0, 0, width, height);
      for (const item of flakes) {
        context.globalAlpha = item.alpha;
        context.drawImage(sprite, item.x - item.size / 2, item.y - item.size / 2, item.size, item.size);
      }
      context.globalAlpha = 1;
    };
    const step = (now: number) => {
      frame = requestAnimationFrame(step);
      if (last && now - last < 1000 / fps - 3) return;
      const elapsed = last ? Math.min(.06, (now - last) / 1000) : 0;
      last = now;
      for (let index = 0; index < flakes.length; index += 1) {
        const item = flakes[index];
        item.phase += item.pace * elapsed;
        item.y += item.fall * elapsed;
        item.x += Math.sin(item.phase) * item.sway * elapsed;
        if (item.y > height + item.size) flakes[index] = flake(false);
        else if (item.x < -item.size) item.x = width + item.size;
        else if (item.x > width + item.size) item.x = -item.size;
      }
      draw();
    };
    const start = () => { if (!frame) { last = 0; frame = requestAnimationFrame(step); } };
    const stop = () => { cancelAnimationFrame(frame); frame = 0; };
    const sync = () => (document.hidden || !document.hasFocus() || still.matches ? stop() : start());

    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    resize();
    sync();
    window.addEventListener('focus', sync);
    window.addEventListener('blur', sync);
    document.addEventListener('visibilitychange', sync);
    still.addEventListener('change', sync);
    return () => {
      stop();
      observer.disconnect();
      window.removeEventListener('focus', sync);
      window.removeEventListener('blur', sync);
      document.removeEventListener('visibilitychange', sync);
      still.removeEventListener('change', sync);
    };
  }, [fps]);

  return <canvas ref={ref} className="snowfall" aria-hidden />;
}

/** A bonnet that sits on the corner of the SaturnFN logo. */
export function SantaHat({ className }: { className?: string }) {
  return <svg className={className} viewBox="0 0 40 34" aria-hidden focusable="false">
    <path className="hat-felt" d="M6.5 24.5C8 14.6 14.4 6.2 23.4 4.6c5.3-.9 9.4 2.2 10.9 7.6.5 1.7-.9 2.5-2 1.4-2.2-2.2-5.3-2.5-7.6-.4-2.8 2.6-3.6 6.9-3.8 11.3Z" />
    <path className="hat-fold" d="M23.7 5.2c4.3-.4 7.6 2.3 9 6.6-2.6-1.9-5.8-2.1-8.4-.3-1.1-2.1-1.3-4.2-.6-6.3Z" />
    <rect className="hat-fur" x="3.2" y="21.6" width="22.4" height="7.4" rx="3.7" transform="rotate(-8 14.4 25.3)" />
    <circle className="hat-pompom" cx="34.6" cy="15.2" r="3.7" />
  </svg>;
}
