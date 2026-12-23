import { execFile as execFileCallback, spawn as spawnCallback } from "node:child_process";
import { createHash } from "node:crypto";
import { accessSync, constants as fsConstants } from "node:fs";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { DesktopPlatform, UpdateInstallMode } from "../shared/app-update.ts";

const execFileAsync = promisify(execFileCallback);

export interface InstallCapability {
  automaticInstallSupported: boolean;
  installMode: UpdateInstallMode;
  targetAppPath: string | null;
}

export class UpdateInstallError extends Error {
  constructor(readonly code: "unsupported" | "manifest_mismatch" | "mount_failed" | "spawn_failed", message?: string) {
    super(message ?? code);
  }
}

export function resolveMacBundlePath(execPath: string): string | null {
  const normalized = path.resolve(execPath);
  const marker = `${path.sep}Contents${path.sep}MacOS${path.sep}`;
  const index = normalized.indexOf(marker);
  if (index <= 0) return null;
  const bundle = normalized.slice(0, index);
  return bundle.endsWith(".app") ? bundle : null;
}

function defaultWritable(targetPath: string): boolean {
  try {
    accessSync(targetPath, fsConstants.W_OK);
    return true;
  } catch {
    return false;
  }
}

export function resolveInstallCapability(input: {
  platform: string;
  isPackaged: boolean;
  execPath: string;
  isWritable?: (targetPath: string) => boolean;
}): InstallCapability {
  const checkWritable = input.isWritable ?? defaultWritable;
  if (input.platform === "win32") {
    if (input.isPackaged && input.execPath.toLowerCase().endsWith(".exe")) {
      return {
        automaticInstallSupported: true,
        installMode: "auto-exe-installer",
        targetAppPath: input.execPath
      };
    }
    return {
      automaticInstallSupported: false,
      installMode: "manual-exe",
      targetAppPath: null
    };
  }

  if (input.platform === "darwin") {
    const bundlePath = input.isPackaged ? resolveMacBundlePath(input.execPath) : null;
    const isReadOnlyLocation = !bundlePath
      || bundlePath.startsWith("/Volumes/")
      || bundlePath.includes("/AppTranslocation/");
    if (bundlePath && !isReadOnlyLocation && checkWritable(bundlePath) && checkWritable(path.dirname(bundlePath))) {
      return {
        automaticInstallSupported: true,
        installMode: "auto-dmg-swap",
        targetAppPath: bundlePath
      };
    }
    return {
      automaticInstallSupported: false,
      installMode: "manual-dmg",
      targetAppPath: null
    };
  }

  return {
    automaticInstallSupported: false,
    installMode: "manual-dmg",
    targetAppPath: null
  };
}

export interface InstallVerifiedUpdateOptions {
  filePath: string;
  expectedBuildManifestSha256: string;
  platform: DesktopPlatform;
  capability: InstallCapability;
  currentPid?: number;
  quitApp: () => void;
  openInstaller?: (filePath: string) => Promise<void>;
  execFileImpl?: (file: string, args: readonly string[]) => Promise<{ stdout: string; stderr: string }>;
  spawnImpl?: typeof spawnCallback;
  tempRoot?: string;
}

const MAC_SWAP_SCRIPT = `
OLD_PID="$1"
TARGET="$2"
STAGING="$3"
BACKUP="$4"
i=0
while kill -0 "$OLD_PID" 2>/dev/null && [ "$i" -lt 150 ]; do
  sleep 0.2
  i=$((i + 1))
done
rm -rf "$BACKUP"
if mv "$TARGET" "$BACKUP"; then
  if mv "$STAGING" "$TARGET"; then
    rm -rf "$BACKUP"
    open -a "$TARGET"
    exit 0
  else
    mv "$BACKUP" "$TARGET" 2>/dev/null || true
    rm -rf "$STAGING"
    exit 1
  fi
fi
rm -rf "$STAGING"
exit 1
`.trim();

const WIN_UPDATE_SCRIPT = `
param(
  [Parameter(Mandatory=$true)][int]$OldPid,
  [Parameter(Mandatory=$true)][string]$InstallerPath,
  [Parameter(Mandatory=$true)][string]$TargetExePath,
  [Parameter(Mandatory=$true)][string]$SelfScriptPath
)
$ErrorActionPreference = 'SilentlyContinue'
for ($i = 0; $i -lt 150; $i++) {
  if (-not (Get-Process -Id $OldPid -ErrorAction SilentlyContinue)) { break }
  Start-Sleep -Milliseconds 200
}
$proc = Start-Process -FilePath $InstallerPath -ArgumentList '/S' -Wait -PassThru
if ($proc -and $proc.ExitCode -eq 0 -and (Test-Path -LiteralPath $TargetExePath)) {
  Start-Process -FilePath $TargetExePath
} else {
  Start-Process -FilePath $InstallerPath
}
Remove-Item -LiteralPath $SelfScriptPath -Force -ErrorAction SilentlyContinue
`.trim();

