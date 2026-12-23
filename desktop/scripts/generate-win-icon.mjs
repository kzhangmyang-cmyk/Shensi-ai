import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const desktopRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repositoryRoot = path.resolve(desktopRoot, "..");
const serviceRoot = path.join(repositoryRoot, "services", "media-crawler");
const output = path.join(desktopRoot, "build", "icon.ico");
const approval = JSON.parse(await readFile(path.join(desktopRoot, "build", "icon-approval.json"), "utf8"));
if (approval.source !== "icon-source.png") throw new Error("unexpected icon source");
const sourcePath = path.join(desktopRoot, "build", approval.source);
const source = await readFile(sourcePath);
if (createHash("sha256").update(source).digest("hex") !== approval.sha256) {
  throw new Error("icon artwork changed; review the source and its approval together");
}
if (!source.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))
  || source.readUInt32BE(16) !== source.readUInt32BE(20)
  || source.readUInt32BE(16) < 1024) {
  throw new Error("icon source must be a square PNG of at least 1024 pixels");
}

function run(executable, args, env = process.env) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { cwd: repositoryRoot, env, shell: false, stdio: "inherit" });
    child.once("error", reject);
    child.once("exit", (code) => code === 0 ? resolve() : reject(new Error(`${path.basename(executable)} failed: ${code}`)));
  });
}

const pyCode = [
  "import os",
  "from PIL import Image",
  "img = Image.open(os.environ['SHENSI_ICON_SRC']).convert('RGBA')",
  "img.save(os.environ['SHENSI_ICON_OUT'], format='ICO', sizes=[(16,16),(24,24),(32,32),(48,48),(64,64),(128,128),(256,256)])",
].join("; ");

await run("uv", ["run", "--frozen", "--project", serviceRoot, "python", "-c", pyCode], {
  ...process.env,
  SHENSI_ICON_SRC: sourcePath,
  SHENSI_ICON_OUT: output,
});

const info = await stat(output);
if (!info.isFile() || info.size < 100) throw new Error("icon.ico was not generated");
console.log(JSON.stringify({
  ok: true,
  icon: "desktop/build/icon.ico",
  source: approval.source,
  sourceSha256: approval.sha256,
  size: info.size,
  temporary: approval.status !== "product-owner-approved",
}));
