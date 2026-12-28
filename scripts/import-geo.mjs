#!/usr/bin/env node
// Phase 2, Step 3 — idempotent OSM import into PostGIS (28 Dec 2026).
//
// Usage (from the repo root):
//   node scripts/import-geo.mjs --dry-run \
//     --buildings <oran-urban-buildings.json> \
//     --roads <oran-urban-roads.json> \
//     --pois <oran-urban-poi.json> \
//     --entrances <oran-urban-entrances.json> \
//     --addresses <oran-addresses.json>
//   node scripts/import-geo.mjs --live <same flags>
//     # runs migrations first, then upserts into Neon.
//     # DATABASE_URL must be set in the environment (Railway variable
//     # in production). It is never read from a flag or a file, and
//     # this script never prints it.
//
// --dry-run (default): read + validate + map every baked feature,
// print per-table counts and a generated-SQL sample, write nothing.
// Re-runnable: every upsert is ON CONFLICT DO UPDATE, so a second
// run updates the same rows instead of duplicating them.
//
// Source data: the verified OSM bake of 28 Dec 2026 (Overpass, ODbL).
// Buildings/roads in the compact bake carry no OSM id, so they are
// deduplicated by a deterministic geometry hash (see src/geo.js
// geomHash); POIs/entrances upsert on osm_id (the bake's osm_ref).
// Commune names are matched to the server's own ORAN_COMMUNES list
// (src/util.js) — the canonical name_en. Four OSM spellings differ
// from the server list and are mapped explicitly (COMMUNE_ALIASES);
// anything else unmatched is reported, never guessed.
// Optional future inputs: --boundaries <GeoJSON> (commune polygons,
// properties.name_en) and --neighbourhoods <GeoJSON> (properties
// name_ar, name_fr, commune = name_en). The files now exist:
// data/geo/oran-boundaries-communes.json (26 communes) and
// data/geo/oran-neighbourhoods.json (9 polygons), OSM base 28 Dec
// 2026 (see scripts/import-geo.mjs --dry-run --boundaries ...).

import fs from 'node:fs';
import path from 'node:path';
import { ORAN_COMMUNES, ORAN_COMMUNE_DAIRA } from '../src/util.js';
import { getGeoPool, closeGeoPool, geomHash } from '../src/geo.js';
import { migrateGeo } from '../src/geo-migrate.js';

const BATCH = 500;

// OSM French spelling (normalised) -> server canonical name_en.
// Verified by the 28 Dec 2026 dry-run against all 26 communes:
// these five are the only ones whose OSM spelling differs from the
// server list ('Aïn El Turk' vs 'Ain Turk', 'Mersat El Hadjadj' vs
// 'Marsa El Hadjadj', 'Sidi Chahmi' vs 'Sidi Chami', 'El Kerma' vs
// 'Karma', 'Aïn El Bia' vs 'Ain Bia'). If OSM renames a commune, add
// an alias here — do not guess the match.
const COMMUNE_ALIASES = {
  ainelturk: 'Ain Turk',
  mersatelhadjadj: 'Marsa El Hadjadj',
  sidichahmi: 'Sidi Chami',
  elkerma: 'Karma',
  ainelbia: 'Ain Bia',
};

const BUILDING_KINDS = { 0: 'residential', 1: 'commercial', 2: 'industrial', 3: 'public' };
const ROAD_CLASSES = { 0: 'major', 1: 'minor', 2: 'residential', 3: 'service', 4: 'pedestrian' };
// POI category is a NUMERIC code in the bake (0–16); the file header's
// `categories` array maps code -> name. This list is the fallback when
// a file carries no header mapping (it must match the header order).
const POI_CATEGORY_NAMES = [
  'restaurant', 'cafe', 'bakery', 'grocery', 'pharmacy', 'clothing',
  'fuel', 'hotel', 'healthcare', 'education', 'mosque', 'market',
  'park', 'square', 'shop_other', 'service', 'attraction',
];

function parseArgs(argv) {
  const out = { live: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--live') out.live = true;
    else if (a === '--dry-run') out.live = false;
    else if (a.startsWith('--')) {
      const key = a.slice(2);
      const value = argv[++i];
      if (value === undefined || value.startsWith('--')) throw new Error(`missing value for ${a}`);
      out[key] = value;
    } else throw new Error(`unexpected argument: ${a}`);
  }
  return out;
}

