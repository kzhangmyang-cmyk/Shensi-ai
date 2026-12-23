import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { copyFile, mkdir, readdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const desktopRoot = path.resolve(scriptDirectory, "..");
const repositoryRoot = path.resolve(desktopRoot, "..");
const outputRoot = path.join(repositoryRoot, "dist", "desktop", "windows");
const mode = process.argv[2] ?? "development";

if (process.platform !== "win32") {
  console.error("error: Windows packaging requires win32");
  process.exit(1);
}

function run(executable, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, {
      cwd: options.cwd ?? repositoryRoot,
      env: options.env ?? process.env,
      shell: options.shell ?? false,
      stdio: "inherit",
    });
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`${path.basename(executable)} failed (${code ?? signal ?? "unknown"})`));
    });
  });
}

const env = {
  ...process.env,
  SHENSI_PACKAGE_MODE: mode,
  ...(mode === "development" ? { CSC_IDENTITY_AUTO_DISCOVERY: "false" } : {}),
};

await run(process.execPath, [path.join(scriptDirectory, "check-package-environment.mjs"), mode], { env });

try {
  await stat(outputRoot);
  const stamp = new Date().toISOString().replace(/[-:TZ.]/gu, "").slice(0, 14);
  await rename(outputRoot, `${outputRoot}.previous-${stamp}`);
} catch {
  // Output root does not exist yet.
}
await mkdir(outputRoot, { recursive: true });

await run(process.execPath, [path.join(scriptDirectory, "generate-win-icon.mjs")], { env });

const pnpmCmd = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
await run(pnpmCmd, ["desktop:build:renderer"], { env, shell: process.platform === "win32" });
await run(pnpmCmd, ["desktop:build:main"], { env, shell: process.platform === "win32" });
await run(process.execPath, [path.join(scriptDirectory, "build-sidecar.mjs")], { env });
await run(process.execPath, [path.join(scriptDirectory, "write-runtime-config.mjs")], { env });

const builderCli = path.join(desktopRoot, "node_modules", "electron-builder", "cli.js");
await run(process.execPath, [builderCli, "--config", "electron-builder.win.yml", "--win", "nsis", "--x64"], {
  cwd: desktopRoot,
  env,
});

const unpackedDir = path.join(outputRoot, "win-unpacked");
await run(process.execPath, [path.join(scriptDirectory, "verify-windows-package.mjs"), unpackedDir, mode], { env });

const manifestSource = path.join(unpackedDir, "resources", "desktop-build-manifest.json");
const configSource = path.join(unpackedDir, "resources", "desktop-config.json");
const manifestBytes = await readFile(manifestSource);
const manifestSha256 = createHash("sha256").update(manifestBytes).digest("hex");
await copyFile(manifestSource, path.join(outputRoot, "desktop-build-manifest.json"));
await copyFile(configSource, path.join(outputRoot, "desktop-config.json"));
await writeFile(path.join(outputRoot, "desktop-build-manifest.sha256.txt"), `${manifestSha256}\n`, "utf8");

const entries = (await readdir(outputRoot)).filter((name) => name.toLowerCase().endsWith(".exe")).sort();
if (entries.length !== 1) {
  throw new Error(`expected exactly one Windows .exe installer in ${outputRoot}, found ${entries.length}`);
}
const installerName = entries[0];
const installerBytes = await readFile(path.join(outputRoot, installerName));
const installerSha256 = createHash("sha256").update(installerBytes).digest("hex");
await writeFile(path.join(outputRoot, "SHA256SUMS"), `${installerSha256}  ${installerName}\n`, "utf8");

console.log(JSON.stringify({
  ok: true,
  installer: installerName,
  installerSha256,
  installerSize: installerBytes.byteLength,
  buildManifestSha256: manifestSha256,
}));
