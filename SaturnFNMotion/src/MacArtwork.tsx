import { useId } from "react";

// A studio-lit laptop, drawn as SVG. The screen is original vector artwork.
export const MacArtwork = () => {
  const id = useId().replace(/:/g, "");
  return (
    <svg width="100%" height="100%" viewBox="0 0 960 520" fill="none">
      <defs>
        <linearGradient
          id={`${id}-metal`}
          x1="125"
          y1="30"
          x2="829"
          y2="446"
          gradientUnits="userSpaceOnUse"
        >
          <stop stopColor="#d8dbe0" />
          <stop offset=".3" stopColor="#bfc3cb" />
          <stop offset=".62" stopColor="#f0f1f4" />
          <stop offset="1" stopColor="#a7adb6" />
        </linearGradient>
        <linearGradient
          id={`${id}-base`}
          x1="480"
          y1="452"
          x2="480"
          y2="490"
          gradientUnits="userSpaceOnUse"
        >
          <stop stopColor="#edf0f3" />
          <stop offset=".32" stopColor="#b5bbc5" />
          <stop offset=".72" stopColor="#d0d4dc" />
          <stop offset="1" stopColor="#9bA2ad" />
        </linearGradient>
        <linearGradient
          id={`${id}-wallpaper`}
          x1="220"
          y1="10"
          x2="720"
          y2="445"
          gradientUnits="userSpaceOnUse"
        >
          <stop stopColor="#dff4ff" />
          <stop offset=".4" stopColor="#b9d8ff" />
          <stop offset=".72" stopColor="#b2b0ee" />
          <stop offset="1" stopColor="#e6dafa" />
        </linearGradient>
        <radialGradient id={`${id}-sphere`} cx="72%" cy="25%" r="100%">
          <stop stopColor="#c9f5ff" />
          <stop offset=".3" stopColor="#54baff" />
          <stop offset=".7" stopColor="#5272df" />
          <stop offset="1" stopColor="#6760ba" />
        </radialGradient>
        <linearGradient id={`${id}-orbit`}>
          <stop stopColor="#a7e7ff" />
          <stop offset=".45" stopColor="#7a94ef" />
          <stop offset="1" stopColor="#7862d1" />
        </linearGradient>
        <clipPath id={`${id}-screen`}>
          <rect x="142" y="42" width="676" height="390" rx="12" />
        </clipPath>
        <radialGradient id={`${id}-shadow`}>
          <stop stopColor="#273451" stopOpacity=".19" />
          <stop offset="1" stopColor="#273451" stopOpacity="0" />
        </radialGradient>
      </defs>
      <ellipse cx="480" cy="492" rx="443" ry="26" fill={`url(#${id}-shadow)`} />
      <rect
        x="122"
        y="20"
        width="716"
        height="438"
        rx="25"
        fill={`url(#${id}-metal)`}
        stroke="#a6acb5"
        strokeWidth="1.2"
      />
      <rect x="127" y="25" width="706" height="428" rx="21" fill="#181a20" />
      <g clipPath={`url(#${id}-screen)`}>
        <rect
          x="142"
          y="42"
          width="676"
          height="390"
          fill={`url(#${id}-wallpaper)`}
        />
        <ellipse
          cx="725"
          cy="412"
          rx="225"
          ry="274"
          fill="#a5b9ed"
          opacity=".4"
          transform="rotate(36 725 412)"
        />
        <ellipse
          cx="243"
          cy="61"
          rx="239"
          ry="175"
          fill="#eef9ff"
          opacity=".35"
          transform="rotate(-27 243 61)"
        />
        <ellipse
          cx="480"
          cy="234"
          rx="120"
          ry="41"
          stroke={`url(#${id}-orbit)`}
          strokeWidth="10"
          transform="rotate(-25 480 234)"
        />
        <circle cx="480" cy="234" r="72" fill={`url(#${id}-sphere)`} />
        <path
          d="M360 234A120 41 0 0 0 600 234"
          stroke={`url(#${id}-orbit)`}
          strokeWidth="10"
          transform="rotate(-25 480 234)"
        />
        <path
          d="M442 42h76v7a8 8 0 0 1-8 8h-60a8 8 0 0 1-8-8Z"
          fill="#181a20"
        />
        <circle cx="480" cy="48" r="2.3" fill="#313a4b" />
      </g>
      <path
        d="M25 456h910l-55 31a47 47 0 0 1-22 5H102a47 47 0 0 1-22-5Z"
        fill={`url(#${id}-base)`}
        stroke="#b2b7c0"
        strokeWidth=".8"
      />
      <path d="M25 456h910" stroke="#f9fafb" strokeWidth="2" />
      <path d="M410 456h140l-6 7H416Z" fill="#9ca4b0" opacity=".6" />
      <path d="M108 488h744" stroke="#8b939f" strokeWidth="1" opacity=".45" />
    </svg>
  );
};
