import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { strict as assert } from "node:assert";
import { downloadVerifiedArtifact } from "../src/main/app-update-download.ts";
import { installVerifiedUpdate, resolveInstallCapability } from "../src/main/app-update-installer.ts";
import { createAppUpdateService } from "../src/main/app-update-service.ts";
import type { UpdateRelease } from "../src/shared/app-update.ts";

const payload = Buffer.from("shensi-update-bytes");
const digest = createHash("sha256").update(payload).digest("hex");
const directory = await mkdtemp(path.join(tmpdir(), "shensi-update-"));
let port = 0;
const server = createServer((request, response) => {
  if (request.url === "/feed") {
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({
      feedVersion: 1,
      channel: "stable",
      releases: [
        release(`http://127.0.0.1:${port}/Shensi-0.3.1-arm64.dmg`),
        release(`http://127.0.0.1:${port}/Shensi-0.3.1-x64.exe`, { platform: "win32", arch: "x64" })
      ]
    }));
    return;
  }
  if (request.url === "/slow.dmg") {
    response.write(payload.subarray(0, 4));
    return;
  }
  response.setHeader("content-length", String(payload.byteLength));
  response.end(payload);
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
if (!address || typeof address === "string") throw new Error("no port");
port = address.port;

function release(url: string, overrides: Partial<UpdateRelease> = {}): UpdateRelease {
  return {
    releaseSequence: 3, version: "0.3.1", platform: "darwin", arch: "arm64",
    buildManifestSha256: "b".repeat(64), url, sha256: digest, size: payload.byteLength,
    publishedAt: "2026-12-23T00:00:00.000Z", title: "Shensi 0.3.1", notes: "支持软件内一键更新重启。",
    ...overrides
  };
}

const progress: number[] = [];
const saved = await downloadVerifiedArtifact({
  release: release(`http://127.0.0.1:${port}/Shensi-0.3.1-arm64.dmg`),
  directory, allowedHost: "127.0.0.1", allowInsecureLoopback: true,
  onProgress: (value) => progress.push(value.received)
});
assert.equal(saved.sha256, digest);
assert.deepEqual(await readFile(saved.filePath), payload);
assert.ok(progress.at(-1) === payload.byteLength);

await assert.rejects(downloadVerifiedArtifact({
  release: release(`http://127.0.0.1:${port}/Shensi-0.3.1-arm64.dmg`, { sha256: "d".repeat(64) }),
  directory, allowedHost: "127.0.0.1", allowInsecureLoopback: true
}), /hash/);

const controller = new AbortController();
const cancelled = downloadVerifiedArtifact({
  release: release(`http://127.0.0.1:${port}/slow.dmg`, { size: 100, sha256: "e".repeat(64) }),
  directory, allowedHost: "127.0.0.1", allowInsecureLoopback: true, signal: controller.signal
});
controller.abort();
await assert.rejects(cancelled, /cancelled/);

// Capability resolution tests
assert.deepEqual(
  resolveInstallCapability({ platform: "win32", isPackaged: true, execPath: "C:\\Program Files\\Shensi\\Shensi.exe" }),
  { automaticInstallSupported: true, installMode: "auto-exe-installer", targetAppPath: "C:\\Program Files\\Shensi\\Shensi.exe" }
);
assert.equal(
  resolveInstallCapability({ platform: "win32", isPackaged: false, execPath: "node.exe" }).automaticInstallSupported,
  false
);
assert.deepEqual(
  resolveInstallCapability({
    platform: "darwin", isPackaged: true,
    execPath: "/Applications/Shensi.app/Contents/MacOS/Shensi",
    isWritable: () => true
  }),
  { automaticInstallSupported: true, installMode: "auto-dmg-swap", targetAppPath: "/Applications/Shensi.app" }
);
assert.equal(
  resolveInstallCapability({
    platform: "darwin", isPackaged: true,
    execPath: "/Volumes/Shensi/Shensi.app/Contents/MacOS/Shensi",
    isWritable: () => true
  }).automaticInstallSupported,
  false
);
assert.equal(
  resolveInstallCapability({
    platform: "darwin", isPackaged: true,
    execPath: "/private/var/folders/xx/AppTranslocation/abc/d/Shensi.app/Contents/MacOS/Shensi",
    isWritable: () => true
  }).automaticInstallSupported,
  false
);

// macOS DMG swap installer test (verifies manifest digest, spawns detached swapper, calls quitApp)
const fakeAppsRoot = await mkdtemp(path.join(tmpdir(), "shensi-apps-"));
const fakeManifest = Buffer.from("{\"version\":1,\"kind\":\"packaged\"}");
const fakeManifestDigest = createHash("sha256").update(fakeManifest).digest("hex");
let macQuitCalled = false;
const macExecCalls: Array<{ file: string; args: readonly string[] }> = [];
const macSpawnCalls: Array<{ file: string; args: readonly string[] }> = [];
await installVerifiedUpdate({
  filePath: path.join(directory, "Shensi-0.3.1-arm64.dmg"),
  expectedBuildManifestSha256: fakeManifestDigest,
  platform: "darwin",
  capability: {
    automaticInstallSupported: true,
    installMode: "auto-dmg-swap",
    targetAppPath: path.join(fakeAppsRoot, "Shensi.app")
  },
  currentPid: 99999,
  quitApp: () => { macQuitCalled = true; },
  execFileImpl: async (file, args) => {
    macExecCalls.push({ file, args });
    if (file === "hdiutil" && args[0] === "attach") {
      const mountPoint = args[args.indexOf("-mountpoint") + 1]!;
      const resourcesDir = path.join(mountPoint, "Shensi.app", "Contents", "Resources");
      await mkdir(resourcesDir, { recursive: true });
      await writeFile(path.join(resourcesDir, "desktop-build-manifest.json"), fakeManifest);
    }
    return { stdout: "", stderr: "" };
  },
  spawnImpl: ((file: string, args: readonly string[]) => {
    macSpawnCalls.push({ file, args });
    return { unref() {} } as any;
  }) as any,
  tempRoot: fakeAppsRoot
});
assert.equal(macQuitCalled, true);
assert.equal(macExecCalls.some((c) => c.file === "hdiutil" && c.args[0] === "attach"), true);
assert.equal(macExecCalls.some((c) => c.file === "ditto"), true);
assert.equal(macExecCalls.some((c) => c.file === "hdiutil" && c.args[0] === "detach"), true);
assert.equal(macSpawnCalls[0]?.file, "/bin/sh");

// Tampered manifest inside DMG must be rejected before ditto/spawn
await assert.rejects(
  installVerifiedUpdate({
    filePath: path.join(directory, "Shensi-0.3.1-arm64.dmg"),
    expectedBuildManifestSha256: "f".repeat(64),
    platform: "darwin",
    capability: {
      automaticInstallSupported: true,
      installMode: "auto-dmg-swap",
      targetAppPath: path.join(fakeAppsRoot, "Shensi.app")
    },
    quitApp: () => { throw new Error("must not quit on mismatch"); },
    execFileImpl: async (file, args) => {
      if (file === "hdiutil" && args[0] === "attach") {
        const mountPoint = args[args.indexOf("-mountpoint") + 1]!;
        const resourcesDir = path.join(mountPoint, "Shensi.app", "Contents", "Resources");
        await mkdir(resourcesDir, { recursive: true });
        await writeFile(path.join(resourcesDir, "desktop-build-manifest.json"), fakeManifest);
      }
      return { stdout: "", stderr: "" };
    },
    tempRoot: fakeAppsRoot
  }),
  /manifest_mismatch|不匹配/
);

// Windows auto installer spawns hidden PowerShell updater and quits
let winQuitCalled = false;
const winSpawnCalls: Array<{ file: string; args: readonly string[] }> = [];
await installVerifiedUpdate({
  filePath: path.join(directory, "Shensi-0.3.1-x64.exe"),
  expectedBuildManifestSha256: fakeManifestDigest,
  platform: "win32",
  capability: {
    automaticInstallSupported: true,
    installMode: "auto-exe-installer",
    targetAppPath: "C:\\Users\\Test\\AppData\\Local\\Programs\\Shensi\\Shensi.exe"
  },
  currentPid: 88888,
  quitApp: () => { winQuitCalled = true; },
  spawnImpl: ((file: string, args: readonly string[]) => {
    winSpawnCalls.push({ file, args });
    return { unref() {} } as any;
  }) as any,
  tempRoot: fakeAppsRoot
});
assert.equal(winQuitCalled, true);
assert.equal(winSpawnCalls[0]?.file, "powershell.exe");
assert.ok(winSpawnCalls[0]?.args.includes("-InstallerPath"));

// Service auto-install & silent check flow
let installedCalledWith = "";
const service = createAppUpdateService({
  installed: { version: "0.3.0", releaseSequence: 2, platform: "darwin", arch: "arm64", buildManifestSha256: "a".repeat(64) },
  directory, feedUrl: `http://127.0.0.1:${address.port}/feed`, allowedHost: "127.0.0.1", allowInsecureLoopback: true,
  automaticInstallSupported: true, installMode: "auto-dmg-swap",
  install: async ({ filePath }) => { installedCalledWith = filePath; },
  reveal: async (filePath) => { revealed = filePath; }
});
let revealed = "";
const available = await service.check({ silent: true });
assert.equal(available.phase, "available");
assert.equal(available.automaticInstallSupported, true);
const verified = await service.download();
assert.equal(verified.phase, "verified");
assert.match(verified.instructions ?? "", /立即安装并重启/);
const installing = await service.install();
assert.equal(installing.phase, "installing");
assert.match(installedCalledWith, /Shensi-0\.3\.1-arm64\.dmg$/u);
await service.reveal();
assert.match(revealed, /Shensi-0\.3\.1-arm64\.dmg$/u);

// Windows service flow
let winInstalledPath = "";
const winService = createAppUpdateService({
  installed: { version: "0.3.0", releaseSequence: 2, platform: "win32", arch: "x64", buildManifestSha256: "a".repeat(64) },
  directory, feedUrl: `http://127.0.0.1:${address.port}/feed`, allowedHost: "127.0.0.1", allowInsecureLoopback: true,
  automaticInstallSupported: true, installMode: "auto-exe-installer",
  install: async ({ filePath }) => { winInstalledPath = filePath; }
});
const winAvailable = await winService.check();
assert.equal(winAvailable.phase, "available");
assert.equal(winAvailable.installMode, "auto-exe-installer");
const winVerified = await winService.download();
assert.equal(winVerified.phase, "verified");
const winInstalling = await winService.install();
assert.equal(winInstalling.phase, "installing");
assert.match(winInstalledPath, /Shensi-0\.3\.1-x64\.exe$/u);

// Silent startup check must NOT transition to failed when offline
let checkAttempts = 0;
const retryService = createAppUpdateService({
  installed: { version: "0.3.0", releaseSequence: 2, platform: "darwin", arch: "arm64", buildManifestSha256: "a".repeat(64) },
  directory, feedUrl: `http://127.0.0.1:${address.port}/feed`, allowedHost: "127.0.0.1", allowInsecureLoopback: true,
  fetchImpl: async (...args) => {
    checkAttempts += 1;
    if (checkAttempts <= 2) throw new Error("offline");
    return fetch(...args);
  }
});
const silentOffline = await retryService.check({ silent: true });
assert.equal(silentOffline.phase, "idle");
const failedCheck = await retryService.check();
assert.equal(failedCheck.phase, "failed");
const recoveredCheck = await retryService.retry();
assert.equal(recoveredCheck.phase, "available");

server.close();
await rm(directory, { recursive: true, force: true });
await rm(fakeAppsRoot, { recursive: true, force: true });
console.log(JSON.stringify({ ok: true, suite: "app-update-download" }));
