import type { PublicUpdateState } from "../../../desktop/src/shared/app-update.ts";

export interface AppUpdateBridge {
  getState(): Promise<PublicUpdateState>;
  check(): Promise<PublicUpdateState>;
  download(): Promise<PublicUpdateState>;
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
  const isWindows = state.installMode === "manual-exe";
  const title = state.phase === "current" ? "已是当前版本"
    : state.phase === "available" ? "可以更新"
    : state.phase === "downloading" ? "正在下载"
    : state.phase === "verified" ? "安装包已校验"
    : state.phase === "failed" ? "更新没有完成"
    : "检查更新";
  const sizeHint = state.phase === "available" && state.size && state.size >= 1024 * 1024
    ? `（约 ${formatSize(state.size)}）` : "";
  const body = state.phase === "checking" ? "正在读取发布清单。"
    : state.phase === "current" ? `当前版本 ${state.installedVersion}。没有更新的安装包。`
    : state.phase === "available" ? `${state.title ?? "新版本"} ${state.availableVersion ?? ""}${sizeHint}。${state.notes ?? ""}`
    : state.phase === "verified" ? state.instructions ?? ""
    : state.phase === "failed" ? state.error ?? "请重试。"
    : state.error ?? "下载完成后会先校验，再由你手动安装。";
  const { percent, label } = progressSummary(state);
  const progress = state.phase === "downloading"
    ? `<div class="replica-app-update-progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${percent}"><span style="width:${percent}%"></span></div><p data-app-update-progress-text>${escapeHtml(label)}</p>`
    : "";
  const revealLabel = isWindows ? "在资源管理器中显示" : "在访达中显示";
  const limitNote = isWindows
    ? "当前 Windows 安装包未经过代码签名，不会自动改动正在运行的应用；校验通过后请手动运行安装包覆盖安装。"
    : "自动替换并重启需要 Developer ID 签名和公证。当前构建没有这两项，所以不会改动正在运行的应用。";
  const actions = state.phase === "available"
    ? `<button type="button" data-app-update-action="download">下载并校验</button>`
    : state.phase === "downloading"
      ? `<button type="button" data-app-update-action="cancel">取消</button>`
      : state.phase === "failed"
        ? `<button type="button" data-app-update-action="retry">重试</button>`
        : state.phase === "verified"
          ? `<button type="button" data-app-update-action="reveal">${revealLabel}</button>`
          : `<button type="button" data-app-update-action="check" ${state.phase === "checking" ? "disabled" : ""}>${state.phase === "checking" ? "正在检查…" : "检查更新"}</button>`;
  return `<dialog class="replica-app-update-dialog" data-update-phase="${escapeHtml(state.phase)}" open aria-labelledby="appUpdateTitle"><div><h2 id="appUpdateTitle">${escapeHtml(title)}</h2><p>${escapeHtml(body)}</p>${progress}<p class="replica-app-update-limit">${escapeHtml(limitNote)}</p><div class="replica-app-update-actions">${actions}<button type="button" data-app-update-action="close">关闭</button></div></div></dialog>`;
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
  const paint = (next: PublicUpdateState) => {
    const previousPhase = state?.phase;
    state = next;
    entry.dataset.updateAvailable = next.phase === "available" || next.phase === "verified" ? "true" : "false";
    entry.querySelector("span")!.textContent = next.phase === "available" ? "有可用更新" : "检查更新";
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
  const closeDialog = () => { dialog?.remove(); dialog = null; };
  const open = () => {
    if (!dialog) {
      const host = doc.createElement("template");
      host.innerHTML = renderAppUpdateDialog(state ?? idleState());
      dialog = host.content.querySelector("dialog");
      if (dialog) doc.body.append(dialog);
    }
    if (state?.phase === "downloading") return;
    void bridge.check().then(paint, () => paint({ ...(state ?? idleState()), phase: "failed", error: "更新清单无法读取。" }));
  };
  const onClick = (event: Event) => {
    const target = event.target as { closest?: (selector: string) => HTMLElement | null } | null;
    if (!target || typeof target.closest !== "function") return;
    if (target.closest("[data-app-update-open]")) { open(); return; }
    const action = target.closest("[data-app-update-action]")?.dataset.appUpdateAction;
    if (!action) return;
    if (action === "close") { closeDialog(); return; }
    const run = action === "download" ? bridge.download()
      : action === "cancel" ? bridge.cancel()
      : action === "retry" ? bridge.retry()
      : action === "reveal" ? bridge.reveal()
      : bridge.check();
    void run.then(paint, () => paint({ ...(state ?? idleState()), phase: "failed", error: "更新没有完成，请重试。" }));
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape" && dialog) closeDialog();
  };
  doc.addEventListener("click", onClick);
  doc.addEventListener("keydown", onKeyDown as EventListener);
  const unsubscribe = bridge.onChange(paint);
  void bridge.getState().then(paint, () => undefined);
  return { dispose() { unsubscribe(); doc.removeEventListener("click", onClick); doc.removeEventListener("keydown", onKeyDown as EventListener); entry.remove(); dialog?.remove(); } };
}

function idleState(): PublicUpdateState {
  return {
    phase: "idle", installedVersion: "", releaseSequence: 0, availableVersion: null, title: null,
    notes: null, size: null, progress: null, error: null, fileName: null,
    automaticInstallSupported: false, installMode: "manual-dmg", instructions: null
  };
}
