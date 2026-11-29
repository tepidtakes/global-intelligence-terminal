// Colours of the terminal's travel-advice steps, [light theme, dark theme]: the same values as the
// "Travel advice" map layer in src/map/layers.ts (npm run check:travel keeps the two identical).
// Lightness runs with strength in both themes, so the order reads without colour, and every
// swatch is shown next to its words.
export const STEP_COLORS: Record<string, [string, string]> = {
  all: ['#7f1710', '#ff7a63'], essential: ['#d9542e', '#d0603a'], caution: ['#f0b54a', '#8c6a1f'], normal: ['#cfe8d6', '#2f5a44'], raised: ['#c8312d', '#ff6a55'], lowered: ['#2a78d6', '#6fb3ff'], changed: ['#8a6fc4', '#b49ce6'], same: ['#ece6d8', '#3a3934'],
};
