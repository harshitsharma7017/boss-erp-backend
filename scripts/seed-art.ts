/**
 * Writes the 12 demo images in seed-media/ (dark gym scenes in the obsidian and champagne-gold
 * mood board style). Drawn, not photographed, so no stock licence is involved.
 * Run `npx tsx scripts/seed-art.ts` after editing, then re-seed.
 */
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const W = 1080;
const H = 1350;
const HORIZON = 860;

const defs = (spotX: number) => `
<defs>
  <linearGradient id="wall" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="#1e1a15"/><stop offset="1" stop-color="#0f0d0b"/>
  </linearGradient>
  <linearGradient id="floor" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="#17130f"/><stop offset="1" stop-color="#0e0c0a"/>
  </linearGradient>
  <radialGradient id="spot" cx="${spotX}" cy="0.08" r="0.8">
    <stop offset="0" stop-color="#f1d8a6" stop-opacity="0.55"/>
    <stop offset="0.3" stop-color="#c49a5c" stop-opacity="0.2"/>
    <stop offset="1" stop-color="#000" stop-opacity="0"/>
  </radialGradient>
  <linearGradient id="metal" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="#5c4f3e"/><stop offset="0.45" stop-color="#2a241d"/><stop offset="1" stop-color="#0c0a09"/>
  </linearGradient>
  <linearGradient id="gold" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0" stop-color="#f3dcb0"/><stop offset="0.5" stop-color="#d4b88c"/><stop offset="1" stop-color="#8f6a35"/>
  </linearGradient>
  <linearGradient id="fade" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0.55" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#0b0a09" stop-opacity="0.5"/>
  </linearGradient>
  <filter id="glow" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="22"/></filter>
  <filter id="soft"><feGaussianBlur stdDeviation="6"/></filter>
</defs>`;

/** Wall, floor with perspective lines, ceiling light strips and their floor reflections. */
function room(spotX: number, lights: number[]): string {
  const vx = W * spotX;
  const lines = Array.from({ length: 13 }, (_, i) => {
    const x = -600 + i * 190;
    return `<line x1="${vx}" y1="${HORIZON - 40}" x2="${x}" y2="${H}" stroke="#d4b88c" stroke-opacity="0.07" stroke-width="2"/>`;
  }).join('');
  const rows = [0, 1, 2, 3, 4]
    .map((i) => {
      const y = HORIZON + 24 * (i + 1) ** 1.6;
      return `<line x1="0" y1="${y}" x2="${W}" y2="${y}" stroke="#d4b88c" stroke-opacity="0.05" stroke-width="2"/>`;
    })
    .join('');
  const strips = lights
    .map(
      (x) => `
    <rect x="${x - 90}" y="70" width="180" height="16" rx="8" fill="#f6e3bd" filter="url(#glow)" opacity="0.9"/>
    <rect x="${x - 80}" y="72" width="160" height="10" rx="5" fill="#fff4dc"/>
    <ellipse cx="${x}" cy="${HORIZON + 210}" rx="120" ry="18" fill="#e9cf9f" opacity="0.12" filter="url(#soft)"/>`,
    )
    .join('');
  return `
  <rect width="${W}" height="${HORIZON}" fill="url(#wall)"/>
  <rect y="${HORIZON}" width="${W}" height="${H - HORIZON}" fill="url(#floor)"/>
  <rect width="${W}" height="${H}" fill="url(#spot)"/>
  ${lines}${rows}
  <line x1="0" y1="${HORIZON}" x2="${W}" y2="${HORIZON}" stroke="#d4b88c" stroke-opacity="0.18" stroke-width="2"/>
  ${strips}`;
}

const rim = 'stroke="url(#gold)" stroke-opacity="0.75" stroke-width="3"';

function dumbbell(x: number, y: number, s = 1): string {
  return `<g transform="translate(${x} ${y}) scale(${s})">
    <rect x="-70" y="-7" width="140" height="14" rx="7" fill="#2b261f" ${rim}/>
    <rect x="-112" y="-42" width="46" height="84" rx="12" fill="url(#metal)" ${rim}/>
    <rect x="66" y="-42" width="46" height="84" rx="12" fill="url(#metal)" ${rim}/>
  </g>`;
}

