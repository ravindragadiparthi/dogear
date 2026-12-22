// Renders the Dogear icon (a page with its top corner folded down) to app/icons/.
// Run by hand after changing the artwork; the PNGs are committed.
import { chromium } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const out = fileURLToPath(new URL('../app/icons/', import.meta.url));
const INK = '#1D2B4F';
const PAGE = '#FBFCFE';
const MARIGOLD = '#F2B705';
const CREASE = '#D79E00';

// `height` is the page height on a 512 canvas. The field is always full-bleed and square:
// iOS and Android apply their own corner masks.
function svg(height) {
  const h = height;
  const w = Math.round(h * 0.77);
  const x = (512 - w) / 2;
  const y = (512 - h) / 2;
  const r = x + w;
  const bottom = y + h;

  // The crease runs from A on the top edge to B on the right edge. It is steeper than
  // 45 degrees, so the flap lands tilted, like a corner turned down by hand.
  const a = w * 0.56;
  const b = w * 0.68;
  const A = [r - a, y];
  const B = [r, y + b];
  // The flap tip is the page corner mirrored in the crease.
  const k = (a * a) / (a * a + b * b);
  const T = [r - 2 * a + 2 * a * k, y + 2 * b * k];

  const pt = ([px, py]) => `${+px.toFixed(1)} ${+py.toFixed(1)}`;
  const toward = (from, to, t) => [from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t];
  const flap = `M${pt(A)}L${pt(T)}L${pt(B)}Z`;
  const drop = w * 0.045;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
  <rect width="512" height="512" fill="${INK}"/>
  <path fill="${PAGE}" d="M${x} ${y}H${pt(A).split(' ')[0]}L${pt(B)}V${bottom}H${x}Z"/>
  <path fill="${INK}" fill-opacity=".18" d="${flap}" transform="translate(${(-drop).toFixed(1)} ${drop.toFixed(1)})"/>
  <path fill="${MARIGOLD}" d="${flap}"/>
  <path fill="${CREASE}" d="M${pt(A)}L${pt(B)}L${pt(toward(B, T, 0.2))}L${pt(toward(A, T, 0.2))}Z"/>
</svg>
`;
}

const STANDARD = 368;
const MASKABLE = 316; // every corner stays inside the central 80% safe circle
const renders = [
  ['icon-192.png', 192, STANDARD],
  ['icon-512.png', 512, STANDARD],
  ['maskable-512.png', 512, MASKABLE],
  ['apple-touch-icon.png', 180, STANDARD],
];

await mkdir(out, { recursive: true });
await writeFile(`${out}icon.svg`, svg(STANDARD));
const browser = await chromium.launch();
try {
  for (const [name, size, height] of renders) {
    const page = await browser.newPage({ viewport: { width: size, height: size }, deviceScaleFactor: 1 });
    const art = svg(height).replace('width="512" height="512"', `width="${size}" height="${size}"`);
    await page.setContent(`<style>html,body{margin:0}svg{display:block}</style>${art}`);
    await page.screenshot({ path: `${out}${name}` }); // opaque: no alpha channel
    await page.close();
  }
} finally {
  await browser.close();
}
console.log(`icons written to ${out}`);
