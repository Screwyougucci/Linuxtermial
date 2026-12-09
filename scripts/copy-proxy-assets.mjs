import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const root = process.cwd();
const publicRoot = path.join(root, "public");
fs.mkdirSync(publicRoot, { recursive: true });

function packageDirectory(name) {
  return path.dirname(require.resolve(name));
}

function copyTree(source, destination) {
  if (!fs.existsSync(source)) {
    throw new Error(`Proxy asset source does not exist: ${source}`);
  }
  fs.rmSync(destination, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.cpSync(source, destination, { recursive: true });
}

const { scramjetPath } = await import("@mercuryworkshop/scramjet/path");
copyTree(scramjetPath, path.join(publicRoot, "scram"));
copyTree(packageDirectory("@mercuryworkshop/scramjet-controller"), path.join(publicRoot, "controller"));
copyTree(packageDirectory("@mercuryworkshop/scramjet-utils"), path.join(publicRoot, "utils"));
copyTree(packageDirectory("@mercuryworkshop/libcurl-transport"), path.join(publicRoot, "libcurl"));

console.log("Copied Scramjet, controller, utilities, and libcurl browser assets into public/.");
