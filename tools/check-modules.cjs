#!/usr/bin/env node
/*
 * Validates modular frontend package descriptors (src/pages/<pkg>/module.json):
 *  - required contract fields (id, name, category, safetyClass, entry, assets)
 *  - every declared asset exists on disk and is registered in web-assets.json
 *  - no asset is claimed by more than one module package
 */
"use strict";

const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const PAGES_DIR = path.join(ROOT, "src", "pages");
const VALID_SAFETY = new Set([
  "SAFE_SUPERVISED",
  "SAFE_FLEET",
  "READ_ONLY",
  "SIM_ISOLATED",
  "UNSAFE_DIRECT",
  "UNSAFE_BENCH_ONLY",
]);

function validateModules() {
  const webAssets = new Set(
    JSON.parse(fs.readFileSync(path.join(ROOT, "web-assets.json"), "utf8"))
  );
  const entries = fs
    .readdirSync(PAGES_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => path.join(PAGES_DIR, d.name, "module.json"))
    .filter((p) => fs.existsSync(p));

  if (!entries.length) {
    throw new Error("No src/pages/*/module.json descriptors found");
  }

  const seenIds = new Set();
  const owners = new Map();
  const modules = [];

  for (const manifestPath of entries) {
    const spec = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    for (const key of ["id", "name", "category", "safetyClass", "entry", "assets"]) {
      if (!(key in spec)) {
        throw new Error(`${manifestPath}: missing required field '${key}'`);
      }
    }
    if (seenIds.has(spec.id)) {
      throw new Error(`Duplicate module id '${spec.id}'`);
    }
    seenIds.add(spec.id);
    if (!VALID_SAFETY.has(spec.safetyClass)) {
      throw new Error(`${manifestPath}: invalid safetyClass '${spec.safetyClass}'`);
    }
    if (!Array.isArray(spec.assets) || !spec.assets.length) {
      throw new Error(`${manifestPath}: assets must be a non-empty array`);
    }
    for (const asset of spec.assets) {
      const abs = path.join(ROOT, asset);
      if (!fs.existsSync(abs)) {
        throw new Error(`${manifestPath}: declared asset missing on disk: ${asset}`);
      }
      if (!webAssets.has(asset)) {
        throw new Error(`${manifestPath}: asset missing from web-assets.json: ${asset}`);
      }
      if (owners.has(asset)) {
        throw new Error(`Asset '${asset}' claimed by both '${owners.get(asset)}' and '${spec.id}'`);
      }
      owners.set(asset, spec.id);
    }
    modules.push(spec);
  }
  return modules;
}

module.exports = { validateModules };

if (require.main === module) {
  try {
    const list = validateModules();
    console.log(`OK: ${list.length} modular frontend packages validated.`);
  } catch (err) {
    console.error(err.message || String(err));
    process.exit(1);
  }
}
