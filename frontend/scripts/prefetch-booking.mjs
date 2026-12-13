import { readFileSync, writeFileSync } from 'node:fs';

const dist = new URL('../dist/frontend/', import.meta.url);
const { outputs } = JSON.parse(readFileSync(new URL('browser-stats.json', dist), 'utf8'));
const entry = Object.keys(outputs).find(
  (file) => outputs[file].entryPoint === 'src/app/features/booking/booking-wizard.ts',
);

// Warm just the small entry module. Fetching the wizard or its forms chunk this early delayed FCP
// (BENCHMARKS.md §93). If the optimizer changes the chunk layout, revisit the hint.
if (!entry || !/^chunk-[\w-]+\.js$/.test(entry) || outputs[entry].bytes > 1024) {
  throw new Error('Expected a separate booking wizard entry chunk of at most 1 KiB.');
}

const landing = new URL('browser/index.html', dist);
const html = readFileSync(landing, 'utf8');
const importMap = /<script type="importmap">([^<]+)<\/script>/.exec(html)?.[1];
const integrity = importMap && JSON.parse(importMap).integrity?.[`./${entry}`];
const bodyEnd = html.lastIndexOf('</body>');
if (!/^sha384-[A-Za-z0-9+/]{64}$/.test(integrity ?? '') || bodyEnd === -1) {
  throw new Error(`Expected prerendered landing HTML with import-map integrity for ${entry}.`);
}

// The client-rendered shell serves signed-in routes, which should not prefetch guest booking.
const hint = `<link rel="prefetch" href="${entry}" crossorigin="anonymous" integrity="${integrity}">`;
if (!html.includes(hint)) {
  writeFileSync(landing, `${html.slice(0, bodyEnd)}${hint}${html.slice(bodyEnd)}`);
}
