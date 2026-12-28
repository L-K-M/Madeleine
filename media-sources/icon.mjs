// Draws the icon: a madeleine, the shell-shaped cake. Run `node media-sources/icon.mjs` to write icons/madeleine.svg.
import { writeFileSync } from 'node:fs';

const f = (n) => Number(n.toFixed(2));
const [cx, top, bottom] = [24, 3.5, 42];
// The ribs spread from a point above the narrow end. Each ends in a bump on the wide side.
const origin = [cx, -5];
const bumps = 5;
const spread = 0.86;
const at = (angle, radius) => [f(origin[0] + Math.sin(angle) * radius), f(origin[1] + Math.cos(angle) * radius)];
const radius = bottom - origin[1];
const edge = Array.from({ length: bumps + 1 }, (_, i) => -spread / 2 + (spread * i) / bumps).map((a) => a * 1.02);
const rim = edge.map((a) => at(a, radius - 3.2 + Math.cos(a) * 1.2));
const [right, left] = [rim.at(-1), rim[0]];

let body = `M${cx - 5.5} ${top + 3.5}`;
body += `C${cx - 13} ${top + 9} ${f(left[0] - 3.2)} ${f(left[1] - 15)} ${left[0]} ${left[1]}`;
for (let i = 1; i < rim.length; i++) {
  const r = f(Math.hypot(rim[i][0] - rim[i - 1][0], rim[i][1] - rim[i - 1][1]) / 1.72);
  body += `A${r} ${r} 0 0 0 ${rim[i][0]} ${rim[i][1]}`;
}
body += `C${f(right[0] + 3.2)} ${f(right[1] - 15)} ${cx + 13} ${top + 9} ${cx + 5.5} ${top + 3.5}`;
body += `Q${cx} ${top - 1.5} ${cx - 5.5} ${top + 3.5}Z`;
const ribs = edge.slice(1, -1).map((a) => {
  const [x2, y2] = at(a, radius - 6);
  const [x1, y1] = [f(cx + (x2 - cx) * 0.52), f(17 + Math.abs(x2 - cx) * 0.12)];
  return `M${x1} ${y1}L${x2} ${y2}`;
}).join('');

// Without a width and height, Firefox squeezes the picture when it is drawn on a canvas.
writeFileSync(new URL('../icons/madeleine.svg', import.meta.url), `<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 48 48">
  <path d="${body}" fill="#e9a63f" stroke="#8f5312" stroke-width="2.6" stroke-linejoin="round"/>
  <path d="${ribs}" fill="none" stroke="#b06c1e" stroke-width="2.6" stroke-linecap="round"/>
</svg>
`);
