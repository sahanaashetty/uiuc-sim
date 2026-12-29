#!/usr/bin/env node
// Bakes a preloaded place: fetches OSM data from Overpass (or reads a saved
// response), runs the shared pipeline and writes public/data/<id>.json.
//
//   node scripts/bake.mjs places/uiuc-quad.json
//   node scripts/bake.mjs places/uiuc-quad.json --raw saved-overpass.json
//   node scripts/bake.mjs places/uiuc-quad.json --save-raw out.json

import { readFile, writeFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { areaBboxes, overpassQuery, processOverpass, makeProjection } from '../src/osm/process.js';

const ENDPOINTS = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter'];

const args = process.argv.slice(2);
const configPath = args.find((a) => !a.startsWith('--'));
const flag = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : null;
};
if (!configPath) {
  console.error('usage: node scripts/bake.mjs <place.json> [--raw overpass.json] [--save-raw out.json]');
  process.exit(1);
}

const place = JSON.parse(await readFile(configPath, 'utf8'));
const id = place.id || basename(configPath, '.json');
const size = place.size || 1000;
const extend = place.extend || []; // extra rectangles [minX, minZ, maxX, maxZ] in local meters

async function fetchOverpass(query) {
  for (const url of ENDPOINTS) {
    try {
      console.log(`fetching ${url} ...`);
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'osm-walk-bake/0.1' },
        body: new URLSearchParams({ data: query }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (err) {
      console.warn(`  failed: ${err.message}`);
    }
  }
  throw new Error('all Overpass endpoints failed');
}

const rawPath = flag('--raw');
const raw = rawPath
  ? JSON.parse(await readFile(rawPath, 'utf8'))
  : await fetchOverpass(overpassQuery(areaBboxes(place.center, size, extend)));
if (flag('--save-raw')) await writeFile(flag('--save-raw'), JSON.stringify(raw));

const area = processOverpass(raw, { center: place.center, name: place.name, size, extend, overrides: place.overrides, defaults: place.defaults });
area.id = id;

if (place.spawn) {
  const { toLocal } = makeProjection(place.center.lat, place.center.lon);
  const [x, z] = toLocal(place.spawn.lat, place.spawn.lon);
  let yaw = 0;
  if (place.spawn.lookAt) {
    const [lx, lz] = toLocal(place.spawn.lookAt.lat, place.spawn.lookAt.lon);
    yaw = Math.atan2(-(lx - x), -(lz - z));
  }
  area.spawn = { x: Math.round(x * 10) / 10, z: Math.round(z * 10) / 10, yaw: Math.round(yaw * 1000) / 1000 };
}

const out = `public/data/${id}.json`;
const json = JSON.stringify(area);
await writeFile(out, json);

const s = area.stats;
const pct = (n) => `${((100 * n) / Math.max(1, s.buildings)).toFixed(0)}%`;
console.log(`wrote ${out} (${(json.length / 1024).toFixed(0)} KB)`);
console.log(`  buildings ${s.buildings} (${s.named} named, ${s.dropped} slivers dropped)`);
console.log(
  `  height from: tag ${pct(s.heightFrom.height)}, levels ${pct(s.heightFrom.levels)}, override ${pct(s.heightFrom.override)}, default ${pct(s.heightFrom.default)}`,
);
console.log(`  ground areas ${area.areas.length}, lines ${area.lines.length}`);
console.log(`  parts ${area.parts.length}, trees ${area.trees.length}, props ${area.props.length}, doors ${area.doors.length}, barrier pieces ${area.barriers.length}`);
