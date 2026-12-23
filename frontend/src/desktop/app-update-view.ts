import type { PublicUpdateState } from "../../../desktop/src/shared/app-update.ts";

export interface AppUpdateBridge {
  getState(): Promise<PublicUpdateState>;
  check(): Promise<PublicUpdateState>;
  download(): Promise<PublicUpdateState>;
  install?: () => Promise<PublicUpdateState>;
  cancel(): Promise<PublicUpdateState>;
  retry(): Promise<PublicUpdateState>;
  reveal(): Promise<PublicUpdateState>;
  onChange(listener: (state: PublicUpdateState) => void): () => void;
}

const escapeHtml = (value: string) => value.replace(/[&<>"']/gu, (char) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
}[char]!));

function formatSize(bytes: number | null): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${bytes} B`;
}

function progressSummary(state: PublicUpdateState): { percent: number; label: string } {
  const received = state.progress?.received ?? 0;
  const total = state.progress?.total ?? 0;
  const percent = total > 0 ? Math.min(100, Math.round((received / total) * 100)) : 0;
  const label = total >= 1024 * 1024
    ? `${formatSize(received)} / ${formatSize(total)} · ${percent}%`
    : `${percent}%`;
  return { percent, label };
}

export function renderAppUpdateDialog(state: PublicUpdateState): string {
  const isWindows = state.installMode === "manual-exe" || state.installMode === "auto-exe-installer";
  const canAutoInstall = state.automaticInstallSupported === true;
  const title = state.phase === "current" ? "已是最新版本"
    : state.phase === "available" ? `发现新版本 ${state.availableVersion ?? ""}`.trim()
    : state.phase === "downloading" ? "正在软件内下载更新"
    : state.phase === "verified" ? "新版本已就绪"
    : state.phase === "installing" ? "正在安装更新并重启"
    : state.phase === "failed" ? "更新未完成"
    : "软件更新";
  const sizeHint = state.phase === "available" && state.size && state.size >= 1024 * 1024
    ? `（约 ${formatSize(state.size)}）` : "";
  const body = state.phase === "checking" ? "正在连接更新源检查新版本，请稍候…"
    : state.phase === "current" ? `当前版本 v${state.installedVersion} 已是最新，无需更新。`
    : state.phase === "available" ? `${state.title ?? "新版本"}${sizeHint}\n${state.notes ?? ""}`.trim()
    : state.phase === "verified" ? state.instructions ?? ""
    : state.phase === "installing" ? "正在校验并应用新版本，软件将在数秒内自动退出并重新启动，请稍候…"
    : state.phase === "failed" ? state.error ?? "请重试。"
    : state.error ?? "支持在软件内直接下载、校验并安装新版本，无需去官网重新下载。";
  const { percent, label } = progressSummary(state);
  const progress = state.phase === "downloading"
    ? `<div class="replica-app-update-progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${percent}"><span style="width:${percent}%"></span></div><p data-app-update-progress-text>${escapeHtml(label)}</p>`
    : "";
  const revealLabel = isWindows ? "在资源管理器中显示" : "在访达中显示";
  const limitNote = canAutoInstall
    ? "更新包通过 SHA-256 完整性校验；点击安装后自动替换并重启，保留原有账号与本地配置。"
    : isWindows
      ? "当前处于开发或只读目录模式；校验通过后可直接打开安装包（.exe）按向导覆盖安装。"
      : "当前应用未位于可写的“应用程序”目录；校验通过后可直接打开 DMG 并拖入“应用程序”。";
  const actions = state.phase === "available"
    ? `<button type="button" data-app-update-action="download">立即下载更新</button>`
    : state.phase === "downloading"
      ? `<button type="button" data-app-update-action="cancel">取消下载</button>`
      : state.phase === "failed"
        ? `<button type="button" data-app-update-action="retry">重试</button>`
        : state.phase === "installing"
          ? `<button type="button" disabled>正在安装并重启…</button>`
          : state.phase === "verified"
            ? `<button type="button" data-app-update-action="install">${canAutoInstall ? "立即安装并重启" : "打开安装包"}</button><button type="button" data-app-update-action="reveal">${revealLabel}</button>`
            : `<button type="button" data-app-update-action="check" ${state.phase === "checking" ? "disabled" : ""}>${state.phase === "checking" ? "正在检查…" : "检查更新"}</button>`;
  const closeButton = state.phase === "installing"
    ? ""
    : `<button type="button" data-app-update-action="close">关闭</button>`;
  return `<dialog class="replica-app-update-dialog" data-update-phase="${escapeHtml(state.phase)}" open aria-labelledby="appUpdateTitle"><div><h2 id="appUpdateTitle">${escapeHtml(title)}</h2><p style="white-space:pre-line">${escapeHtml(body)}</p>${progress}<p class="replica-app-update-limit">${escapeHtml(limitNote)}</p><div class="replica-app-update-actions">${actions}${closeButton}</div></div></dialog>`;
}

export function renderAppUpdateBanner(state: PublicUpdateState): string {
  const versionText = state.availableVersion ? `v${state.availableVersion}` : "新版本";
  const actionLabel = state.phase === "verified"
    ? (state.automaticInstallSupported ? "安装并重启" : "打开安装包")
    : "立即更新";
  const action = state.phase === "verified" ? "banner-install" : "banner-update";
  return `<aside class="replica-update-banner" data-app-update-banner role="status" aria-live="polite"><div class="replica-update-banner-copy"><strong>发现新版本 Shensi ${escapeHtml(versionText)}</strong><span>支持软件内一键更新，无需再去官网下载</span></div><div class="replica-update-banner-actions"><button type="button" class="is-primary" data-app-update-action="${action}">${actionLabel}</button><button type="button" data-app-update-action="banner-dismiss">稍后</button></div></aside>`;
}

export function installAppUpdate(doc: Document, bridge: AppUpdateBridge): { dispose(): void } {
  const sidebar = doc.querySelector(".replica-sidebar-bottom");
  const entry = doc.createElement("button");
  entry.type = "button";
  entry.className = "replica-app-update-entry";
  entry.dataset.appUpdateOpen = "";
  entry.setAttribute("aria-label", "检查更新");
  entry.innerHTML = `<i class="ph ph-download-simple" aria-hidden="true"></i><span>检查更新</span>`;
  const user = sidebar?.querySelector(".replica-user");
  if (sidebar) sidebar.insertBefore(entry, user ?? null);
  else doc.body.append(entry);
  let state: PublicUpdateState | null = null;
  let dialog: HTMLDialogElement | null = null;
  let banner: HTMLElement | null = null;
  let bannerDismissedVersion: string | null = null;

  const removeBanner = () => { banner?.remove(); banner = null; };
  const syncBanner = (next: PublicUpdateState) => {
    const shouldShow = (next.phase === "available" || next.phase === "verified")
      && !dialog
      && next.availableVersion !== bannerDismissedVersion;
    if (!shouldShow) {
      removeBanner();
      return;
    }
    const host = doc.createElement("template");
    host.innerHTML = renderAppUpdateBanner(next);
    const replacement = host.content.querySelector<HTMLElement>("[data-app-update-banner]");
    if (!replacement) return;
    if (banner) banner.replaceWith(replacement);
    else doc.body.append(replacement);
    banner = replacement;
  };

  const paint = (next: PublicUpdateState) => {
    const previousPhase = state?.phase;
    state = next;
    const hasUpdate = next.phase === "available" || next.phase === "verified";
    entry.dataset.updateAvailable = hasUpdate ? "true" : "false";
    const versionSuffix = next.installedVersion ? ` v${next.installedVersion}` : "";
    entry.querySelector("span")!.textContent = next.phase === "available" && next.availableVersion
      ? `更新至 v${next.availableVersion}`
      : next.phase === "verified"
        ? "安装新版本"
        : `软件更新${versionSuffix}`;
    syncBanner(next);
    if (!dialog) return;
    if (previousPhase === "downloading" && next.phase === "downloading") {
      const bar = dialog.querySelector<HTMLElement>("[role='progressbar']");
      const fill = bar?.querySelector<HTMLElement>("span");
      const text = dialog.querySelector<HTMLElement>("[data-app-update-progress-text]");
      if (bar && fill && text) {
        const { percent, label } = progressSummary(next);
        bar.setAttribute("aria-valuenow", String(percent));
        fill.style.width = `${percent}%`;
        text.textContent = label;
        return;
      }
    }
    const host = doc.createElement("template");
    host.innerHTML = renderAppUpdateDialog(next);
    const replacement = host.content.querySelector("dialog");
    if (replacement) dialog.replaceWith(replacement);
    dialog = replacement;
  };
  const closeDialog = () => {
    if (state?.phase === "installing") return;
    dialog?.remove();
    dialog = null;
  };
  const open = (options?: { skipCheckIfReady?: boolean }) => {
    removeBanner();
    if (!dialog) {
      const host = doc.createElement("template");
      host.innerHTML = renderAppUpdateDialog(state ?? idleState());
      dialog = host.content.querySelector("dialog");
      if (dialog) doc.body.append(dialog);
    }
    if (state?.phase === "downloading" || state?.phase === "installing" || state?.phase === "verified") return;
    if (options?.skipCheckIfReady && state?.phase === "available") return;
    void bridge.check().then(paint, () => paint({ ...(state ?? idleState()), phase: "failed", error: "更新清单无法读取。" }));
  };
  const onClick = (event: Event) => {
    const target = event.target as { closest?: (selector: string) => HTMLElement | null } | null;
    if (!target || typeof target.closest !== "function") return;
    if (target.closest("[data-app-update-open]")) { open(); return; }
    const action = target.closest("[data-app-update-action]")?.dataset.appUpdateAction;
    if (!action) return;
    if (action === "close") { closeDialog(); return; }
    if (action === "banner-dismiss") {
      bannerDismissedVersion = state?.availableVersion ?? "__dismissed__";
      removeBanner();
      return;
    }
    if (action === "banner-update") {
      open({ skipCheckIfReady: true });
      void bridge.download().then(paint, () => paint({ ...(state ?? idleState()), phase: "failed", error: "更新下载未完成，请重试。" }));
      return;
    }
    if (action === "banner-install") {
      open({ skipCheckIfReady: true });
      const runInstall = bridge.install ? bridge.install() : bridge.reveal();
      void runInstall.then(paint, () => paint({ ...(state ?? idleState()), phase: "failed", error: "启动安装未完成，请重试。" }));
      return;
    }
    const run = action === "download" ? bridge.download()
      : action === "install" ? (bridge.install ? bridge.install() : bridge.reveal())
      : action === "cancel" ? bridge.cancel()
      : action === "retry" ? bridge.retry()
      : action === "reveal" ? bridge.reveal()
      : bridge.check();
    void run.then(paint, () => paint({ ...(state ?? idleState()), phase: "failed", error: "更新没有完成，请重试。" }));
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape" && dialog) closeDialog();
  };
  const onOpenRequested = () => open();
  doc.addEventListener("click", onClick);
  doc.addEventListener("keydown", onKeyDown as EventListener);
  doc.addEventListener("shensi:open-app-update", onOpenRequested);
  const unsubscribe = bridge.onChange(paint);
  void bridge.getState().then(paint, () => undefined);
  return {
    dispose() {
      unsubscribe();
      doc.removeEventListener("click", onClick);
      doc.removeEventListener("keydown", onKeyDown as EventListener);
      doc.removeEventListener("shensi:open-app-update", onOpenRequested);
      entry.remove();
      dialog?.remove();
      banner?.remove();
    }
  };
}

function idleState(): PublicUpdateState {
  return {
    phase: "idle", installedVersion: "", releaseSequence: 0, availableVersion: null, title: null,
    notes: null, size: null, progress: null, error: null, fileName: null,
    automaticInstallSupported: false, installMode: "manual-dmg", instructions: null
  };
}