function plate(cx: number, cy: number, r: number): string {
  return `<g>
    <circle cx="${cx}" cy="${cy}" r="${r}" fill="url(#metal)" ${rim}/>
    <circle cx="${cx}" cy="${cy}" r="${r * 0.72}" fill="none" stroke="#d4b88c" stroke-opacity="0.22" stroke-width="3"/>
    <circle cx="${cx}" cy="${cy}" r="${r * 0.16}" fill="#0b0a09" ${rim}/>
  </g>`;
}

function barbell(y: number, x1: number, x2: number, r: number): string {
  return `<rect x="${x1 - 60}" y="${y - 8}" width="${x2 - x1 + 120}" height="16" rx="8" fill="#3a332a" ${rim}/>
    ${plate(x1, y, r)}${plate(x1 + r * 0.42, y, r * 0.82)}
    ${plate(x2, y, r)}${plate(x2 - r * 0.42, y, r * 0.82)}`;
}

function kettlebell(x: number, y: number, s = 1): string {
  return `<g transform="translate(${x} ${y}) scale(${s})">
    <path d="M-46 -60 Q-46 -118 0 -118 Q46 -118 46 -60" fill="none" stroke="url(#metal)" stroke-width="22"/>
    <path d="M-46 -60 Q-46 -118 0 -118 Q46 -118 46 -60" fill="none" ${rim}/>
    <circle cx="0" cy="0" r="78" fill="url(#metal)" ${rim}/>
    <rect x="-56" y="62" width="112" height="16" rx="6" fill="#0b0a09"/>
  </g>`;
}

function rack(x: number, w: number, shelves: number[]): string {
  const top = shelves[0] ?? HORIZON;
  return `<rect x="${x}" y="${top - 40}" width="14" height="${HORIZON - top + 60}" fill="#1a1612" ${rim}/>
    <rect x="${x + w - 14}" y="${top - 40}" width="14" height="${HORIZON - top + 60}" fill="#1a1612" ${rim}/>
    ${shelves.map((y) => `<rect x="${x}" y="${y + 44}" width="${w}" height="12" rx="4" fill="#1f1a15" ${rim}/>`).join('')}`;
}

function bag(x: number, top: number, h: number): string {
  return `<line x1="${x}" y1="0" x2="${x}" y2="${top}" stroke="#6f5a3c" stroke-width="6"/>
    <rect x="${x - 95}" y="${top}" width="190" height="${h}" rx="60" fill="url(#metal)" ${rim}/>
    <rect x="${x - 95}" y="${top + 60}" width="190" height="26" fill="url(#gold)" opacity="0.75"/>
    <rect x="${x - 95}" y="${top + h - 110}" width="190" height="14" fill="url(#gold)" opacity="0.45"/>`;
}

function ropes(y: number): string {
  const wave = (dy: number) =>
    `M120 ${y + dy} C 260 ${y + dy - 120}, 380 ${y + dy + 120}, 540 ${y + dy} S 820 ${y + dy - 110}, 960 ${y + dy + 10}`;
  return [0, 70]
    .map(
      (
        dy,
      ) => `<path d="${wave(dy)}" fill="none" stroke="#2a241d" stroke-width="30" stroke-linecap="round"/>
      <path d="${wave(dy)}" fill="none" stroke="url(#gold)" stroke-opacity="0.5" stroke-width="4"/>`,
    )
    .join('');
}

