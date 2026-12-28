import { loadFont } from "@remotion/fonts";
import { Easing, staticFile } from "remotion";

// Local fonts make preview and export independent of network access.
// loadFont holds rendering itself. Do not await it before registerRoot: the
// renderer supplies staticFile's base URL only after root registration.
// Code that measures text waits on fontsReady: each face only joins
// document.fonts once it has loaded.
export const fontsReady = Promise.all([
  loadFont({
    family: "Geist",
    url: staticFile("fonts/Geist.woff2"),
    weight: "100 900",
  }),
  loadFont({
    family: "Sofia",
    url: staticFile("fonts/SofiaSansCondensed.woff2"),
    weight: "100 900",
  }),
]);

export const ease = Easing.bezier(0.16, 1, 0.3, 1);
export const clamp = {
  extrapolateLeft: "clamp",
  extrapolateRight: "clamp",
} as const;
export const palette = {
  ink: "#050914",
  white: "#eff5ff",
  cyan: "#77e8ff",
  blue: "#208aff",
  violet: "#7557ff",
};
