import test from "node:test";
import assert from "node:assert/strict";
import { expandedApprovalIds, nextApprovalExpiryDelay, renderApprovalCard } from "../../src/web/approval-card.js";
import { enumLabel, setLocale } from "../../src/web/i18n.js";

function element(tag, options = {}, children = []) {
  const node = {
    tag, children: [], dataset: {}, listeners: {},
    append(...values) { this.children.push(...values); },
    addEventListener(type, listener) { this.listeners[type] = listener; },
  };
  for (const [key, value] of Object.entries(options)) {
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = value;
    else if (key === "data-approval-id") node.dataset.approvalId = value;
    else node[key] = value;
  }
  node.append(...[].concat(children));
  return node;
}

function descendants(node) {
  return [node, ...node.children.flatMap(descendants)];
}

const dependencies = {
  element,
  badge: value => element("span", { text: enumLabel(value) }),
  code: value => element("code", { text: value }),
  onDecision: () => assert.fail("read-only approvals cannot make decisions"),
};

function approval(status = "EXPIRED", id = "approval_example") {
  return {
    id, status, type: "filesystem.read", revision: 2,
    reason: "Read exact shared evidence <script>untrusted</script>",
    requestedScope: { path: "/tmp/shared.txt", access: "read", recursive: false },
    expiresAt: "2026-10-08T12:00:00.000Z",
  };
}

test("only finite legacy grant expiry refreshes; human waiting never schedules expiry", () => {
  const currentTime = Date.parse("2026-10-08T12:00:00.000Z");
  const future = milliseconds => ({ ...approval("APPROVED"), expiresAt: new Date(currentTime + milliseconds).toISOString() });
  assert.equal(nextApprovalExpiryDelay([], currentTime), null);
  assert.equal(nextApprovalExpiryDelay([approval("EXPIRED"), approval("APPROVED"), { ...approval("PENDING"), expiresAt: null }], currentTime), null);
  assert.equal(nextApprovalExpiryDelay([{ ...future(5000), status: "PENDING" }], currentTime), null);
  assert.equal(nextApprovalExpiryDelay([future(5000), future(2000)], currentTime), 2000);
  assert.equal(nextApprovalExpiryDelay([future(-1)], currentTime), null);
  assert.equal(nextApprovalExpiryDelay([future(1)], currentTime), 1000);
  assert.equal(nextApprovalExpiryDelay([future(4_000_000_000)], currentTime), 2_147_483_647);
});

test("expired approval uses a closed native disclosure and retains its read-only details", () => {
  const item = approval();
  const card = renderApprovalCard(item, dependencies);
  assert.equal(card.tag, "details");
  assert.equal(card.open, false);
  assert.equal(card.children[0].tag, "summary");
  assert.equal(card.dataset.approvalId, item.id);
  assert.ok(descendants(card.children[0]).some(node => node.tag === "code" && node.textContent === item.id));
  assert.ok(descendants(card).some(node => node.tag === "p" && node.textContent === item.reason));
  assert.ok(descendants(card).some(node => node.tag === "pre" && node.textContent === JSON.stringify(item.requestedScope, null, 2)));
  assert.equal(descendants(card).filter(node => node.tag === "button").length, 0);
});

test("only EXPIRED is collapsed; pending decisions keep the exact record and revision", async () => {
  for (const status of ["PENDING", "APPROVED", "DENIED", "CANCELLED"]) {
    const item = approval(status);
    const calls = [];
    const card = renderApprovalCard(item, { ...dependencies, expanded: true, onDecision: async (...args) => { calls.push(args); } });
    assert.equal(card.tag, "article", status);
    const buttons = descendants(card).filter(node => node.tag === "button");
    assert.equal(buttons.length, status === "PENDING" ? 4 : 0, status);
    for (const button of buttons) await button.listeners.click();
    assert.deepEqual(calls, status === "PENDING" ? [[item, "once"], [item, "goal"], [item, "deny"], [item, "deny-reason"]] : []);
  }
});

test("one-shot, Goal-scoped and rejection guidance are visible in both languages without HTML interpretation", t => {
  t.after(() => setLocale("zh-CN"));
  for (const locale of ["en-US", "zh-CN"]) {
    setLocale(locale);
    const pending = renderApprovalCard({ ...approval("PENDING"), expiresAt: null, goalId: "goal_owner" }, dependencies);
    const labels = descendants(pending).filter(node => node.tag === "button").map(node => node.textContent);
    assert.deepEqual(labels, locale === "en-US" ? ["This time", "Always in this Goal", "Reject", "Reject because…"] : ["仅下个 Worker 执行一次", "当前 Goal 内始终允许", "拒绝", "拒绝并说明原因…"]);
    const reason = "<script>Use public docs instead</script>";
    const denied = renderApprovalCard({ ...approval("DENIED"), rejectionReason: reason }, dependencies);
    assert.ok(descendants(denied).find(node => node.className === "approval-guidance").textContent.includes(reason));
    assert.ok(descendants(renderApprovalCard({ ...approval("APPROVED"), grantMode: "once", expiresAt: null, consumedAt: "2026-10-09T12:00:00.000Z" }, dependencies)).some(node => node.className === "hint" && /再次尝试|Another attempt/.test(node.textContent)));
    assert.ok(descendants(renderApprovalCard({ ...approval("APPROVED"), grantMode: "goal", expiresAt: null }, dependencies)).some(node => node.className === "hint" && /当前 Goal|this Goal/.test(node.textContent)));
  }
});

test("refresh retains expanded expired cards but new expirations and a fresh page are closed", () => {
  const first = approval("EXPIRED", "approval_first");
  const second = approval("PENDING", "approval_second");
  let cards = [first, second].map(item => renderApprovalCard(item, dependencies));
  const list = {
    querySelectorAll(selector) {
      assert.equal(selector, "details.approval-card[open]");
      return cards.filter(card => card.tag === "details" && card.open);
    },
  };
  cards[0].open = true;
  let expanded = expandedApprovalIds(list);
  assert.deepEqual([...expanded], [first.id]);
  second.status = "EXPIRED";
  cards = [first, second].map(item => renderApprovalCard(item, { ...dependencies, expanded: expanded.has(item.id) }));
  assert.equal(cards[0].open, true);
  assert.equal(cards[1].open, false);
  cards[0].open = false;
  expanded = expandedApprovalIds(list);
  cards = [first, second].map(item => renderApprovalCard(item, { ...dependencies, expanded: expanded.has(item.id) }));
  assert.ok(cards.every(card => card.open === false));
  assert.equal(renderApprovalCard(first, dependencies).open, false);
});

test("expiry guidance is translated and older records without expiresAt still render", t => {
  t.after(() => setLocale("zh-CN"));
  for (const [locale, expires, guidance] of [
    ["en-US", /^Expires: /, /cannot be approved/],
    ["zh-CN", /^有效期至：/, /不能再批准/],
  ]) {
    setLocale(locale);
    const card = renderApprovalCard(approval(), dependencies);
    assert.match(descendants(card).find(node => node.className === "approval-expiry").textContent, expires);
    assert.match(descendants(card).find(node => node.className === "hint").textContent, guidance);
    const legacy = renderApprovalCard({ ...approval(), expiresAt: null }, dependencies);
    assert.ok(!descendants(legacy).some(node => node.className === "approval-expiry"));
  }
});
