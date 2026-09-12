import test from "node:test";
import assert from "node:assert/strict";
import { BrowserEgressProxy, hostnameMatches, privateAddress } from "../../src/browser/egress-proxy.js";

test("browser egress domain matching respects component boundaries", () => {
  assert.equal(hostnameMatches("api.example.com", "example.com"), true);
  assert.equal(hostnameMatches("example.com", "example.com"), true);
  assert.equal(hostnameMatches("notexample.com", "example.com"), false);
});

test("browser egress allows only permission domains or an exact navigation authority", () => {
  const proxy = new BrowserEgressProxy(["example.com"]);
  assert.equal(proxy.decision("cdn.example.com", 443).allowed, true);
  assert.equal(proxy.decision("example.net", 443).allowed, false);
  proxy.authorizeNavigation("https://example.net/read", { allowPrivate: false });
  assert.equal(proxy.decision("example.net", 443).allowed, true);
  assert.equal(proxy.decision("example.net", 80).allowed, false);
});

test("private-address classification covers loopback and local ranges", () => {
  for (const address of ["127.0.0.1", "10.1.2.3", "172.16.1.1", "192.168.1.1", "::1", "fd00::1", "fe80::1"]) assert.equal(privateAddress(address), true);
  assert.equal(privateAddress("1.1.1.1"), false);
  assert.equal(privateAddress("2606:4700:4700::1111"), false);
});
