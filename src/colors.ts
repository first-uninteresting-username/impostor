/** Suggested avatar colors. Any "#rrggbb" works. */
export const PALETTE: readonly (readonly [hex: string, name: string])[] = [
  ["#c62828", "czerwony"], ["#ef6c00", "pomarańczowy"], ["#fbc02d", "żółty"], ["#2e7d32", "zielony"], ["#00838f", "turkusowy"],
  ["#1565c0", "niebieski"], ["#6a1b9a", "fioletowy"], ["#d81b60", "różowy"], ["#5d4037", "brązowy"], ["#546e7a", "szary"],
  ["#ff8a80", "łososiowy"], ["#ffcc80", "brzoskwiniowy"], ["#c0ca33", "limonkowy"], ["#69f0ae", "miętowy"], ["#4dd0e1", "błękitny"],
  ["#304ffe", "kobaltowy"], ["#b39ddb", "lawendowy"], ["#f48fb1", "pudrowy róż"], ["#212121", "czarny"], ["#fafafa", "biały"],
];

/** Accepts "#A1B2C3", "a1b2c3" and "#abc"; returns "#rrggbb", or null. */
export function parseHex(input: unknown): string | null {
  const hex = typeof input === "string" ? /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(input.trim())?.[1]?.toLowerCase() : undefined;
  if (!hex) return null;
  return `#${hex.length === 3 ? [...hex].map((c) => c + c).join("") : hex}`;
}

/** Black or white, whichever has more contrast (WCAG) on this background. */
export function textOn(hex: string) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? "#000" : "#fff";
}
