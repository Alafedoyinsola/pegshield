// Build every PegShield contract to optimized wasm and copy it to ./wasm.
//
// The contract crates declare only `crate-type = ["lib"]`. With "cdylib" in the
// manifest, native test builds that link one contract crate into another fail
// on Windows/GNU ("export ordinal too large"). `stellar contract build` adds
// `--crate-type=cdylib` itself, but only for packages named with `--package`.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";

const PACKAGES = ["scenario-feed", "peg-oracle", "cover-pool", "test-faucet"];
const root = resolve(import.meta.dirname, "..");
const targetDir = process.env.CARGO_TARGET_DIR ?? join(root, "target");
const outDir = join(root, "wasm");
mkdirSync(outDir, { recursive: true });

for (const pkg of PACKAGES) {
  console.log(`\n▶ building ${pkg}`);
  execFileSync("stellar", ["contract", "build", "--package", pkg], {
    cwd: root,
    stdio: "inherit",
  });
  const file = `${pkg.replaceAll("-", "_")}.wasm`;
  copyFileSync(join(targetDir, "wasm32v1-none", "release", file), join(outDir, file));
  console.log(`  → wasm/${file}`);
}
