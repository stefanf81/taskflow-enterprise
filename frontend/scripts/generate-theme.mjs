#!/usr/bin/env node
/**
 * Generates the Tailwind v4 @theme block from shared/theme/tokens.json (@taskflow/theme, the
 * tokens the mobile app renders with too).
 *
 * The JSON file stays the single source of truth for the design system;
 * `styles.css` imports the generated CSS instead of hand-maintaining hex
 * values. Run with `--check` to fail when the generated file is stale (CI).
 * Both modes also fail when a token pair drops below WCAG AA contrast (see
 * theme-contrast.mjs), and when the app's CSS or templates hard-code a colour.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import prettier from 'prettier';
import { evaluateContrast } from './theme-contrast.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const tokensPath = resolve(root, '../shared/theme/tokens.json');
const outputPath = resolve(root, 'src/theme/tokens.generated.css');

const tokens = JSON.parse(readFileSync(tokensPath, 'utf8'));

const contrastFailures = evaluateContrast(tokens).filter((result) => !result.pass);
if (contrastFailures.length > 0) {
  console.error('shared/theme/tokens.json fails WCAG AA contrast:');
  for (const { fg, bg, ratio, min } of contrastFailures) {
    console.error(`  ${fg} on ${bg}: ${ratio.toFixed(2)}:1 (needs ${min}:1)`);
  }
  process.exit(1);
}

/**
 * Colour literals in the app's own styles and templates. Every colour comes from tokens.json
 * (`--color-*`, `--shade-*`, Tailwind utilities); one hard-coded anywhere else misses the next
 * palette change, and nothing else would notice.
 */
function findColourLiterals() {
  const literalInCss = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab|lab|lch)\(/i;
  // In templates `#name` is a template reference or a link, so only an arbitrary Tailwind value
  // (`bg-[#fff]`), an SVG paint attribute or a colour function counts.
  const literalInTemplate =
    /\[#[0-9a-f]{3,8}\]|\b(?:fill|stroke|stop-color|color)="#[0-9a-f]{3,8}"|\b(?:rgba?|hsla?)\(/i;
  const found = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (path === outputPath || entry.name.endsWith('.spec.ts')) continue;
      else if (/\.(css|html|ts)$/.test(entry.name)) {
        const isCss = entry.name.endsWith('.css');
        // Comments may name a colour; only code counts.
        const text = readFileSync(path, 'utf8').replace(/\/\*[\s\S]*?\*\//g, (c) =>
          c.replace(/[^\n]/g, ' '),
        );
        text.split('\n').forEach((line, index) => {
          if ((isCss ? literalInCss : literalInTemplate).test(line)) {
            found.push(`${relative(root, path)}:${index + 1}: ${line.trim()}`);
          }
        });
      }
    }
  };
  walk(resolve(root, 'src'));
  return found;
}

const colourLiterals = findColourLiterals();
if (colourLiterals.length > 0) {
  console.error('Hard-coded colours (use a token from shared/theme/tokens.json):');
  for (const line of colourLiterals) console.error(`  ${line}`);
  process.exit(1);
}

/** `gold.main` -> `#c5a059`: a semantic token names a palette colour. */
function paletteColor(path) {
  const value = path.split('.').reduce((node, key) => node?.[key], tokens.colors);
  if (typeof value !== 'string')
    throw new Error(`semantic token points at unknown colour "${path}"`);
  return value;
}

/** `#c5a059`, 0.15 -> `rgba(197, 160, 89, 0.15)` (the same as @taskflow/theme's withAlpha). */
function withAlpha(hex, alpha) {
  const match = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!match) throw new Error(`a shade needs an opaque #rrggbb colour, got "${hex}"`);
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(match[1].slice(i, i + 2), 16));
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/** A translucent shade: a semantic colour at an opacity, as a plain rgba(). */
function shadeColor(name, { color, opacity }) {
  const path = tokens.semantic[color];
  if (typeof path !== 'string') throw new Error(`shade "${name}" names unknown colour "${color}"`);
  return withAlpha(paletteColor(path), opacity);
}

// Only purpose names reach the theme (and so Tailwind's utilities: bg-surface, text-accent, …).
// The palette under `colors` is the raw material the contrast rules check.
const variables = [
  ...Object.entries(tokens.semantic)
    .filter(([name]) => !name.startsWith('$'))
    .map(([name, path]) => [`--color-${name}`, paletteColor(path)]),
  ...Object.entries(tokens.radius).map(([name, value]) => [`--radius-${name}`, value]),
  ...Object.entries(tokens.shadow).map(([name, value]) => [`--shadow-${name}`, value]),
  ...Object.entries(tokens.font).map(([name, value]) => [`--font-${name}`, value]),
];

// Shades are plain custom properties, not theme variables: they make no Tailwind utilities, and
// rgba() needs none of the fallbacks the CSS minifier adds to a color-mix().
const shades = Object.entries(tokens.shade ?? {})
  .filter(([name]) => !name.startsWith('$'))
  .map(([name, shade]) => [`--shade-${name}`, shadeColor(name, shade)]);

// Format with the repo's Prettier config so `prettier --check .` stays green
// and the --check comparison is stable.
const generated = await prettier.format(
  [
    '/* GENERATED FILE — do not edit.',
    ' * Source: shared/theme/tokens.json',
    ' * Regenerate with: npm run theme:build',
    ' */',
    '@theme {',
    ...variables.map(([name, value]) => `  ${name}: ${value};`),
    '}',
    ':root {',
    ...shades.map(([name, value]) => `  ${name}: ${value};`),
    '}',
    '',
  ].join('\n'),
  { ...(await prettier.resolveConfig(outputPath)), parser: 'css' },
);

if (process.argv.includes('--check')) {
  let current = '';
  try {
    current = readFileSync(outputPath, 'utf8');
  } catch {
    current = '';
  }
  if (current !== generated) {
    console.error(
      'src/theme/tokens.generated.css is stale. Run `npm run theme:build` and commit the result.',
    );
    process.exit(1);
  }
  console.log('theme tokens are in sync.');
} else {
  writeFileSync(outputPath, generated);
  console.log(`wrote ${outputPath}`);
}
