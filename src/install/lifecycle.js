import { stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

export const UNINSTALL_BARRIER_NAME = ".pi-workbench-uninstalling";

export async function assertPackageNotUninstalling(packageRoot) {
  const barrier = join(packageRoot, UNINSTALL_BARRIER_NAME);
  const exists = await stat(barrier).then(() => true).catch((error) => {
    if (error.code === "ENOENT") return false;
    throw error;
  });
  if (exists) throw new Error("Pi Workbench is being uninstalled; refusing to start a new service");
  const nodeModules = dirname(packageRoot);
  if (basename(packageRoot) === "pi-workbench" && basename(nodeModules) === "node_modules" && basename(dirname(nodeModules)) === "lib" && process.env.PI_WORK_INSTALL_CONTROL !== "1") {
    const installing = await stat(join(dirname(dirname(nodeModules)), ".pi-workbench-installing")).then(() => true).catch((error) => { if (error.code === "ENOENT") return false; throw error; });
    if (installing) throw new Error("Pi Workbench is being installed; refusing new lifecycle work until installation completes");
  }
}
