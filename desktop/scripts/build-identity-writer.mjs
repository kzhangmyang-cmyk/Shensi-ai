import { createHash } from "node:crypto";
import { chmod, readdir, readFile, readlink, writeFile } from "node:fs/promises";
import path from "node:path";

const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

async function treeDigest(root) {
  const records = [];
  async function visit(relative = "") {
    for (const entry of await readdir(path.join(root, relative), { withFileTypes: true })) {
      const name = path.join(relative, entry.name);
      const normalizedName = name.split(path.sep).join("/");
      if (entry.isDirectory()) await visit(name);
      else if (entry.isSymbolicLink()) records.push([normalizedName, "link", await readlink(path.join(root, name))]);
      else if (entry.isFile()) records.push([normalizedName, "file", digest(await readFile(path.join(root, name)))]);
      else throw new Error("unsupported packaged resource");
    }
  }
  await visit();
  return digest(JSON.stringify(records.sort((a, b) => a[0].localeCompare(b[0]))));
}

/** Payload fingerprints finalized before packaging/sealing; not identity attestation. */
export async function writePackagedBuildIdentity({ resourcesPath, sourceRootHash, architecture, bundleId }) {
  if (!/^[a-f0-9]{64}$/u.test(sourceRootHash) || !["arm64", "x64"].includes(architecture)
    || !/^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+$/u.test(bundleId)) throw new Error("invalid packaged identity inputs");
  const runtimeConfig = JSON.parse(await readFile(path.join(resourcesPath, "desktop-config.json"), "utf8"));
  const manifest = {
    version: 1,
    kind: "packaged",
    sourceRootHash,
    rendererSha256: await treeDigest(path.join(resourcesPath, "frontend")),
    mainSha256: digest(await readFile(path.join(resourcesPath, "app.asar"))),
    sidecarSha256: await treeDigest(path.join(resourcesPath, "sidecar")),
    runtimeConfigSha256: digest(await readFile(path.join(resourcesPath, "desktop-config.json"))),
    ...(runtimeConfig.mode === "standalone"
      ? { standaloneResourcesSha256: digest(await readFile(path.join(resourcesPath, "standalone-resources.json"))) }
      : {}),
    architecture,
    bundleId,
  };
  const output = path.join(resourcesPath, "desktop-build-manifest.json");
  const serialized = `${JSON.stringify(manifest)}\n`;
  await writeFile(output, serialized, { mode: 0o644 });
  if (process.platform !== "win32") await chmod(output, 0o644);
  return digest(serialized);
}
