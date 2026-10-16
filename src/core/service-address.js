// Wildcard bind addresses are not client destinations. Keep local CLI/RPC
// traffic on loopback even when the UI is reachable from other machines.
export function localServiceUrl(host, port) {
  const destination = host === "0.0.0.0" ? "127.0.0.1" : host === "::" ? "::1" : host;
  return `http://${destination.includes(":") ? `[${destination}]` : destination}:${port}`;
}