function loadJson(file, label) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    throw new Error(`cannot read ${label} file: ${file}`);
  }
  try {
    return JSON.parse(raw);
  } catch (e) {
    throw new Error(`invalid JSON in ${label} file ${file}: ${e.message}`);
  }
}

function normName(s) {
  return String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

const CANONICAL_BY_NORM = new Map(ORAN_COMMUNES.map((n) => [normName(n), n]));

function canonicalCommune(osmFr) {
  const n = normName(osmFr);
  if (COMMUNE_ALIASES[n]) return COMMUNE_ALIASES[n];
  return CANONICAL_BY_NORM.get(n) || null;
}

const isFiniteNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isPoint = (p) => Array.isArray(p) && p.length === 2 && isFiniteNum(p[0]) && isFiniteNum(p[1]);
const isRing = (r) => Array.isArray(r) && r.length >= 4 && r.every(isPoint);
const isCoords = (c) => Array.isArray(c) && c.length >= 2 && c.every(isPoint);

function closedRing(ring) {
  const r = ring.slice();
  const a = r[0];
  const b = r[r.length - 1];
  if (a[0] !== b[0] || a[1] !== b[1]) r.push([a[0], a[1]]);
  return r;
}

const pointGeoJSON = (lon, lat) => JSON.stringify({ type: 'Point', coordinates: [lon, lat] });

// --- feature mappers: baked feature -> row (column order) or { error } ---
// Buildings: [kind, ring] or [kind, ring, levels] — levels is present
// only where OSM maps building:levels (1,993 of 23,378); absent = 0.
function mapBuilding(f) {
  if (!Array.isArray(f) || f.length < 2 || f.length > 3) return { error: 'not a [kind, ring, levels?] feature' };
  const [kind, ring, levels] = f;
  if (!(kind in BUILDING_KINDS)) return { error: `unknown kind ${kind}` };
  if (!isRing(ring)) return { error: 'invalid ring' };
  const closed = closedRing(ring);
  return {
    row: [
      geomHash(['building', closed]),
      JSON.stringify({ type: 'Polygon', coordinates: [closed] }),
      BUILDING_KINDS[kind],
      Number(levels) || 0,
      null, null, null, // name_ar, name_fr, commune (not in the bake)
    ],
  };
}

function mapRoad(f) {
  if (!Array.isArray(f) || f.length < 4) return { error: 'not a [class, name_ar, name_fr, coords, oneway?] feature' };
  const [cls, nameAr, nameFr, coords, onewayRaw] = f;
  if (!(cls in ROAD_CLASSES)) return { error: `unknown class ${cls}` };
  if (!isCoords(coords)) return { error: 'invalid coords' };
  const oneway = onewayRaw === undefined ? 0 : onewayRaw;
  if (![1, -1, 0].includes(oneway)) return { error: `invalid oneway ${oneway}` };
  return {
    row: [
      geomHash(['road', cls, coords]),
      JSON.stringify({ type: 'LineString', coordinates: coords }),
      ROAD_CLASSES[cls],
      nameAr || null,
      nameFr || null,
      oneway,
      null, // commune (not in the bake)
    ],
  };
}

// POIs: [categoryCode, name_ar, name_fr, lon, lat, osm_ref] — the
// category is a numeric code; ctx.categories (from the file header)
// maps it to a name. Unnamed features carry '' names -> NULL.
function mapPoi(f, ctx) {
  if (!Array.isArray(f) || f.length < 6) return { error: 'not a [categoryCode, name_ar, name_fr, lon, lat, osm_ref] feature' };
  const [code, nameAr, nameFr, lon, lat, osmRef] = f;
  const categories = ctx?.categories || POI_CATEGORY_NAMES;
  if (typeof code !== 'number' || !Number.isInteger(code) || code < 0 || code >= categories.length) {
    return { error: `unknown category code ${code}` };
  }
  const category = categories[code];
  if (!isFiniteNum(lon) || !isFiniteNum(lat)) return { error: 'invalid lon/lat' };
  if (typeof osmRef !== 'string' || !osmRef) return { error: 'missing osm_ref' };
  return { row: [osmRef, category, pointGeoJSON(lon, lat), nameAr || null, nameFr || null] };
}

function mapEntrance(f) {
  if (!Array.isArray(f) || f.length < 6) return { error: 'not a [name_ar, name_fr, lon, lat, osm_ref, is_main] feature' };
  const [nameAr, nameFr, lon, lat, osmRef, isMain] = f;
  if (!isFiniteNum(lon) || !isFiniteNum(lat)) return { error: 'invalid lon/lat' };
  if (typeof osmRef !== 'string' || !osmRef) return { error: 'missing osm_ref' };
  return { row: [osmRef, pointGeoJSON(lon, lat), isMain === 1, nameAr || null, nameFr || null] };
}

// Build one INSERT ... ON CONFLICT statement for a batch of rows.
// columns: [{ name, expr? }] — a column with an expr (geometry)
// renders the expression instead of a plain $n placeholder.
// Returns { text, values }.
function buildUpsert(table, columns, conflict, updateCols, rows) {
  const values = [];
  const rowSql = rows.map((row) => {
    const parts = columns.map((col, ci) => {
      values.push(row[ci]);
      const ph = '$' + values.length;
      return col.expr ? col.expr(ph) : ph;
    });
    return '(' + parts.join(', ') + ')';
  });
  const names = columns.map((c) => c.name).join(', ');
  const updates = updateCols.map((c) => `${c} = EXCLUDED.${c}`).join(', ');
  const text = `INSERT INTO ${table} (${names}) VALUES ${rowSql.join(', ')} ON CONFLICT (${conflict}) DO UPDATE SET ${updates}`;
  return { text, values };
}

const GEOM = (ph) => `ST_SetSRID(ST_GeomFromGeoJSON(${ph}), 4326)`;

// Phase 2, Step 5 (28 Dec 2026), 5.1: the same repair for boundary /
// neighbourhood polygons. The Step 3 import stored them with the
// plain expression — an invalid ring would have been stored invalid
// (PostGIS allows that; ST_Within then misbehaves) and a Polygon
// input would have failed the MultiPolygon typmod and rolled back
// the whole transaction. Same class of bug as the 25 invalid
// buildings fixed by migration 003: repair on the way in, and the
// dry-run validity pre-check (validatePolygonGeometry, below) fails
// loudly on any structurally bad feature before anything is written.
const GEOM_POLYGON = (ph) => `ST_Multi(ST_CollectionExtract(ST_MakeValid(${GEOM(ph)}), 3))`;

// Structural validation of a Polygon / MultiPolygon geometry
// (Node-side, no database needed): type, every ring >= 4 finite
// points, rings auto-closed like the building mapper does.
// Returns { geometry, invalid } — geometry is the (possibly
// ring-closed) GeoJSON object, invalid is a reason string or null.
// A feature that fails here is NEVER imported: main() throws
// listing every invalid feature before the live section runs.
function validatePolygonGeometry(geom) {
  if (!geom || (geom.type !== 'Polygon' && geom.type !== 'MultiPolygon')) {
    return { geometry: null, invalid: `unsupported geometry type ${geom?.type || '(missing)'}` };
  }
  const polys = geom.type === 'Polygon' ? [geom.coordinates] : geom.coordinates;
  if (!Array.isArray(polys) || !polys.length) return { geometry: null, invalid: 'empty coordinates' };
  const fixed = [];
  for (const poly of polys) {
    if (!Array.isArray(poly) || !poly.length) return { geometry: null, invalid: 'polygon with no rings' };
    const rings = [];
    for (const ring of poly) {
      if (!isRing(ring)) {
        // isRing requires >= 4 points already; a shorter or
        // non-finite ring is unrecoverable, not a closure issue.
        return { geometry: null, invalid: `ring with ${Array.isArray(ring) ? ring.length : 0} points (need >= 4 finite points)` };
      }
      rings.push(closedRing(ring));
    }
    fixed.push(rings);
  }
  return { geometry: { type: 'MultiPolygon', coordinates: fixed }, invalid: null };
}

// Phase 2, Step 4 (28 Dec 2026), 4.1 option A: buildings are stored as
// MultiPolygon (migration 003) and the import repairs invalid OSM rings
// on the way in — ST_MakeValid fixes the 25 self-intersecting footprints
// (10x Self-intersection, 15x Ring Self-intersection, OSM source quirks),
// ST_CollectionExtract(..., 3) keeps only the polygonal parts, ST_Multi
// normalises the result to MultiPolygon. Roads (LineString), POIs and
// entrances (Point) keep the plain expression: the polygon-only extract
// would empty them.
const GEOM_BUILDING = (ph) => `ST_Multi(ST_CollectionExtract(ST_MakeValid(${GEOM(ph)}), 3))`;

const LAYERS = {
  buildings: {
    table: 'geo_buildings',
    columns: [
      { name: 'geom_hash' }, { name: 'geom', expr: GEOM_BUILDING }, { name: 'building_type' },
      { name: 'levels' }, { name: 'name_ar' }, { name: 'name_fr' }, { name: 'commune' },
      { name: 'source' },
    ],
    conflict: 'geom_hash',
    update: ['geom', 'building_type', 'levels', 'name_ar', 'name_fr', 'commune', 'source', 'imported_at'],
    map: mapBuilding,
  },
  roads: {
    table: 'geo_streets',
    columns: [
      { name: 'geom_hash' }, { name: 'geom', expr: GEOM }, { name: 'highway' },
      { name: 'name_ar' }, { name: 'name_fr' }, { name: 'oneway' }, { name: 'commune' },
      { name: 'source' },
    ],
    conflict: 'geom_hash',
    update: ['geom', 'highway', 'name_ar', 'name_fr', 'oneway', 'commune', 'source', 'imported_at'],
    map: mapRoad,
  },
  pois: {
    table: 'geo_pois',
    columns: [
      { name: 'osm_id' }, { name: 'category' }, { name: 'geom', expr: GEOM },
      { name: 'name_ar' }, { name: 'name_fr' }, { name: 'source' },
    ],
    conflict: 'osm_id',
    update: ['category', 'geom', 'name_ar', 'name_fr', 'source', 'imported_at'],
    map: mapPoi,
  },
  entrances: {
    table: 'geo_entrances',
    columns: [
      { name: 'osm_id' }, { name: 'geom', expr: GEOM }, { name: 'is_main' },
      { name: 'name_ar' }, { name: 'name_fr' }, { name: 'source' },
    ],
    conflict: 'osm_id',
    update: ['geom', 'is_main', 'name_ar', 'name_fr', 'source', 'imported_at'],
    map: mapEntrance,
  },
};

// The UPDATE list above names 'imported_at' too: it must be set to
// now() on conflict, but it is NOT a parameter column. Rewrite the
// SET clause for it before executing.
function fixImportedAt(text) {
  return text.replace('imported_at = EXCLUDED.imported_at', 'imported_at = now()');
}

async function upsertAll(pool, layer, rows) {
  let total = 0;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (let i = 0; i < rows.length; i += BATCH) {
      const batch = rows.slice(i, i + BATCH);
      const { text, values } = buildUpsert(layer.table, layer.columns, layer.conflict, layer.update, batch);
      const r = await client.query(fixImportedAt(text), values);
      total += r.rowCount;
    }
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
  return total;
}

function mapLayer(key, file, source) {
  const data = loadJson(file, key);
  if (!Array.isArray(data.features)) throw new Error(`${key} file ${file} has no features array`);
  // Category mapping for POIs comes from the file header when present.
  const ctx = key === 'pois' ? {
    categories: (Array.isArray(data.categories) && data.categories.length === 17 && data.categories.every((c) => typeof c === 'string'))
      ? data.categories
      : POI_CATEGORY_NAMES,
  } : {};
  if (data.counts) {
    // Verify the header counts against the features themselves:
    // buildings/roads are tallied by first element (kind/class),
    // POIs by category name (header counts are keyed by name).
    const keyFn = key === 'pois'
      ? (f) => ctx.categories[f[0]]
      : (f) => String(f[0]);
    const tally = {};
    for (const f of data.features) {
      const k = keyFn(f);
      if (k !== undefined) tally[k] = (tally[k] || 0) + 1;
    }
    for (const [k, v] of Object.entries(data.counts)) {
      if ((tally[k] || 0) !== v) console.warn(`  warn: ${key} header count ${k}=${v} but features tally ${tally[k] || 0}`);
    }
    const headerTotal = Object.values(data.counts).reduce((a, b) => a + b, 0);
    if (headerTotal !== data.features.length) {
      console.warn(`  warn: ${key} header counts sum to ${headerTotal} but features has ${data.features.length}`);
    }
  }
  console.log(`  source: ${data.src || data.source || '(unknown)'} — ${data.license || ''}`);
  const layer = LAYERS[key];
  const rows = [];
  const errors = new Map();
  for (const f of data.features) {
    const { row, error } = layer.map(f, ctx);
    if (error) errors.set(error, (errors.get(error) || 0) + 1);
    else rows.push([...row, source]);
  }
  return { read: data.features.length, valid: rows.length, rows, errors };
}

function mapCommunes(file, source) {
  const data = loadJson(file, 'addresses');
  if (!Array.isArray(data.communes)) throw new Error(`addresses file ${file} has no communes array`);
  console.log(`  source: ${data.source || '(unknown)'}`);
  const rows = [];
  const unmatched = [];
  for (const [nameAr, nameFr] of data.communes) {
    const nameEn = canonicalCommune(nameFr);
    if (!nameEn) { unmatched.push(nameFr); continue; }
    rows.push([nameEn, nameAr || null, nameFr || null, ORAN_COMMUNE_DAIRA[nameEn] || null, source]);
  }
  return { read: data.communes.length, matched: rows.length, rows, unmatched };
}

function mapBoundaries(file) {
  const data = loadJson(file, 'boundaries');
  if (!Array.isArray(data.features)) throw new Error(`boundaries file ${file} is not a GeoJSON FeatureCollection`);
  const rows = [];
  const unmatched = [];
  const invalid = [];
  for (const f of data.features) {
    const nameEn = f?.properties?.name_en || f?.properties?.name;
    const geom = f?.geometry;
    if (!nameEn || !geom || !['Polygon', 'MultiPolygon'].includes(geom.type)) { unmatched.push(String(nameEn || '(no name)')); continue; }
    if (!CANONICAL_BY_NORM.has(normName(nameEn)) && !Object.values(COMMUNE_ALIASES).includes(nameEn)) { unmatched.push(nameEn); continue; }
    const checked = validatePolygonGeometry(geom);
    if (checked.invalid) { invalid.push(`${nameEn}: ${checked.invalid}`); continue; }
    rows.push([JSON.stringify(checked.geometry), nameEn]);
  }
  return { read: data.features.length, matched: rows.length, rows, unmatched, invalid };
}

function mapNeighbourhoods(file, source) {
  const data = loadJson(file, 'neighbourhoods');
  if (!Array.isArray(data.features)) throw new Error(`neighbourhoods file ${file} is not a GeoJSON FeatureCollection`);
  const rows = [];
  const unmatched = [];
  const invalid = [];
  for (const f of data.features) {
    const p = f?.properties || {};
    const geom = f?.geometry;
    const commune = canonicalCommune(p.commune);
    if (!commune || !geom || !['Polygon', 'MultiPolygon'].includes(geom.type)) { unmatched.push(String(p.name_fr || p.name_ar || p.commune || '(no name)')); continue; }
    const checked = validatePolygonGeometry(geom);
    if (checked.invalid) { invalid.push(`${p.name_fr || p.name_ar || p.commune}: ${checked.invalid}`); continue; }
    rows.push([p.name_ar || null, p.name_fr || null, commune, JSON.stringify(checked.geometry), source]);
  }
  return { read: data.features.length, matched: rows.length, rows, unmatched, invalid };
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error('usage: node scripts/import-geo.mjs [--dry-run|--live] --buildings <file> --roads <file> --pois <file> --entrances <file> --addresses <file> [--boundaries <file>] [--neighbourhoods <file>]');
    console.error(e.message);
    process.exit(2);
  }
  const files = {
    buildings: args.buildings, roads: args.roads, pois: args.pois,
    entrances: args.entrances, addresses: args.addresses,
    boundaries: args.boundaries, neighbourhoods: args.neighbourhoods,
  };
  if (!Object.values(files).some(Boolean)) {
    console.error('usage: node scripts/import-geo.mjs [--dry-run|--live] --buildings <file> --roads <file> --pois <file> --entrances <file> --addresses <file> [--boundaries <file>] [--neighbourhoods <file>]');
    console.error('at least one input file is required');
    process.exit(2);
  }
  if (args.live && !process.env.DATABASE_URL) {
    console.error('--live requires DATABASE_URL in the environment (Railway variable in production). Refusing to run.');
    process.exit(2);
  }
  const mode = args.live ? 'LIVE' : 'DRY-RUN';
  console.log(`import-geo — ${mode} — Phase 2, Step 3 (28 Dec 2026)`);

  const summary = [];
  const layers = {};
  for (const key of ['buildings', 'roads', 'pois', 'entrances']) {
    if (!files[key]) continue;
    console.log(`${key}: ${files[key]}`);
    const layer = LAYERS[key];
    const source = loadJson(files[key], key).src || 'OpenStreetMap via Overpass, OSM base 2026-12-28';
    const mapped = mapLayer(key, files[key], source);
    layers[key] = { layer, rows: mapped.rows };
    for (const [e, n] of mapped.errors) console.warn(`  warn: ${n} skipped (${e})`);
    console.log(`  ${key}: read ${mapped.read}, valid ${mapped.valid}, skipped ${mapped.read - mapped.valid}`);
    summary.push(`${key}: read ${mapped.read}, valid ${mapped.valid}, skipped ${mapped.read - mapped.valid}`);
  }

  let communes = null;
  if (files.addresses) {
    console.log(`communes: ${files.addresses}`);
    const source = loadJson(files.addresses, 'addresses').source || 'OpenStreetMap via Overpass, OSM base 2026-12-28';
    communes = mapCommunes(files.addresses, source);
    if (communes.unmatched.length) console.warn(`  warn: unmatched communes: ${communes.unmatched.join(', ')}`);
    console.log(`  communes: read ${communes.read}, matched ${communes.matched}, unmatched ${communes.unmatched.length}`);
    summary.push(`communes: read ${communes.read}, matched ${communes.matched}, unmatched ${communes.unmatched.length}`);
  }

  let boundaries = null;
  if (files.boundaries) {
    console.log(`boundaries: ${files.boundaries}`);
    boundaries = mapBoundaries(files.boundaries);
    if (boundaries.unmatched.length) console.warn(`  warn: unmatched boundaries: ${boundaries.unmatched.join(', ')}`);
    if (boundaries.invalid.length) {
      throw new Error(`invalid boundary features (not imported):\n  - ${boundaries.invalid.join('\n  - ')}`);
    }
    console.log(`  boundaries: read ${boundaries.read}, matched ${boundaries.matched}, unmatched ${boundaries.unmatched.length}`);
    summary.push(`boundaries: read ${boundaries.read}, matched ${boundaries.matched}, unmatched ${boundaries.unmatched.length}`);
  }

  let neighbourhoods = null;
  if (files.neighbourhoods) {
    console.log(`neighbourhoods: ${files.neighbourhoods}`);
    const source = loadJson(files.neighbourhoods, 'neighbourhoods').src || 'OpenStreetMap via Overpass, OSM base 2026-12-28';
    neighbourhoods = mapNeighbourhoods(files.neighbourhoods, source);
    if (neighbourhoods.unmatched.length) console.warn(`  warn: unmatched neighbourhoods: ${neighbourhoods.unmatched.join(', ')}`);
    if (neighbourhoods.invalid.length) {
      throw new Error(`invalid neighbourhood features (not imported):\n  - ${neighbourhoods.invalid.join('\n  - ')}`);
    }
    console.log(`  neighbourhoods: read ${neighbourhoods.read}, matched ${neighbourhoods.matched}, unmatched ${neighbourhoods.unmatched.length}`);
    summary.push(`neighbourhoods: read ${neighbourhoods.read}, matched ${neighbourhoods.matched}, unmatched ${neighbourhoods.unmatched.length}`);
  }

  // Generated-SQL sample (first layer, first 2 rows) — proves the
  // statement the live run would execute, without executing it.
  const firstKey = Object.keys(layers)[0];
  if (firstKey) {
    const { layer, rows } = layers[firstKey];
    const sample = buildUpsert(layer.table, layer.columns, layer.conflict, layer.update, rows.slice(0, 2));
    console.log(`\nSQL sample (${firstKey}, first 2 rows):`);
    console.log(fixImportedAt(sample.text).slice(0, 1200));
    console.log('values (first row, GeoJSON truncated):', JSON.stringify(sample.values.slice(0, layer.columns.length)).slice(0, 400));
  }

  if (!args.live) {
    console.log('\nSUMMARY (dry-run — nothing written)');
    for (const s of summary) console.log('  ' + s);
    return;
  }

  // ---- live: migrations first, then upserts ----
  const pool = await getGeoPool();
  if (!pool) throw new Error('geo pool unavailable');
  const migrated = await migrateGeo(pool);
  console.log(`migrations applied: ${migrated.applied.length ? migrated.applied.join(', ') : '(none — already up to date)'}`);
  for (const key of Object.keys(layers)) {
    const { layer, rows } = layers[key];
    const n = await upsertAll(pool, layer, rows);
    console.log(`${key}: upserted ${n} rows into ${layer.table}`);
  }
  if (communes) {
    const n = await upsertAll(pool, {
      table: 'geo_communes',
      columns: [{ name: 'name_en' }, { name: 'name_ar' }, { name: 'name_fr' }, { name: 'daira' }, { name: 'source' }],
      conflict: 'name_en',
      update: ['name_ar', 'name_fr', 'daira', 'source', 'imported_at'],
    }, communes.rows);
    console.log(`communes: upserted ${n} rows into geo_communes`);
  }
  if (boundaries) {
    const client = await pool.connect();
    let n = 0;
    try {
      await client.query('BEGIN');
      for (const [geojson, nameEn] of boundaries.rows) {
        const r = await client.query(
          `UPDATE geo_communes SET geom = ${GEOM_POLYGON('$1')}, imported_at = now() WHERE name_en = $2`,
          [geojson, nameEn],
        );
        n += r.rowCount;
      }
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      client.release();
    }
    console.log(`boundaries: updated ${n} commune geometries`);
  }
  if (neighbourhoods) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const ids = new Map(
        (await client.query('SELECT name_en, id FROM geo_communes')).rows.map((r) => [r.name_en, r.id]),
      );
      const source = neighbourhoods.rows[0]?.[4] || '';
      await client.query('DELETE FROM geo_neighbourhoods WHERE source = $1', [source]);
      let n = 0;
      for (const [nameAr, nameFr, commune, geojson] of neighbourhoods.rows) {
        const communeId = ids.get(commune);
        if (!communeId) continue;
        await client.query(
          `INSERT INTO geo_neighbourhoods (name_ar, name_fr, commune_id, geom, source) VALUES ($1, $2, $3, ${GEOM_POLYGON('$4')}, $5)`,
          [nameAr, nameFr, communeId, geojson, source],
        );
        n++;
      }
      await client.query('COMMIT');
      console.log(`neighbourhoods: inserted ${n} rows into geo_neighbourhoods`);
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  }
  console.log('\nSUMMARY (live import complete)');
  for (const s of summary) console.log('  ' + s);
  await closeGeoPool();
}

// Phase 2, Step 5 (28 Dec 2026), 5.1: the boundary mappers and the
// polygon repair expression are exported so the HTTPS import runner
// (~/workspace/geo-import-gen/run-boundaries.mjs — raw Postgres TCP
// is blocked from this VM, so the script's own pg live path cannot
// run here) executes the EXACT same mapping and SQL as this script
// would. main() runs only when the file is executed as a CLI, not
// when it is imported.
export { mapBoundaries, mapNeighbourhoods, GEOM_POLYGON, validatePolygonGeometry };

import { fileURLToPath } from 'node:url';
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error('import-geo failed:', e?.message || e);
    process.exit(1);
  });
}
