import { stat } from "node:fs/promises";
import { join } from "node:path";

export const UNINSTALL_BARRIER_NAME = ".pi-workbench-uninstalling";

export async function assertPackageNotUninstalling(packageRoot) {
  const barrier = join(packageRoot, UNINSTALL_BARRIER_NAME);
  const exists = await stat(barrier).then(() => true).catch((error) => {
    if (error.code === "ENOENT") return false;
    throw error;
  });
  if (exists) throw new Error("Pi Workbench is being uninstalled; refusing to start a new service");
}
