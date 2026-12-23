import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { EventEmitter } from "node:events";
import { SIDECAR_UPSTREAM_COMMIT } from "../src/main/sidecar-client.ts";
import { resolveSidecarCommand, SidecarProcessManager } from "../src/main/sidecar-process-manager.ts";
import { createMainWindow } from "../src/main/create-window.ts";

test("resolveSidecarCommand selects shensi-sidecar.exe on win32 production", () => {
  const winResources = path.join("/App", "resources");
  const macResources = path.join("/App", "Resources");
  assert.deepEqual(
    resolveSidecarCommand({ environment: "production", resourcesPath: winResources, platform: "win32" }),
    {
      file: path.join(winResources, "sidecar", "shensi-sidecar.exe"),
      args: [],
      cwd: path.join(winResources, "sidecar"),
    },
  );
  assert.deepEqual(
    resolveSidecarCommand({ environment: "production", resourcesPath: macResources, platform: "darwin" }),
    {
      file: path.join(macResources, "sidecar", "shensi-sidecar"),
      args: [],
      cwd: path.join(macResources, "sidecar"),
    },
  );
});

test("win32 SidecarProcessManager uses SHENSI_READY_FILE handshake and windowsHide", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "shensi-win-sidecar-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  let capturedOptions: Record<string, any> | undefined;
  let capturedToken = "";

  const manager = new SidecarProcessManager({
    environment: "test",
    platform: "win32",
    repositoryRoot: "/repo",
    userDataDirectory: path.join(root, "data"),
    logsDirectory: path.join(root, "logs"),
    temporaryDirectory: path.join(root, "tmp"),
    startupTimeoutMs: 2_000,
    resolveCommand: () => ({ file: "fake-sidecar.exe", args: [], cwd: root }),
    processTable: async () => [],
    processKill: () => undefined,
    fetch: async (_url, init) => {
      const headers = new Headers(init?.headers);
      assert.equal(headers.get("authorization"), `Bearer ${capturedToken}`);
      return new Response(JSON.stringify({ ok: true, service: "shensi-mediacrawler", upstream_commit: SIDECAR_UPSTREAM_COMMIT }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
    spawn: ((_file: string, _args: readonly string[], options: Record<string, any>) => {
      capturedOptions = options;
      const emitter = new EventEmitter();
      const child = Object.assign(emitter, {
        pid: 4242,
        exitCode: null as number | null,
        signalCode: null as NodeJS.Signals | null,
        stdout: null,
        stderr: null,
        stdio: [null, null, null],
        kill() {
          this.exitCode = 0;
          emitter.emit("exit", 0, null);
          return true;
        },
      });
      void (async () => {
        capturedToken = await readFile(options.env.MEDIACRAWLER_SERVICE_SECRET_FILE, "utf8");
        await writeFile(
          options.env.SHENSI_READY_FILE,
          `${JSON.stringify({ type: "shensi-sidecar-ready", protocolVersion: 1, pid: 4242, port: 45123 })}\n`,
          "utf8",
        );
      })();
      return child as any;
    }) as any,
  });

  const status = await manager.start();
  assert.equal(status.state, "ready");
  assert.equal(capturedOptions?.windowsHide, true);
  assert.equal(capturedOptions?.detached, false);
  assert.equal(capturedOptions?.env?.SHENSI_READY_FD, undefined);
  assert.ok(typeof capturedOptions?.env?.SHENSI_READY_FILE === "string");
  await manager.stop();
  assert.equal(manager.getStatus().state, "stopped");
});

test("createMainWindow clamps to laptop workArea and enforces minimum size", () => {
  let received: Record<string, any> | undefined;
  createMainWindow({
    localOrigin: "http://127.0.0.1:45678",
    preloadPath: "/app/preload.cjs",
    workArea: { width: 1280, height: 760 },
    autoHideMenuBar: true,
    openExternal: async () => undefined,
    BrowserWindow: class {
      constructor(opts: Record<string, any>) {
        received = opts;
        return {
          webContents: { setWindowOpenHandler() {}, on() {} },
          loadURL: async () => undefined,
        } as any;
      }
    } as any,
  });
  assert.equal(received?.width, 1240);
  assert.equal(received?.height, 720);
  assert.equal(received?.minWidth, 1024);
  assert.equal(received?.minHeight, 680);
  assert.equal(received?.autoHideMenuBar, true);
});
