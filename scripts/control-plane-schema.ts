#!/usr/bin/env bun
// #111 / #1162: write or check the generated JSON Schema of the daemon's
// control plane (RPC methods and event envelopes).
//
//   bun run scripts/control-plane-schema.ts --write   regenerate the file
//   bun run scripts/control-plane-schema.ts --check   exit 1 when it is stale
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { renderControlPlaneSchema } from "../packages/contracts/src/controlPlaneSchema";

const TARGET = path.resolve(
  import.meta.dir,
  "../packages/contracts/schema/control-plane.schema.json",
);

const mode = process.argv[2];
const expected = renderControlPlaneSchema();

if (mode === "--write") {
  writeFileSync(TARGET, expected);
  console.log(`wrote ${path.relative(process.cwd(), TARGET)}`);
} else if (mode === "--check") {
  let actual = "";
  try {
    actual = readFileSync(TARGET, "utf8");
  } catch {
    // Missing counts as stale.
  }
  if (actual !== expected) {
    console.error(
      `${path.relative(process.cwd(), TARGET)} is stale: run bun run scripts/control-plane-schema.ts --write`,
    );
    process.exit(1);
  }
  console.log("control-plane schema is up to date");
} else {
  console.error("usage: control-plane-schema.ts --write | --check");
  process.exit(2);
}
