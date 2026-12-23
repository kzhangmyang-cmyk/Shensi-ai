/** Identity of this source tree. 0.1.0 was reused by unrelated packages, so order is releaseSequence. */
export const DESKTOP_RELEASE = Object.freeze({
  version: "0.3.0",
  releaseSequence: 2,
  channel: "stable" as const
});

export const UPDATE_CHANNELS = Object.freeze({
  getState: "shensi:update:get-state",
  check: "shensi:update:check",
  download: "shensi:update:download",
  install: "shensi:update:install",
  cancel: "shensi:update:cancel",
  retry: "shensi:update:retry",
  reveal: "shensi:update:reveal",
  changed: "shensi:update:changed"
});

export const UPDATE_FEED_URL = "https://www.shensi.me/downloads/desktop-updates.json";
export const UPDATE_PUBLISHER_HOST = "www.shensi.me";
export const UPDATE_DOWNLOAD_PREFIX = "/downloads/";
export const MAX_UPDATE_BYTES = 2 * 1024 * 1024 * 1024;
export const MAX_RELEASE_NOTES = 1000;

const SEMVER = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u;
const SHA256 = /^[a-f0-9]{64}$/u;
const GIT_SHA = /^[a-f0-9]{40}$/u;
const DMG_NAME = /^Shensi-[0-9A-Za-z._+-]{1,80}\.dmg$/u;
const EXE_NAME = /^Shensi-[0-9A-Za-z._+-]{1,80}\.exe$/u;

export type DesktopPlatform = "darwin" | "win32";
export type DesktopArch = "arm64" | "x64";
export type UpdateInstallMode = "auto-dmg-swap" | "auto-exe-installer" | "manual-dmg" | "manual-exe";

export interface UpdateRelease {
  releaseSequence: number;
  version: string;
  platform: DesktopPlatform;
  arch: DesktopArch;
  buildManifestSha256: string;
  gitSha?: string;
  url: string;
  sha256: string;
  size: number;
  publishedAt: string;
  title: string;
  notes: string;
}

export interface UpdateFeed {
  feedVersion: 1;
  channel: "stable";
  releases: readonly UpdateRelease[];
}

export interface InstalledRelease {
  version: string;
  releaseSequence: number;
  platform: string;
  arch: string;
  buildManifestSha256: string | null;
}

export interface UpdateProgress {
  received: number;
  total: number | null;
}

export type UpdatePhase = "idle" | "checking" | "current" | "available" | "downloading" | "verifying" | "verified" | "installing" | "failed";

export interface PublicUpdateState {
  phase: UpdatePhase;
  installedVersion: string;
  releaseSequence: number;
  availableVersion: string | null;
  title: string | null;
  notes: string | null;
  size: number | null;
  progress: UpdateProgress | null;
  error: string | null;
  fileName: string | null;
  automaticInstallSupported: boolean;
  installMode: UpdateInstallMode;
  instructions: string | null;
}

const RELEASE_KEYS = ["releaseSequence", "version", "platform", "arch", "buildManifestSha256", "url", "sha256", "size", "publishedAt", "title", "notes"] as const;