function medball(cx: number, cy: number, r: number): string {
  return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="url(#metal)" ${rim}/>
    <path d="M${cx - r} ${cy} Q${cx} ${cy - r * 0.5} ${cx + r} ${cy}" fill="none" stroke="#d4b88c" stroke-opacity="0.35" stroke-width="4"/>
    <path d="M${cx - r} ${cy} Q${cx} ${cy + r * 0.5} ${cx + r} ${cy}" fill="none" stroke="#d4b88c" stroke-opacity="0.35" stroke-width="4"/>`;
}

function bench(x: number, y: number): string {
  return `<rect x="${x}" y="${y}" width="420" height="40" rx="16" fill="url(#metal)" ${rim}/>
    <rect x="${x + 40}" y="${y + 40}" width="16" height="${HORIZON + 140 - y - 40}" fill="#141210"/>
    <rect x="${x + 364}" y="${y + 40}" width="16" height="${HORIZON + 140 - y - 40}" fill="#141210"/>`;
}

function rig(x: number, w: number): string {
  return `<rect x="${x}" y="260" width="18" height="${HORIZON - 240}" fill="#1a1612" ${rim}/>
    <rect x="${x + w}" y="260" width="18" height="${HORIZON - 240}" fill="#1a1612" ${rim}/>
    <rect x="${x - 30}" y="250" width="${w + 78}" height="16" rx="8" fill="#2a241d" ${rim}/>
    <rect x="${x - 30}" y="420" width="${w + 78}" height="10" rx="5" fill="#2a241d" ${rim}/>`;
}

function wordmark(y: number, size: number): string {
  return `<text x="540" y="${y}" text-anchor="middle" font-family="DejaVu Sans, Helvetica, Arial, sans-serif" font-weight="700" font-size="${size}" letter-spacing="${size * 0.12}" fill="#f1d8a6" opacity="0.55" filter="url(#glow)">BOSS</text>
    <text x="540" y="${y}" text-anchor="middle" font-family="DejaVu Sans, Helvetica, Arial, sans-serif" font-weight="700" font-size="${size}" letter-spacing="${size * 0.12}" fill="url(#gold)">BOSS</text>`;
}

const finish = `<rect width="${W}" height="${H}" fill="url(#fade)"/>`;

/** One scene per demo image: [spotlight x (0-1), ceiling light xs, props]. */
const SCENES: [number, number[], string][] = [
  [
    0.5,
    [220, 540, 860],
    `${rack(150, 780, [520, 680])}${[260, 450, 640, 830].map((x) => dumbbell(x, 540, 0.8)).join('')}${[260, 450, 640, 830].map((x) => dumbbell(x, 700, 0.8)).join('')}`,
  ],
  [0.35, [300, 760], `${barbell(1010, 250, 830, 150)}`],
  [
    0.6,
    [380, 820],
    `${kettlebell(330, 1010, 1.1)}${kettlebell(560, 1030, 1.35)}${kettlebell(790, 1010, 1.1)}`,
  ],
  [0.5, [540], `${wordmark(470, 230)}${bench(330, 900)}`],
  [0.45, [240, 600, 940], `${ropes(1000)}`],
  [0.55, [300, 780], `${rig(330, 420)}${plate(260, 1040, 90)}${plate(840, 1040, 90)}`],
  [0.4, [260, 700], `${bag(400, 260, 560)}${bag(760, 300, 520)}`],
  [
    0.62,
    [420, 900],
    `${plate(380, 1060, 150)}${plate(380, 900, 120)}${plate(690, 1080, 130)}${medball(870, 1100, 80)}`,
  ],
  [
    0.5,
    [200, 540, 880],
    `${medball(300, 1080, 110)}${medball(560, 1110, 90)}${medball(790, 1080, 110)}`,
  ],
  [
    0.3,
    [260, 680],
    `${rack(130, 820, [560])}${barbell(560, 260, 820, 120)}${dumbbell(540, 1080, 1.4)}`,
  ],
  [
    0.7,
    [480, 900],
    `${wordmark(400, 170)}${kettlebell(380, 1040, 1.2)}${dumbbell(720, 1080, 1.1)}`,
  ],
  [0.5, [300, 780], `${bench(330, 860)}${barbell(760, 290, 790, 120)}`],
];

const dir = fileURLToPath(new URL('../seed-media/', import.meta.url));
for (const [i, [spotX, lights, props]] of SCENES.entries()) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${defs(spotX)}${room(spotX, lights)}${props}${finish}</svg>\n`;
  await writeFile(`${dir}seed-${String(i + 1).padStart(2, '0')}.svg`, svg);
}
console.log(`wrote ${SCENES.length} images to seed-media/`);
