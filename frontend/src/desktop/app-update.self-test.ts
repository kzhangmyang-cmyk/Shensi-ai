import { strict as assert } from "node:assert";
import { parseHTML } from "linkedom";
import { installAppUpdate, renderAppUpdateBanner, renderAppUpdateDialog, type AppUpdateBridge } from "./app-update-view";
import type { PublicUpdateState } from "../../../desktop/src/shared/app-update.ts";

const base = (): PublicUpdateState => ({
  phase: "available", installedVersion: "0.3.0", releaseSequence: 2, availableVersion: "0.3.1",
  title: "Shensi 0.3.1", notes: "修复排版并支持软件内一键更新。", size: 10, progress: null, error: null,
  fileName: null, automaticInstallSupported: true, installMode: "auto-dmg-swap", instructions: null
});

const available = renderAppUpdateDialog(base());
assert.match(available, /立即下载更新/);
assert.match(available, /SHA-256/);
const progress = renderAppUpdateDialog({ ...base(), phase: "downloading", progress: { received: 4, total: 8 } });
assert.match(progress, /aria-valuenow="50"/);
assert.match(progress, /取消下载/);
const failed = renderAppUpdateDialog({ ...base(), phase: "failed", error: "安装包校验失败，已删除未完成文件。" });
assert.match(failed, /重试/);
assert.match(failed, /校验失败/);
const verifiedAuto = renderAppUpdateDialog({
  ...base(), phase: "verified", fileName: "Shensi-0.3.1-arm64.dmg",
  instructions: "已完成 Shensi-0.3.1-arm64.dmg 完整性校验。点击“立即安装并重启”即可自动替换并打开新版。"
});
assert.match(verifiedAuto, /data-app-update-action="install"/);
assert.match(verifiedAuto, /立即安装并重启/);
assert.match(verifiedAuto, /在访达中显示/);

const verifiedManual = renderAppUpdateDialog({
  ...base(), phase: "verified", automaticInstallSupported: false, installMode: "manual-exe",
  fileName: "Shensi-0.3.1-x64.exe",
  instructions: "已校验 Shensi-0.3.1-x64.exe。点击“打开安装包”或在资源管理器中双击运行（.exe）。"
});
assert.match(verifiedManual, /打开安装包/);
assert.match(verifiedManual, /在资源管理器中显示/);

const installing = renderAppUpdateDialog({ ...base(), phase: "installing" });
assert.match(installing, /正在安装更新并重启/);
assert.equal(installing.includes('data-app-update-action="close"'), false);

const bannerHtml = renderAppUpdateBanner(base());
assert.match(bannerHtml, /发现新版本 Shensi v0\.3\.1/);
assert.match(bannerHtml, /无需再去官网下载/);

assert.equal(renderAppUpdateDialog({ ...base(), notes: `<img src=x onerror=alert(1)>` }).includes("<img"), false);

const { document, window } = parseHTML("<html><body><aside class='replica-sidebar-bottom'><button class='replica-user'>账户</button></aside></body></html>");
const calls: string[] = [];
let state = base();
let emitChange: (next: PublicUpdateState) => void = () => undefined;
const bridge: AppUpdateBridge = {
  getState: async () => state,
  check: async () => { calls.push("check"); return state; },
  download: async () => { calls.push("download"); state = { ...state, phase: "downloading", progress: { received: 1, total: 2 } }; return state; },
  install: async () => { calls.push("install"); state = { ...state, phase: "installing" }; return state; },
  cancel: async () => { calls.push("cancel"); return state; },
  retry: async () => { calls.push("retry"); return { ...state, phase: "failed", error: "下载中断，请重试。" }; },
  reveal: async () => { calls.push("reveal"); return state; },
  onChange(listener) { emitChange = listener; listener(state); return () => undefined; }
};
const installed = installAppUpdate(document, bridge);
assert.ok(document.querySelector("[data-app-update-open]"));
// Background-discovered available update should surface the non-intrusive banner
assert.ok(document.querySelector("[data-app-update-banner]"));
document.querySelector<HTMLButtonElement>("[data-app-update-action=banner-update]")!.dispatchEvent(new window.Event("click", { bubbles: true }));
await new Promise((resolve) => setTimeout(resolve, 0));
assert.equal(calls.at(-1), "download");
assert.equal(document.querySelector("[data-app-update-banner]"), null);
assert.match(document.querySelector("[role=progressbar]")?.getAttribute("aria-valuenow") ?? "", /50/);

// Verified state click "立即安装并重启" invokes install()
state = { ...base(), phase: "verified", fileName: "Shensi-0.3.1-arm64.dmg", instructions: "ready" };
emitChange(state);
document.querySelector<HTMLButtonElement>("[data-app-update-action=close]")?.dispatchEvent(new window.Event("click", { bubbles: true }));
document.dispatchEvent(new window.Event("shensi:open-app-update"));
await new Promise((resolve) => setTimeout(resolve, 0));
document.querySelector<HTMLButtonElement>("[data-app-update-action=install]")!.dispatchEvent(new window.Event("click", { bubbles: true }));
await new Promise((resolve) => setTimeout(resolve, 0));
assert.equal(calls.at(-1), "install");

installed.dispose();
assert.equal(document.querySelector("[data-app-update-open]"), null);
console.log(JSON.stringify({ ok: true, suite: "app-update-view" }));
