import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { MEDIA_FILES } from '../src/seed/fixtures/feed';

// 12 small solid-colour placeholder images (SVG), generated locally.
const colors = [
  '#FF4D2E',
  '#FFC857',
  '#2ECC71',
  '#4F46E5',
  '#14B8A6',
  '#E5484D',
  '#F5A623',
  '#8B5CF6',
  '#0EA5E9',
  '#EC4899',
  '#84CC16',
  '#64748B',
];
const dir = resolve(import.meta.dirname, '../seed-media');
MEDIA_FILES.forEach((file, i) => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1350" viewBox="0 0 1080 1350"><rect width="1080" height="1350" fill="${colors[i]}"/><text x="540" y="700" font-family="sans-serif" font-size="120" fill="#0E0E10" text-anchor="middle">${i + 1}</text></svg>\n`;
  writeFileSync(resolve(dir, file), svg);
});
console.log(`Wrote ${MEDIA_FILES.length} files to ${dir}`);
