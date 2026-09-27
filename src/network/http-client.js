import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { PiWorkError, invariant } from "../core/errors.js";
import { normalizeHostname } from "../permissions/network-policy.js";

export function attachmentResponse(headers) {
  const type = String(headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
  return /attachment/i.test(String(headers["content-disposition"] ?? ""))
    || Boolean(type && !/^text\//.test(type) && !/^(application\/(?:json|ld\+json|xml|xhtml\+xml|javascript|x-javascript|graphql-response\+json)|image\/svg\+xml)$/.test(type) && !type.endsWith("+json") && !type.endsWith("+xml"));
}

export function requestPinned(target, endpoint, options = {}) {
  return new Promise((resolvePromise, reject) => {
    const transport = target.protocol === "https:" ? httpsRequest : httpRequest;
    const request = transport({
      protocol: target.protocol, hostname: normalizeHostname(target.hostname), port: target.port || undefined,
      path: `${target.pathname}${target.search}`, method: options.method ?? "GET",
      headers: { "user-agent": "Pi-Workbench", accept: "*/*", "accept-encoding": "identity", ...options.headers },
      family: endpoint.family,
      lookup: (_hostname, _options, callback) => callback(null, endpoint.address, endpoint.family),
    }, async response => {
      response.pause();
      const status = response.statusCode ?? 0;
      const result = { status, headers: response.headers, body: Buffer.alloc(0), url: target.href };
      response.on("error", reject);
      response.once("aborted", () => reject(new PiWorkError("VALIDATION_FAILED", "Remote response was interrupted")));
      if ([301, 302, 303, 307, 308].includes(status)) {
        resolvePromise(result);
        response.destroy();
        return;
      }
      try {
        await options.onResponse?.(result);
        const length = Number(response.headers["content-length"] ?? 0);
        invariant(!length || length <= options.maxBytes, "VALIDATION_FAILED", "Remote content exceeds the configured size limit");
      } catch (error) { reject(error); response.destroy(); return; }
      const chunks = [];
      let received = 0;
      response.on("data", chunk => {
        received += chunk.length;
        if (received > options.maxBytes) { request.destroy(new PiWorkError("VALIDATION_FAILED", "Remote content exceeds the configured size limit")); return; }
        chunks.push(chunk);
      });
      response.once("end", () => resolvePromise({ ...result, body: Buffer.concat(chunks) }));
      response.resume();
    });
    request.once("error", reject);
    const abort = () => request.destroy(new PiWorkError("VALIDATION_FAILED", "HTTP request aborted or timed out", { retryable: true }));
    if (options.signal?.aborted) { abort(); return; }
    options.signal?.addEventListener("abort", abort, { once: true });
    request.once("close", () => options.signal?.removeEventListener("abort", abort));
    request.end(options.body || undefined);
  });
}

export async function policyRequest(policy, input, context, options = {}) {
  let current = { method: "GET", headers: {}, body: "", ...input };
  const redirectChain = [];
  for (let redirects = 0; redirects <= 5; redirects++) {
    const target = options.targetOnly ? await policy.target(current.url, context) : await policy.request(current, context);
    const response = await requestPinned(target.url, target.endpoint, { ...options, ...current, signal: options.signal ?? context.signal });
    if (![301, 302, 303, 307, 308].includes(response.status)) return { ...response, redirectChain };
    invariant(response.headers.location, "VALIDATION_FAILED", "Redirect has no Location header");
    const next = new URL(response.headers.location, target.url);
    // Check every hop before even asking for operation-specific redirected scope.
    await policy.target(next.href, context);
    await options.onRedirect?.(next, response);
    const headers = { ...current.headers };
    if (next.origin !== target.url.origin) for (const key of Object.keys(headers)) if (/authorization|cookie|api[-_]?key|token|secret/i.test(key)) delete headers[key];
    const toGet = response.status === 303 && current.method !== "HEAD" || [301, 302].includes(response.status) && current.method === "POST";
    if (toGet) { delete headers["content-type"]; delete headers["content-length"]; }
    redirectChain.push(target.url.origin);
    current = { ...current, url: next.href, headers, ...(toGet ? { method: "GET", body: "" } : {}) };
  }
  throw new PiWorkError("VALIDATION_FAILED", "Too many HTTP redirects");
}
