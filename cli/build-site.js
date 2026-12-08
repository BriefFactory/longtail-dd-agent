#!/usr/bin/env node
// Assemble the static site: web/ + core/ + the latest scout feed.
//   node cli/build-site.js [outDir] [--scout]
import { cpSync, mkdirSync, writeFileSync, rmSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnv, agentOptions } from './env.js';

const root = join(fileURLToPath(import.meta.url), '../..');
const out = process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : join(root, '_site');
const scout = process.argv.includes('--scout');

rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'feed'), { recursive: true });
cpSync(join(root, 'web'), out, { recursive: true });
cpSync(join(root, 'core'), join(out, 'core'), { recursive: true });
writeFileSync(join(out, '.nojekyll'), '');

const local = join(root, 'site-data', 'feed', 'latest.json');
if (scout) {
  loadEnv();
  const { runScout, setPacing } = await import('../core/index.js');
  // CI runners share IPs, so stay well inside GeckoTerminal's public limit of 30 calls a minute.
  setPacing('api.geckoterminal.com', 2200);
  try {
    const feed = await runScout({ ...agentOptions({ useLlm: false }), limit: 10, onStep: (s) => s.status !== 'run' && console.log(`${s.status === 'done' ? '✓' : '!'} ${s.text}`) });
    writeFileSync(join(out, 'feed', 'latest.json'), JSON.stringify(feed));
    console.log(`Scout: ${feed.passed}/${feed.screened} passed`);
  } catch (e) {
    console.error(`Scout failed (${e.message}); publishing the site without a fresh feed.`);
    if (process.env.PREVIOUS_FEED_URL) {
      try {
        const res = await fetch(process.env.PREVIOUS_FEED_URL);
        if (res.ok) writeFileSync(join(out, 'feed', 'latest.json'), await res.text());
      } catch {}
    }
  }
} else if (existsSync(local)) {
  writeFileSync(join(out, 'feed', 'latest.json'), readFileSync(local));
}
console.log(`Site built in ${out}`);
