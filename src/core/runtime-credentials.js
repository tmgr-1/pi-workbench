import { createConnection, createServer } from "node:net";
import { chmod, lstat, rm } from "node:fs/promises";
import { join } from "node:path";
import { PiWorkError, invariant } from "./errors.js";
import { processIdentity } from "../sandbox/sandbox-adapter.js";
import { validateApiToken } from "./api-token.js";

const REQUEST = "pi-work.cli-token.v1\n";
export const runtimeTokenSocketPath = config => join(config.paths.stateDir, "cli-token.sock");
const socketStat = path => lstat(path).catch(error => error.code === "ENOENT" ? null : Promise.reject(error));
const sameFile = (left, right) => left && right && left.dev === right.dev && left.ino === right.ino;

function ownedSocket(metadata) {
  return metadata?.isSocket() && metadata.uid === process.getuid() && (metadata.mode & 0o777) === 0o600;
}

async function socketIsLive(path) {
  return new Promise((resolvePromise, reject) => {
    const socket = createConnection(path);
    socket.setTimeout(1000);
    socket.once("connect", () => { socket.destroy(); resolvePromise(true); });
    socket.once("timeout", () => { socket.destroy(); reject(new Error("Private credential socket probe timed out")); });
    socket.once("error", error => ["ECONNREFUSED", "ENOENT"].includes(error.code) ? resolvePromise(false) : reject(error));
  });
}

// Call only while holding the instance's service lock and after checking its
// previous PID/start identity. A socket file contains no credential bytes.
export async function clearStaleRuntimeSocket(config) {
  const path = runtimeTokenSocketPath(config);
  const metadata = await socketStat(path);
  if (!metadata) return;
  invariant(ownedSocket(metadata), "REVISION_CONFLICT", "Refusing an unowned private credential socket");
  invariant(!await socketIsLive(path), "REVISION_CONFLICT", "Private credential socket is still in use");
  invariant(sameFile(metadata, await socketStat(path)), "REVISION_CONFLICT", "Private credential socket changed during recovery");
  await rm(path);
}

export class RuntimeCredentials {
  constructor(config, tokenProvider) {
    this.path = runtimeTokenSocketPath(config);
    this.tokenProvider = tokenProvider;
    this.server = null;
    this.identity = null;
    this.clients = new Set();
  }

  async start() {
    this.server = createServer(socket => {
      this.clients.add(socket);
      socket.on("close", () => this.clients.delete(socket));
      socket.on("error", () => {});
      socket.setTimeout(2000, () => socket.destroy());
      socket.setEncoding("utf8");
      let request = "";
      let handled = false;
      socket.on("data", chunk => {
        if (handled) return socket.destroy();
        request += chunk;
        if (request.length > REQUEST.length || !REQUEST.startsWith(request)) return socket.destroy();
        if (request !== REQUEST) return;
        handled = true;
        Promise.resolve().then(this.tokenProvider).then(token => {
          if (!socket.destroyed) socket.end(`${JSON.stringify({ token })}\n`);
        }).catch(() => socket.destroy());
      });
    });
    try {
      await new Promise((resolvePromise, reject) => {
        this.server.once("error", reject);
        this.server.listen(this.path, resolvePromise);
      });
      this.identity = await lstat(this.path);
      await chmod(this.path, 0o600);
      return this.path;
    } catch (error) {
      await this.close();
      throw error;
    }
  }

  async close() {
    for (const socket of this.clients) socket.destroy();
    if (this.server) await new Promise((resolvePromise, reject) => this.server.close(error => error && error.code !== "ERR_SERVER_NOT_RUNNING" ? reject(error) : resolvePromise()));
    this.server = null;
    if (sameFile(this.identity, await socketStat(this.path))) await rm(this.path, { force: true });
    this.identity = null;
  }
}

export async function readRuntimeToken(config, runtime) {
  const expectedPath = runtimeTokenSocketPath(config);
  const sameController = async () => {
    if (!Number.isInteger(runtime.pid) || runtime.pid < 1 || !runtime.processStartTime) return false;
    const identity = await processIdentity(runtime.pid);
    return identity && !["Z", "X"].includes(identity.state) && String(identity.startTimeTicks) === String(runtime.processStartTime);
  };
  invariant(runtime.localTokenSocket === expectedPath && await sameController() && ownedSocket(await socketStat(expectedPath)), "AUTH_REQUIRED", "Cannot verify the active Controller's private temporary-Token channel");
  const token = await new Promise((resolvePromise, reject) => {
    const socket = createConnection(expectedPath);
    let content = "";
    const fail = error => { socket.destroy(); reject(new PiWorkError("AUTH_REQUIRED", "Cannot read the active Controller's temporary Token through its private channel", { cause: error })); };
    socket.setTimeout(3000, () => fail(new Error("Private credential request timed out")));
    socket.setEncoding("utf8");
    socket.once("error", fail);
    socket.once("connect", () => socket.write(REQUEST));
    socket.on("data", chunk => {
      content += chunk;
      if (content.length > 6144) fail(new Error("Private credential response is too large"));
    });
    socket.once("end", () => {
      try { resolvePromise(validateApiToken(JSON.parse(content).token)); } catch (error) { fail(error); }
    });
  });
  invariant(await sameController(), "AUTH_REQUIRED", "Controller identity changed while reading its temporary Token");
  return token;
}
