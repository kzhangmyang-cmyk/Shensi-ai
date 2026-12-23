import { isIP } from "node:net";

export interface CreateMainWindowOptions {
  localOrigin: string;
  preloadPath: string;
  BrowserWindow: new (options: Record<string, unknown>) => any;
  openExternal(url: string): Promise<void>;
  workArea?: { width: number; height: number };
  autoHideMenuBar?: boolean;
}

function hasOrigin(value: string, expectedOrigin: string): boolean {
  try {
    return new URL(value).origin === expectedOrigin;
  } catch {
    return false;
  }
}

function publicHttpsUrl(value: string): string | null {
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    if (url.protocol !== "https:" || url.username || url.password || url.port
      || !host.includes(".") || host === "localhost" || host.endsWith(".localhost")
      || host.endsWith(".local") || isIP(host)) return null;
    return url.toString();
  } catch {
    return null;
  }
}

function resolveWindowDimensions(workArea?: { width: number; height: number }): { width: number; height: number } {
  const minWidth = 1024;
  const minHeight = 680;
  if (!workArea || !Number.isFinite(workArea.width) || !Number.isFinite(workArea.height)) {
    return { width: 1440, height: 960 };
  }
  return {
    width: Math.max(minWidth, Math.min(1440, Math.floor(workArea.width - 40))),
    height: Math.max(minHeight, Math.min(960, Math.floor(workArea.height - 40))),
  };
}

export function createMainWindow(options: CreateMainWindowOptions): any {
  const localOrigin = new URL(options.localOrigin).origin;
  const { width, height } = resolveWindowDimensions(options.workArea);
  const window = new options.BrowserWindow({
    width,
    height,
    minWidth: 1024,
    minHeight: 680,
    show: false,
    autoHideMenuBar: options.autoHideMenuBar === true,
    backgroundColor: "#020303",
    webPreferences: {
      preload: options.preloadPath,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webviewTag: false,
    },
  });

  if (typeof window.once === "function" && typeof window.show === "function") {
    let shown = false;
    const reveal = () => {
      if (shown) return;
      shown = true;
      clearTimeout(fallbackTimer);
      if (typeof window.isDestroyed !== "function" || !window.isDestroyed()) window.show();
    };
    const fallbackTimer = setTimeout(reveal, 1_500);
    fallbackTimer.unref?.();
    window.once("ready-to-show", reveal);
    window.once("closed", () => clearTimeout(fallbackTimer));
  }

  window.webContents.setWindowOpenHandler(({ url }: { url: string }) => {
    const external = publicHttpsUrl(url);
    if (external) void options.openExternal(external).catch(() => undefined);
    return { action: "deny" };
  });
  window.webContents.on(
    "will-navigate",
    (event: { preventDefault(): void }, target: string) => {
      if (!hasOrigin(target, localOrigin)) event.preventDefault();
    },
  );
  void window.loadURL(localOrigin);
  return window;
}