export function parseSemver(value: string): [number, number, number] | null {
  const match = SEMVER.exec(value);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

export function compareSemver(left: string, right: string): -1 | 0 | 1 | null {
  const a = parseSemver(left);
  const b = parseSemver(right);
  if (!a || !b) return null;
  for (let index = 0; index < 3; index += 1) {
    if (a[index]! < b[index]!) return -1;
    if (a[index]! > b[index]!) return 1;
  }
  return 0;
}

export function sanitizeReleaseText(value: string, max = MAX_RELEASE_NOTES): string {
  const cleaned = value
    .replace(/<[^>]*>/gu, "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/gu, "")
    .trim();
  return cleaned.length > max ? cleaned.slice(0, max) : cleaned;
}

export function artifactUrl(value: string, host = UPDATE_PUBLISHER_HOST, platform?: DesktopPlatform): URL | null {
  let url: URL;
  try { url = new URL(value); } catch { return null; }
  if (url.protocol !== "https:" || url.hostname !== host || url.username || url.password
    || url.search || url.hash || !url.pathname.startsWith(UPDATE_DOWNLOAD_PREFIX)
    || url.pathname.includes("..")) return null;
  const name = url.pathname.slice(url.pathname.lastIndexOf("/") + 1);
  if (platform === "darwin") return DMG_NAME.test(name) ? url : null;
  if (platform === "win32") return EXE_NAME.test(name) ? url : null;
  return (DMG_NAME.test(name) || EXE_NAME.test(name)) ? url : null;
}

function record(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function loopbackDownloadUrl(value: string, host: string, platform: DesktopPlatform): boolean {
  try {
    const url = new URL(value);
    const suffix = platform === "win32" ? ".exe" : ".dmg";
    return url.protocol === "http:" && url.hostname === host && !url.username && !url.password
      && !url.search && !url.hash && url.pathname.endsWith(suffix);
  } catch { return false; }
}

function release(value: unknown, loopbackHost?: string): UpdateRelease | null {
  const item = record(value);
  if (!item) return null;
  const keys = Object.keys(item);
  if (keys.some((key) => !RELEASE_KEYS.includes(key as typeof RELEASE_KEYS[number]) && key !== "gitSha")) return null;
  if (!RELEASE_KEYS.every((key) => Object.prototype.hasOwnProperty.call(item, key))) return null;
  const sequence = item.releaseSequence;
  const size = item.size;
  const platform = item.platform === "darwin" || item.platform === "win32" ? item.platform : null;
  if (!platform
    || typeof sequence !== "number" || !Number.isSafeInteger(sequence) || sequence < 1
    || typeof item.version !== "string" || !parseSemver(item.version)
    || (item.arch !== "arm64" && item.arch !== "x64")
    || typeof item.buildManifestSha256 !== "string" || !SHA256.test(item.buildManifestSha256)
    || typeof item.sha256 !== "string" || !SHA256.test(item.sha256)
    || typeof size !== "number" || !Number.isSafeInteger(size) || size < 1 || size > MAX_UPDATE_BYTES
    || typeof item.publishedAt !== "string" || Number.isNaN(Date.parse(item.publishedAt))
    || typeof item.title !== "string" || typeof item.notes !== "string"
    || typeof item.url !== "string"
    || !(artifactUrl(item.url, UPDATE_PUBLISHER_HOST, platform)
      || (loopbackHost && loopbackDownloadUrl(item.url, loopbackHost, platform)))) return null;
  if (item.gitSha !== undefined && (typeof item.gitSha !== "string" || !GIT_SHA.test(item.gitSha))) return null;
  const title = sanitizeReleaseText(item.title, 120);
  const notes = sanitizeReleaseText(item.notes);
  if (!title || title !== item.title || notes !== item.notes) return null;
  return {
    releaseSequence: sequence,
    version: item.version,
    platform,
    arch: item.arch,
    buildManifestSha256: item.buildManifestSha256,
    ...(typeof item.gitSha === "string" ? { gitSha: item.gitSha } : {}),
    url: item.url,
    sha256: item.sha256,
    size,
    publishedAt: item.publishedAt,
    title,
    notes
  };
}

export function parseUpdateFeed(value: unknown, options?: { allowInsecureLoopbackHost?: string }): UpdateFeed | null {
  const feed = record(value);
  if (!feed || Object.keys(feed).length !== 3 || feed.feedVersion !== 1 || feed.channel !== "stable"
    || !Array.isArray(feed.releases) || feed.releases.length > 40) return null;
  const releases: UpdateRelease[] = [];
  const seen = new Set<string>();
  for (const item of feed.releases) {
    const parsed = release(item, options?.allowInsecureLoopbackHost);
    if (!parsed) return null;
    const key = `${parsed.platform}:${parsed.arch}:${parsed.releaseSequence}`;
    if (seen.has(key)) return null;
    seen.add(key);
    releases.push(parsed);
  }
  return { feedVersion: 1, channel: "stable", releases };
}

/** Newer sequence only. A lower semver is never selected, even if its sequence is higher. */
export function selectUpdate(installed: InstalledRelease, feed: UpdateFeed): UpdateRelease | null {
  if ((installed.platform !== "darwin" && installed.platform !== "win32")
    || (installed.arch !== "arm64" && installed.arch !== "x64")) return null;
  const candidates = feed.releases.filter((item) => item.platform === installed.platform
    && item.arch === installed.arch
    && item.releaseSequence > installed.releaseSequence
    && item.buildManifestSha256 !== installed.buildManifestSha256
    && compareSemver(item.version, installed.version) !== -1
    && compareSemver(item.version, installed.version) !== null);
  candidates.sort((left, right) => right.releaseSequence - left.releaseSequence);
  return candidates[0] ?? null;
}

export function manualInstallInstructions(
  fileName: string,
  platform: DesktopPlatform = "darwin",
  automaticInstallSupported = false
): string {
  if (automaticInstallSupported) {
    return platform === "win32"
      ? `已完成 ${fileName} 完整性校验。点击“立即安装并重启”后，软件将自动退出、覆盖安装新版并重新启动，无需再去官网下载。`
      : `已完成 ${fileName} 完整性校验。点击“立即安装并重启”后，软件将自动校验并替换当前应用，随后自动重启进入新版，无需再去官网下载。`;
  }
  if (platform === "win32") {
    return `已校验 ${fileName}。点击“打开安装包”或在资源管理器中双击运行（.exe）即可按向导完成覆盖安装。`;
  }
  return `已校验 ${fileName}。当前应用未位于可写的“应用程序”目录，无法自动覆盖。请点击“打开安装包”，退出 Shensi 后将其拖入“应用程序”文件夹即可。`;
}
