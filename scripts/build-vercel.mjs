import { cp, mkdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const outDir = join(root, "public-dist");

await rm(outDir, { recursive: true, force: true });
await mkdir(outDir, { recursive: true });

for (const entry of ["index.html", "src", "vendor", "README.md"]) {
  if (entry === "vendor") continue;
  await cp(join(root, entry), join(outDir, entry), { recursive: true });
}

await mkdir(join(outDir, "vendor"), { recursive: true });

const vendoredThree = join(root, "vendor", "three.min.js");
const installedThree = join(root, "node_modules", "three", "build", "three.min.js");

async function exists(path) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

if (await exists(vendoredThree)) {
  await cp(vendoredThree, join(outDir, "vendor", "three.min.js"));
} else if (await exists(installedThree)) {
  await cp(installedThree, join(outDir, "vendor", "three.min.js"));
} else {
  throw new Error("Missing three.min.js. Run npm install or keep vendor/three.min.js for local builds.");
}

console.log("Built static Vercel output in public-dist/");
