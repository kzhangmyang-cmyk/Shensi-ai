import path from "node:path";
import { fileURLToPath } from "node:url";
import { createSourceContentManifest } from "../../scripts/source-content-manifest.mjs";
import { writePackagedBuildIdentity } from "./build-identity-writer.mjs";

export async function afterPack(context) {
  const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const source = await createSourceContentManifest(repositoryRoot, "desktop-app");
  const resourcesPath = path.join(context.appOutDir, "resources");
  const arch = context.arch === 3 ? "arm64" : "x64";
  await writePackagedBuildIdentity({
    resourcesPath,
    sourceRootHash: source.rootHash,
    architecture: arch,
    bundleId: context.packager.appInfo.id,
  });
}

export default afterPack;
