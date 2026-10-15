import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { PiWorkError } from "../core/errors.js";

export class RpcClient extends EventEmitter {
  constructor(executable, arguments_, options = {}) {
    super();
    this.executable = executable;
    this.arguments = arguments_;
    this.options = options;
    this.child = null;
    this.buffer = "";
    this.pending = new Map();
    this.nextId = 1;
    this.stderr = "";
    this.closed = false;
  }

  async start() {
    this.child = spawn(this.executable, this.arguments, {
      cwd: this.options.cwd,
      env: this.options.env,
      stdio: ["pipe", "pipe", "pipe"],
      detached: true,
    });
    this.child.stdout.on("data", (chunk) => this.consume(chunk));
    this.child.stderr.on("data", (chunk) => {
      this.stderr = `${this.stderr}${chunk}`.slice(-1024 * 1024);
      this.emit("stderr", String(chunk));
    });
    this.child.on("error", (error) => this.failAll(error));
    this.child.on("exit", (code, signal) => {
      this.closed = true;
      const error = new PiWorkError("INTERNAL_ERROR", `Pi RPC exited (code=${code}, signal=${signal})`, { details: { code, signal, stderr: this.stderr.slice(-16000) } });
      this.failAll(error);
      this.emit("exit", { code, signal });
    });
    await new Promise((resolvePromise, reject) => {
      const timer = setTimeout(() => reject(new PiWorkError("INTERNAL_ERROR", "Pi RPC did not start")), this.options.startTimeoutMs ?? 5000);
      this.child.once("spawn", () => { clearTimeout(timer); resolvePromise(); });
      this.child.once("error", (error) => { clearTimeout(timer); reject(error); });
    });
    return this;
  }

  consume(chunk) {
    this.buffer += chunk.toString("utf8");
    while (true) {
      const newline = this.buffer.indexOf("\n");
      if (newline < 0) break;
      let line = this.buffer.slice(0, newline);
      this.buffer = this.buffer.slice(newline + 1);
      if (line.endsWith("\r")) line = line.slice(0, -1);
      if (!line) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch (error) {
        this.emit("protocol_error", new PiWorkError("INTERNAL_ERROR", "Pi RPC emitted invalid JSONL", { cause: error, details: { line: line.slice(0, 1000) } }));
        continue;
      }
      if (message.type === "response" && message.id && this.pending.has(message.id)) {
        const pending = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.success) pending.resolve(message.data ?? message);
        else pending.reject(new PiWorkError("INTERNAL_ERROR", `Pi RPC command ${message.command} failed`, { details: message }));
      }
      this.emit("message", message);
      if (message.type) this.emit(message.type, message);
    }
  }

  command(type, fields = {}, timeoutMs = 10000) {
    if (!this.child || this.closed) return Promise.reject(new PiWorkError("INTERNAL_ERROR", "Pi RPC is not running"));
    const id = `rpc-${this.nextId++}`;
    return new Promise((resolvePromise, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new PiWorkError("INTERNAL_ERROR", `Pi RPC command timed out: ${type}`));
      }, timeoutMs);
      timer.unref();
      this.pending.set(id, {
        resolve: (value) => { clearTimeout(timer); resolvePromise(value); },
        reject: (error) => { clearTimeout(timer); reject(error); },
      });
      this.child.stdin.write(`${JSON.stringify({ id, type, ...fields })}\n`, (error) => {
        if (error) {
          clearTimeout(timer);
          this.pending.delete(id);
          reject(error);
        }
      });
    });
  }

  waitForEvent(type, timeoutMs, options = {}) {
    return new Promise((resolvePromise, reject) => {
      let timer;
      const cleanup = () => {
        clearTimeout(timer);
        this.off(type, listener);
        options.signal?.removeEventListener("abort", aborted);
      };
      const listener = (event) => { cleanup(); resolvePromise(event); };
      const aborted = () => { cleanup(); reject(options.signal.reason); };
      if (options.signal?.aborted) { aborted(); return; }
      timer = setTimeout(() => {
        cleanup();
        reject(new PiWorkError("BUDGET_EXHAUSTED", `Timed out waiting for Pi event ${type}`));
      }, timeoutMs);
      timer.unref();
      this.once(type, listener);
      options.signal?.addEventListener("abort", aborted, { once: true });
    });
  }

  failAll(error) {
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
  }

  async stop(graceMs = 5000) {
    if (!this.child || this.closed) return;
    const child = this.child;
    child.stdin.end();
    const exited = new Promise((resolvePromise) => child.once("exit", resolvePromise));
    const waitWithin = async (timeoutMs) => {
      let timer;
      try { return await Promise.race([exited.then(() => true), new Promise((resolvePromise) => { timer = setTimeout(() => resolvePromise(false), timeoutMs); })]); }
      finally { clearTimeout(timer); }
    };
    const graceful = await waitWithin(graceMs);
    if (!graceful) {
      try { process.kill(-child.pid, "SIGTERM"); } catch {}
      const terminated = await waitWithin(1000);
      if (!terminated) { try { process.kill(-child.pid, "SIGKILL"); } catch {} }
    }
    this.closed = true;
  }

  abort() {
    return this.command("abort", {}, 15000);
  }

  steer(message) {
    return this.command("steer", { message }, 10000);
  }
}
