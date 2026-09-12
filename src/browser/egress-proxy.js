import { createServer, request as httpRequest } from "node:http";
import { connect as netConnect } from "node:net";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

function privateAddress(address) {
  const normalized = String(address).toLowerCase().split("%")[0];
  const mapped = normalized.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/)?.[1];
  const ipv4 = mapped ?? (/^\d+\.\d+\.\d+\.\d+$/.test(normalized) ? normalized : null);
  if (ipv4) {
    const octets = ipv4.split(".").map(Number);
    if (octets.length !== 4 || octets.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return true;
    const [a, b] = octets;
    return a === 0 || a === 10 || a === 127 || a >= 224
      || a === 100 && b >= 64 && b <= 127
      || a === 169 && b === 254
      || a === 172 && b >= 16 && b <= 31
      || a === 192 && [0, 2, 168].includes(b)
      || a === 198 && (b === 18 || b === 19 || b === 51)
      || a === 203 && b === 0;
  }
  return normalized === "::1" || normalized === "::"
    || /^f[cd][0-9a-f]{2}:/i.test(normalized)
    || /^fe[89ab][0-9a-f]:/i.test(normalized)
    || /^ff/i.test(normalized)
    || normalized.startsWith("2001:db8:");
}

export function normalizeHostname(hostname) {
  return String(hostname).toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
}

export function hostnameMatches(hostname, domain) {
  const candidate = normalizeHostname(hostname);
  const allowed = normalizeHostname(domain);
  return candidate === allowed || candidate.endsWith(`.${allowed}`);
}

function effectivePort(protocol, port) {
  return Number(port || (protocol === "https:" ? 443 : 80));
}

function authorityKey(hostname, port) {
  return `${normalizeHostname(hostname)}:${Number(port)}`;
}

function parseConnectAuthority(value) {
  const url = new URL(`http://${value}`);
  return { hostname: normalizeHostname(url.hostname), port: Number(url.port || 443) };
}

async function resolvedAddresses(hostname) {
  const normalized = normalizeHostname(hostname);
  if (isIP(normalized)) return [{ address: normalized, family: isIP(normalized) }];
  return lookup(normalized, { all: true, verbatim: true });
}

export class BrowserEgressProxy {
  constructor(domains = [], options = {}) {
    this.domains = domains.map(normalizeHostname);
    this.authorities = new Map();
    this.blocked = [];
    this.server = null;
    this.port = null;
    this.sockets = new Set();
    this.onBlocked = options.onBlocked ?? (() => {});
  }

  authorizeNavigation(url, options = {}) {
    const parsed = url instanceof URL ? url : new URL(url);
    this.authorities.set(authorityKey(parsed.hostname, effectivePort(parsed.protocol, parsed.port)), {
      hostname: normalizeHostname(parsed.hostname),
      allowPrivate: options.allowPrivate === true,
    });
  }

  decision(hostname, port) {
    const normalized = normalizeHostname(hostname);
    if (this.domains.some((domain) => hostnameMatches(normalized, domain))) return { allowed: true, allowPrivate: true, rule: "permission-domain" };
    const navigation = this.authorities.get(authorityKey(normalized, port));
    if (navigation) return { allowed: true, allowPrivate: navigation.allowPrivate, rule: "navigation-origin" };
    return { allowed: false, allowPrivate: false, rule: "domain-not-authorized" };
  }

  recordBlocked(url, reason) {
    const entry = { url, reason, at: new Date().toISOString() };
    this.blocked.push(entry);
    if (this.blocked.length > 100) this.blocked.shift();
    try { Promise.resolve(this.onBlocked(entry)).catch(() => {}); } catch {}
  }

  async endpoint(hostname, port, rawUrl) {
    const decision = this.decision(hostname, port);
    if (!decision.allowed) {
      this.recordBlocked(rawUrl, decision.rule);
      return null;
    }
    let addresses;
    try {
      addresses = await resolvedAddresses(hostname);
    } catch (error) {
      this.recordBlocked(rawUrl, `dns:${error.code ?? "failed"}`);
      return null;
    }
    if (!addresses.length || !decision.allowPrivate && addresses.some((entry) => privateAddress(entry.address))) {
      this.recordBlocked(rawUrl, "private-address-not-authorized");
      return null;
    }
    return addresses[0];
  }

  async handleHttp(request, response) {
    let target;
    try {
      target = new URL(request.url);
    } catch {
      response.writeHead(400).end();
      return;
    }
    if (target.protocol !== "http:" || target.username || target.password) {
      this.recordBlocked(request.url, "unsupported-proxy-url");
      response.writeHead(403).end();
      return;
    }
    const port = effectivePort(target.protocol, target.port);
    const endpoint = await this.endpoint(target.hostname, port, target.href);
    if (!endpoint) {
      response.writeHead(403, { "content-type": "text/plain", connection: "close" });
      response.end("Pi Workbench browser egress policy denied this origin.\n");
      return;
    }
    const headers = { ...request.headers, host: target.host };
    for (const name of ["proxy-authorization", "proxy-connection", "connection"]) delete headers[name];
    const upstream = httpRequest({
      host: endpoint.address,
      family: endpoint.family,
      port,
      method: request.method,
      path: `${target.pathname}${target.search}`,
      headers,
    }, (upstreamResponse) => {
      response.writeHead(upstreamResponse.statusCode ?? 502, upstreamResponse.headers);
      upstreamResponse.pipe(response);
    });
    upstream.on("error", () => { if (!response.headersSent) response.writeHead(502); response.end(); });
    request.pipe(upstream);
  }

  async handleConnect(request, client, head) {
    let target;
    try {
      target = parseConnectAuthority(request.url);
    } catch {
      client.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
      return;
    }
    const endpoint = await this.endpoint(target.hostname, target.port, `https://${request.url}/`);
    if (!endpoint) {
      client.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      return;
    }
    const upstream = netConnect({ host: endpoint.address, family: endpoint.family, port: target.port });
    upstream.once("connect", () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length) upstream.write(head);
      client.pipe(upstream);
      upstream.pipe(client);
    });
    upstream.once("error", () => client.end("HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n"));
    client.once("error", () => upstream.destroy());
  }

  async start() {
    if (this.server) return this.port;
    this.server = createServer((request, response) => this.handleHttp(request, response).catch(() => { if (!response.headersSent) response.writeHead(502); response.end(); }));
    this.server.on("connection", (socket) => {
      this.sockets.add(socket);
      socket.once("close", () => this.sockets.delete(socket));
    });
    this.server.on("connect", (request, socket, head) => this.handleConnect(request, socket, head).catch(() => socket.destroy()));
    await new Promise((resolvePromise, reject) => {
      this.server.once("error", reject);
      this.server.listen(0, "127.0.0.1", () => { this.server.off("error", reject); resolvePromise(); });
    });
    this.port = this.server.address().port;
    return this.port;
  }

  async close() {
    if (!this.server) return;
    const server = this.server;
    this.server = null;
    for (const socket of this.sockets) socket.destroy();
    this.sockets.clear();
    await new Promise((resolvePromise) => server.close(resolvePromise));
    this.port = null;
  }
}

export { privateAddress };
