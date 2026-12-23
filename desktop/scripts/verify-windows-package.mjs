import { createHash } from "node:crypto";
import { lstat, readdir, readFile, readlink, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { listPackage } from "@electron/asar";
import { findDeveloperAbsolutePath, isReviewedVendorPathExample } from "./package-content-policy.mjs";
import { normalizePackageMode, validatePackagedRuntimeConfig } from "./release-policy.mjs";
import { readDesktopBuildIdentity } from "../dist/main/desktop-build-identity.js";

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const desktopRoot = path.resolve(scriptDirectory, "..");
const appDir = path.resolve(process.argv[2]
  ?? path.join(desktopRoot, "..", "dist", "desktop", "windows", "win-unpacked"));
const packageMode = normalizePackageMode(process.argv[3]);

const appReal = await realpath(appDir);
const resources = path.join(appReal, "resources");
const asarPath = path.join(resources, "app.asar");
const sidecarRoot = path.join(resources, "sidecar");
const sidecarInternal = path.join(sidecarRoot, "_internal");
const CFO_GREETING_ASSET_FILENAME = "startup-greeting-qwen35-tina-v1.wav";
const CFO_GREETING_ASSET_SHA256 = "78340a80314916b19bbb7cac6a85dcb2b1f512df1d7e00b8adc33ce9ab4b2ffd";
const cfoGreetingAsset = path.join(resources, "audio", CFO_GREETING_ASSET_FILENAME);
const toPosix = (value) => value.split(path.sep).join("/");

validatePackagedRuntimeConfig(
  JSON.parse(await readFile(path.join(resources, "desktop-config.json"), "utf8")),
  packageMode === "release",
);

const required = [
  path.join(appReal, "Shensi.exe"),
  asarPath,
  path.join(resources, "desktop-build-manifest.json"),
  path.join(resources, "desktop-config.json"),
  path.join(resources, "frontend", "index.html"),
  path.join(resources, "sidecar", "shensi-sidecar.exe"),
  path.join(resources, "playwright"),
  cfoGreetingAsset,
  path.join(resources, "licenses", "MediaCrawler-LICENSE"),
  path.join(sidecarInternal, "shensi_adapter", "vendor", "douyin_spider", "utils", "mstoken_profile.json"),
  path.join(sidecarInternal, "shensi_adapter", "vendor", "douyin_spider", "utils", "mstoken_common_profile.json"),
  path.join(sidecarInternal, "libs", "stealth.min.js"),
  path.join(sidecarInternal, "libs", "douyin.js"),
  path.join(sidecarInternal, "playwright", "driver", "node.exe"),
  path.join(sidecarInternal, "playwright", "driver", "package", "package.json"),
  path.join(sidecarInternal, "certifi", "cacert.pem"),
];
for (const candidate of required) await stat(candidate);
const buildManifestSha256 = await readDesktopBuildIdentity(resources);

const cfoGreetingBytes = await readFile(cfoGreetingAsset);
if (cfoGreetingBytes.length !== 126_764
  || cfoGreetingBytes.subarray(0, 4).toString("ascii") !== "RIFF"
  || cfoGreetingBytes.subarray(8, 12).toString("ascii") !== "WAVE") {
  throw new Error("packaged startup greeting is not the validated WAV asset");
}
const cfoGreetingDigest = createHash("sha256").update(cfoGreetingBytes).digest("hex");
if (cfoGreetingDigest !== CFO_GREETING_ASSET_SHA256) {
  throw new Error("packaged startup greeting digest mismatch");
}

const asarEntries = listPackage(asarPath, { isPack: false }).map((entry) => entry.replaceAll("\\", "/"));
for (const requiredEntry of ["/dist/main/main.js", "/dist/preload/preload.cjs"]) {
  if (!asarEntries.includes(requiredEntry)) {
    throw new Error(`required packaged entry missing: ${requiredEntry}`);
  }
}
if (asarEntries.includes("/dist/preload/preload.js")) {
  throw new Error("unsafe ESM preload entry was packaged");
}

const forbiddenName = /(?:^|[-_.])(novnc|xvfb|x11vnc|websockify|redis-server|mysqld|mysqld-safe)(?:[-_.]|$)/iu;
const forbiddenSecret = /^(?:\.env(?:\..*)?|sidecar-token(?:-.*)?|service-secret|cookies?\.json)$/iu;
const forbiddenSecretExtension = /(?:\.p12|\.p8|\.key|\.pem)$/iu;
const windowsHomePath = /[A-Za-z]:\\Users\\(?![$%{*?])[\p{L}\p{N}._-]+(?:\\|$)/u;
const queue = [appReal];
let entries = 0;
const packagedFiles = [];
while (queue.length > 0) {
  const directory = queue.pop();
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    entries += 1;
    if (entries > 200_000) throw new Error("package verification entry cap exceeded");
    const candidate = path.join(directory, entry.name);
    if (forbiddenName.test(entry.name)) throw new Error(`forbidden packaged component: ${entry.name}`);
    if (entry.name === ".links") throw new Error("Playwright SDK garbage-collection links must not be packaged");
    if (forbiddenSecret.test(entry.name)) throw new Error(`secret-like artifact: ${entry.name}`);
    if (forbiddenSecretExtension.test(entry.name)
      && candidate !== path.join(sidecarInternal, "certifi", "cacert.pem")) {
      throw new Error(`private-key-like artifact: ${entry.name}`);
    }
    const metadata = await lstat(candidate);
    if (metadata.isSymbolicLink()) {
      const linkTarget = await readlink(candidate);
      const leakedPath = findDeveloperAbsolutePath(linkTarget) ?? windowsHomePath.exec(linkTarget)?.[0] ?? null;
      if (leakedPath) {
        throw new Error(`developer absolute path leaked in packaged symlink target (${leakedPath}): ${path.relative(appReal, candidate)}`);
      }
      const target = await realpath(candidate);
      if (target !== appReal && !target.startsWith(`${appReal}${path.sep}`)) {
        throw new Error(`package symlink escapes the app: ${candidate}`);
      }
    } else if (metadata.isDirectory()) queue.push(candidate);
    else if (metadata.isFile()) packagedFiles.push(candidate);
  }
}

function onePackagedFile(description, predicate) {
  const matches = packagedFiles.filter(predicate);
  if (matches.length !== 1) throw new Error(`expected one ${description}, found ${matches.length}`);
  return matches[0];
}

onePackagedFile("Playwright package metadata", (candidate) =>
  candidate.startsWith(`${sidecarInternal}${path.sep}`)
    && /playwright-[^/]+\.dist-info\/METADATA$/u.test(toPosix(candidate)));
onePackagedFile("certifi package metadata", (candidate) =>
  candidate.startsWith(`${sidecarInternal}${path.sep}`)
    && /certifi-[^/]+\.dist-info\/METADATA$/u.test(toPosix(candidate)));

const browserExecutable = onePackagedFile("bundled Chromium executable", (candidate) =>
  candidate.startsWith(`${path.join(resources, "playwright")}${path.sep}`)
    && /chromium-\d+\/chrome-win(?:64)?\/chrome\.exe$/u.test(toPosix(candidate)));

for (const [description, executable] of [
  ["packaged Sidecar", path.join(resources, "sidecar", "shensi-sidecar.exe")],
  ["bundled Playwright Node", path.join(sidecarInternal, "playwright", "driver", "node.exe")],
  ["bundled Chromium", browserExecutable],
]) {
  const details = await stat(executable);
  if (!details.isFile()) throw new Error(`${description} is missing`);
  const resolved = await realpath(executable);
  if (resolved !== resources && !resolved.startsWith(`${resources}${path.sep}`)) {
    throw new Error(`${description} escapes packaged resources`);
  }
  const header = (await readFile(executable)).subarray(0, 2).toString("ascii");
  if (header !== "MZ") throw new Error(`${description} is not a valid Windows PE executable`);
}

const index = await readFile(path.join(resources, "frontend", "index.html"), "utf8");
if (!index.includes("<html")) throw new Error("packaged renderer is invalid");

for (const candidate of packagedFiles) {
  const details = await stat(candidate);
  if (details.size > 2_000_000) continue;
  const bytes = await readFile(candidate);
  if (bytes.includes(0)) continue;
  let text;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { continue; }
  const relPosix = toPosix(path.relative(resources, candidate));
  const leakedPath = findDeveloperAbsolutePath(text) ?? windowsHomePath.exec(text)?.[0] ?? null;
  if (leakedPath && !isReviewedVendorPathExample(relPosix, bytes)) {
    throw new Error(`developer absolute path leaked in packaged file content (${leakedPath}): ${path.relative(appReal, candidate)}`);
  }
}

console.log(JSON.stringify({
  ok: true,
  appDir: appReal,
  entries,
  architecture: "x64",
  buildManifestSha256,
  browserExecutable: toPosix(path.relative(resources, browserExecutable)),
}));
