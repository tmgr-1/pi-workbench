import { randomBytes } from "node:crypto";

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
let lastMs = -1;
let monotonic = 0;

function encode(value, width) {
  let out = "";
  let current = BigInt(value);
  for (let index = 0; index < width; index += 1) {
    out = ALPHABET[Number(current & 31n)] + out;
    current >>= 5n;
  }
  return out;
}

export function newId(prefix, now = Date.now()) {
  if (now === lastMs) monotonic = (monotonic + 1) & 0xffff;
  else {
    lastMs = now;
    monotonic = randomBytes(2).readUInt16BE(0);
  }
  const time = encode(BigInt(now), 10);
  const random = randomBytes(8).toString("hex").toUpperCase();
  return `${prefix}_${time}${encode(monotonic, 4)}${random}`;
}

export const ids = Object.freeze({
  request: () => newId("req"),
  goal: () => newId("goal"),
  cycle: () => newId("cycle"),
  direction: () => newId("dir"),
  workItem: () => newId("work"),
  run: () => newId("run"),
  session: () => newId("session"),
  handoff: () => newId("handoff"),
  approval: () => newId("approval"),
  context: () => newId("ctx"),
  process: () => newId("process"),
  message: () => newId("message"),
  permission: () => newId("permission"),
});

