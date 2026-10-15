import { PiWorkError, invariant } from "../core/errors.js";

export function gitRepository(raw) {
  let url;
  try { url = new URL(raw); } catch { throw new PiWorkError("VALIDATION_FAILED", "Git requires an explicit HTTP(S) repository URL"); }
  invariant(["https:", "http:"].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash, "PERMISSION_DENIED", "Git remote tools support credential-free HTTP(S) URLs only; SSH, git://, URL credentials and query tokens are not supported");
  return url.href.replace(/\/+$/, "");
}

export function gitBranch(value) {
  invariant(typeof value === "string" && value.length <= 250 && /^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(value) && !value.includes("..") && !value.includes("//") && !value.includes("@{") && !value.endsWith(".") && value.split("/").every(part => part && !part.startsWith(".") && !part.endsWith(".lock")), "VALIDATION_FAILED", "Specify one plain branch/tag name, not an option, refspec, wildcard or revision expression");
  return value;
}

export function gitReference(value, operation) {
  gitBranch(value);
  const qualified = value.startsWith("refs/");
  invariant(!qualified || value.startsWith("refs/heads/") || value.startsWith("refs/tags/"), "VALIDATION_FAILED", "Git supports only refs/heads/ or refs/tags/ qualified references");
  const kind = value.startsWith("refs/tags/") ? "tag" : value.startsWith("refs/heads/") ? "branch" : null;
  const name = qualified ? value.slice(kind === "tag" ? 10 : 11) : value;
  gitBranch(name);
  invariant(operation !== "pull" || kind !== "tag", "VALIDATION_FAILED", "Git pull supports branches only; use git_fetch for a tag");
  return { name, candidates: qualified ? [value] : operation === "pull" ? [`refs/heads/${name}`] : [`refs/heads/${name}`, `refs/tags/${name}`] };
}

export function gitCommit(value) {
  invariant(value === null || typeof value === "string" && /^[a-f0-9]{40}$/.test(value), "VALIDATION_FAILED", "Git commit must be null or a full lowercase 40-character SHA-1 commit");
  return value;
}
