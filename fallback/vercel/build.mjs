// Fetches the relay of one AXIOM build and refuses anything whose hash is not the one in the address.
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { source } from './source.mjs';
const want = /\/relay\/([0-9a-f]{64})\.mjs$/.exec(source)?.[1];
const r = await fetch(source), body = Buffer.from(await r.arrayBuffer());
if (!want || createHash('sha256').update(body).digest('hex') !== want) throw new Error(`HTTP ${r.status}: not the expected relay file`);
writeFileSync('relay.mjs', body); mkdirSync('public', { recursive: true });
writeFileSync('public/robots.txt', 'User-agent: *\nDisallow: /\n'); // also: Vercel refuses an empty folder
console.log('relay', want, body.length, 'bytes');