export async function installVerifiedUpdate(options: InstallVerifiedUpdateOptions): Promise<void> {
  const { capability, filePath, expectedBuildManifestSha256 } = options;
  if (!capability.automaticInstallSupported || !capability.targetAppPath) {
    if (options.openInstaller) {
      await options.openInstaller(filePath);
      return;
    }
    throw new UpdateInstallError("unsupported");
  }

  const currentPid = options.currentPid ?? process.pid;
  const execRun = options.execFileImpl
    ?? ((file: string, args: readonly string[]) => execFileAsync(file, [...args], { encoding: "utf8" }));
  const spawnRun = options.spawnImpl ?? spawnCallback;
  const tempBase = options.tempRoot ?? tmpdir();

  if (capability.installMode === "auto-exe-installer") {
    const helperDir = await mkdtemp(path.join(tempBase, "shensi-win-updater-"));
    const scriptPath = path.join(helperDir, "apply-update.ps1");
    await writeFile(scriptPath, WIN_UPDATE_SCRIPT, { encoding: "utf8", mode: 0o600 });
    try {
      const child = spawnRun("powershell.exe", [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy", "Bypass",
        "-WindowStyle", "Hidden",
        "-File", scriptPath,
        "-OldPid", String(currentPid),
        "-InstallerPath", filePath,
        "-TargetExePath", capability.targetAppPath,
        "-SelfScriptPath", scriptPath
      ], {
        detached: true,
        stdio: "ignore",
        windowsHide: true
      });
      child.unref();
    } catch (error) {
      await rm(helperDir, { recursive: true, force: true }).catch(() => undefined);
      throw new UpdateInstallError("spawn_failed", error instanceof Error ? error.message : "spawn_failed");
    }
    options.quitApp();
    return;
  }

  if (capability.installMode === "auto-dmg-swap") {
    const mountDir = await mkdtemp(path.join(tempBase, "shensi-dmg-mount-"));
    const targetApp = capability.targetAppPath;
    const parentDir = path.dirname(targetApp);
    const stamp = `${currentPid}-${Date.now()}`;
    const stagingApp = path.join(parentDir, `.Shensi.app.update-${stamp}`);
    const backupApp = path.join(parentDir, `.Shensi.app.backup-${stamp}`);
    let mounted = false;
    try {
      await execRun("hdiutil", ["attach", "-nobrowse", "-readonly", "-mountpoint", mountDir, filePath]);
      mounted = true;
      const mountedApp = path.join(mountDir, "Shensi.app");
      const appStat = await stat(mountedApp).catch(() => null);
      if (!appStat?.isDirectory()) {
        throw new UpdateInstallError("mount_failed", "DMG 中未找到 Shensi.app");
      }
      const manifestPath = path.join(mountedApp, "Contents", "Resources", "desktop-build-manifest.json");
      const manifestBytes = await readFile(manifestPath).catch(() => null);
      if (!manifestBytes) {
        throw new UpdateInstallError("manifest_mismatch", "安装包缺少构建身份清单");
      }
      const actualDigest = createHash("sha256").update(manifestBytes).digest("hex");
      if (actualDigest !== expectedBuildManifestSha256) {
        throw new UpdateInstallError("manifest_mismatch", "安装包构建摘要与发布清单不匹配");
      }
      await rm(stagingApp, { recursive: true, force: true }).catch(() => undefined);
      await execRun("ditto", [mountedApp, stagingApp]);
    } catch (error) {
      await rm(stagingApp, { recursive: true, force: true }).catch(() => undefined);
      if (error instanceof UpdateInstallError) throw error;
      throw new UpdateInstallError("mount_failed", error instanceof Error ? error.message : "mount_failed");
    } finally {
      if (mounted) {
        await execRun("hdiutil", ["detach", "-force", mountDir]).catch(() => undefined);
      }
      await rm(mountDir, { recursive: true, force: true }).catch(() => undefined);
    }

    try {
      const child = spawnRun("/bin/sh", [
        "-c",
        MAC_SWAP_SCRIPT,
        "shensi-updater",
        String(currentPid),
        targetApp,
        stagingApp,
        backupApp
      ], {
        detached: true,
        stdio: "ignore"
      });
      child.unref();
    } catch (error) {
      await rm(stagingApp, { recursive: true, force: true }).catch(() => undefined);
      throw new UpdateInstallError("spawn_failed", error instanceof Error ? error.message : "spawn_failed");
    }
    options.quitApp();
    return;
  }

  throw new UpdateInstallError("unsupported");
}
