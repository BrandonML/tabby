import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createZipBuffer } from "./zip.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

export class ReleaseError extends Error {}

function detectIndent(raw) {
  const match = raw.match(/\n([ \t]+)\S/);
  return match ? match[1] : "  ";
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function writeJsonVersion(filePath, version) {
  const raw = fs.readFileSync(filePath, "utf8");
  const indent = detectIndent(raw);
  const trailingNewline = raw.endsWith("\n");
  const data = JSON.parse(raw);
  data.version = version;
  const serialized = JSON.stringify(data, null, indent) + (trailingNewline ? "\n" : "");
  fs.writeFileSync(filePath, serialized);
}

// extension/config.js stays pointed at localhost in the repo itself, so local
// dev and the test suite (which asserts fetch calls hit localhost:8787) never
// need touching — only the staged copy that actually gets zipped is rewritten
// to the real backend, right before packaging.
function writeBackendUrl(filePath, backendUrl) {
  const raw = fs.readFileSync(filePath, "utf8");
  const updated = raw.replace(
    /export const BACKEND_URL = ".*?";/,
    `export const BACKEND_URL = "${backendUrl}";`
  );
  if (updated === raw) {
    throw new ReleaseError(`Could not find a BACKEND_URL constant to update in ${filePath}`);
  }
  fs.writeFileSync(filePath, updated);
}

function collectFiles(dir, baseDir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectFiles(fullPath, baseDir, out);
    } else if (entry.isFile()) {
      out.push({
        name: path.relative(baseDir, fullPath).split(path.sep).join("/"),
        data: fs.readFileSync(fullPath)
      });
    }
  }
  return out;
}

function parseBackendUrl(backendUrl, usage) {
  if (!backendUrl || !/^https:\/\/.+/.test(backendUrl)) {
    throw new ReleaseError(
      `${usage}. Got backendUrl: ${backendUrl ?? "(none)"} (must start with https://)`
    );
  }
}

/**
 * Stages manifest.json, favicon.ico and extension/ (with the production
 * BACKEND_URL injected into the staged copy only) and writes dist/v<version>.zip,
 * where <version> is whatever manifest.json currently says. Does not bump
 * versions, so it is safe to run on a tag checkout in CI.
 */
export function buildZip(backendUrl, rootDir = ROOT) {
  const manifestPath = path.join(rootDir, "manifest.json");
  const extensionDir = path.join(rootDir, "extension");
  const faviconPath = path.join(rootDir, "favicon.ico");
  const distDir = path.join(rootDir, "dist");
  const version = readJson(manifestPath).version;

  const stagingDir = fs.mkdtempSync(path.join(os.tmpdir(), "tabby-release-"));
  try {
    fs.copyFileSync(manifestPath, path.join(stagingDir, "manifest.json"));
    fs.copyFileSync(faviconPath, path.join(stagingDir, "favicon.ico"));
    fs.cpSync(extensionDir, path.join(stagingDir, "extension"), { recursive: true });
    writeBackendUrl(path.join(stagingDir, "extension", "config.js"), backendUrl);

    const entries = collectFiles(stagingDir, stagingDir);
    const zipBuffer = createZipBuffer(entries);

    fs.mkdirSync(distDir, { recursive: true });
    const zipPath = path.join(distDir, `v${version}.zip`);
    fs.writeFileSync(zipPath, zipBuffer);

    return zipPath;
  } finally {
    fs.rmSync(stagingDir, { recursive: true, force: true });
  }
}

export function run(argv, rootDir = ROOT) {
  const version = argv[2];
  const backendUrl = argv[3];
  const usage =
    "Usage: npm run release <version> <backendUrl> (e.g. npm run release 0.2.0 https://tabby-api.example.com)";
  if (!version || !/^\d+\.\d+\.\d+$/.test(version)) {
    throw new ReleaseError(`${usage}. Got version: ${version ?? "(none)"}`);
  }
  parseBackendUrl(backendUrl, usage);

  const manifestPath = path.join(rootDir, "manifest.json");
  const packagePath = path.join(rootDir, "package.json");

  writeJsonVersion(manifestPath, version);
  writeJsonVersion(packagePath, version);

  const manifestVersion = readJson(manifestPath).version;
  const packageVersion = readJson(packagePath).version;
  if (manifestVersion !== version || packageVersion !== version) {
    throw new ReleaseError(
      `Version mismatch after write: manifest.json=${manifestVersion}, package.json=${packageVersion}, expected=${version}`
    );
  }

  return buildZip(backendUrl, rootDir);
}

/** CLI for CI: build the zip for the version already in manifest.json. */
export function runBuildOnly(argv, rootDir = ROOT) {
  const backendUrl = argv[2];
  parseBackendUrl(backendUrl, "Usage: npm run release:zip -- <backendUrl>");
  return buildZip(backendUrl, rootDir);
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  try {
    // `--zip-only <backendUrl>` builds without bumping versions (used by release-zip.yml).
    const zipOnly = process.argv[2] === "--zip-only";
    const zipPath = zipOnly ? runBuildOnly(process.argv.slice(1)) : run(process.argv);
    console.log(`[release] Wrote ${zipPath}`);
  } catch (error) {
    console.error(`[release] ${error.message}`);
    process.exit(1);
  }
}
