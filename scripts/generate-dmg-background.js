#!/usr/bin/env node
// Background of the macOS DMG install window (build/dmg-background*.png).
//
// Light on purpose: Finder draws the icon labels ("WootonPad.app",
// "Applications") in black over a background picture, whatever the system
// appearance, and the DMG's .DS_Store has no setting for their colour. A dark
// background makes them unreadable.
//
// Icon positions are in package.json → build.dmg.contents (centres at y 170,
// labels just under the icons at about y 237).
const { createCanvas } = require('@napi-rs/canvas');
const fs = require('fs');
const path = require('path');

const WIDTH = 660;
const HEIGHT = 400;
const OUTPUT_DIR = path.join(__dirname, '..', 'build');

const ACCENT = 'rgba(99, 102, 241, 0.75)';

function draw(scale) {
  const canvas = createCanvas(WIDTH * scale, HEIGHT * scale);
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);

  const gradient = ctx.createLinearGradient(0, 0, WIDTH, HEIGHT);
  gradient.addColorStop(0, '#f7f7fb');
  gradient.addColorStop(1, '#e9e9f2');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, WIDTH, HEIGHT);

  // Subtle grid dots
  ctx.fillStyle = 'rgba(30, 30, 60, 0.06)';
  for (let x = 20; x < WIDTH; x += 20) {
    for (let y = 20; y < HEIGHT; y += 20) {
      ctx.beginPath();
      ctx.arc(x, y, 1, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Arrow from app icon to Applications
  ctx.strokeStyle = ACCENT;
  ctx.lineWidth = 2;
  ctx.setLineDash([8, 6]);
  ctx.beginPath();
  ctx.moveTo(245, HEIGHT / 2 - 20);
  ctx.lineTo(415, HEIGHT / 2 - 20);
  ctx.stroke();

  ctx.setLineDash([]);
  ctx.fillStyle = ACCENT;
  ctx.beginPath();
  ctx.moveTo(410, HEIGHT / 2 - 28);
  ctx.lineTo(420, HEIGHT / 2 - 20);
  ctx.lineTo(410, HEIGHT / 2 - 12);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = 'rgba(40, 40, 60, 0.55)';
  ctx.font = '13px -apple-system, "Helvetica Neue", sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('Drag to install', WIDTH / 2, HEIGHT / 2 + 15);

  // Bottom border accent
  const accent = ctx.createLinearGradient(0, HEIGHT - 3, WIDTH, HEIGHT - 3);
  accent.addColorStop(0, 'rgba(107, 33, 168, 0.7)');
  accent.addColorStop(0.5, 'rgba(99, 102, 241, 0.7)');
  accent.addColorStop(1, 'rgba(13, 148, 136, 0.7)');
  ctx.fillStyle = accent;
  ctx.fillRect(0, HEIGHT - 3, WIDTH, 3);

  return canvas.toBuffer('image/png');
}

fs.mkdirSync(OUTPUT_DIR, { recursive: true });
for (const [scale, name] of [[1, 'dmg-background.png'], [2, 'dmg-background@2x.png']]) {
  const buf = draw(scale);
  const outPath = path.join(OUTPUT_DIR, name);
  fs.writeFileSync(outPath, buf);
  console.log(`Created ${outPath} (${buf.length} bytes)`);
}
