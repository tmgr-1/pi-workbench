import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { GOAL_STATES, WORK_ITEM_STATES, WORKER_ROLES, APPROVAL_STATES, PROCESS_STATES, DIRECTION_STATES, CYCLE_STATES, CYCLE_TYPES, SUPERVISOR_DECISIONS } from "../../src/domain/constants.js";
import { goalSections } from "../../src/web/navigation.js";
import { enumLabel, getLocale, hasTranslation, selectLocale, setLocale, t, translations } from "../../src/web/i18n.js";

test("Web UI translations are complete for static markup, literal calls, and public states", async () => {
  const html = await readFile(new URL("../../src/web/index.html", import.meta.url), "utf8");
  const script = (await Promise.all(["app.js", "navigation.js", "goal-deletion.js", "approval-card.js", "goal-design-controls.js", "connection-control.js"].map(name => readFile(new URL(`../../src/web/${name}`, import.meta.url), "utf8")))).join("\n");
  const plainText = [...html.matchAll(/>([^<>]+)</g)].map((match) => match[1].trim()).filter(Boolean);
  const untranslated = plainText.filter((value) => !hasTranslation(value) && !/^(?:π|\d+|Pi Workbench|API Token|Markdown|OpenAPI|\.|\.\.)$/.test(value));
  assert.deepEqual(untranslated, []);
  const attributes = [...html.matchAll(/(?:aria-label|placeholder)="([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(attributes.filter((value) => !hasTranslation(value)), []);
  const literals = [...script.matchAll(/\bt\(("(?:\\.|[^"\\])*")/g)].map((match) => JSON.parse(match[1]));
  assert.deepEqual(literals.filter((key) => !hasTranslation(key)), []);
  for (const section of goalSections) {
    assert.ok(hasTranslation(section.label), section.label);
    assert.ok(hasTranslation(section.description), section.description);
  }
  for (const value of [...GOAL_STATES, ...WORK_ITEM_STATES, ...WORKER_ROLES, ...APPROVAL_STATES, ...PROCESS_STATES, ...DIRECTION_STATES, ...CYCLE_TYPES, ...CYCLE_STATES, ...SUPERVISOR_DECISIONS]) {
    assert.equal(hasTranslation(`enum.${value}`), true, value);
  }
  for (const [key, value] of Object.entries(translations)) {
    assert.ok(key && (typeof value === "string" ? value : Array.isArray(value) && value.length === 2 && value.every((part) => typeof part === "string" && part)), key);
  }
});

test("locale selection and interpolation leave user-supplied values untouched", () => {
  assert.equal(selectLocale(null, "en-GB"), "en-US");
  assert.equal(selectLocale(null, "zh-CN"), "zh-CN");
  assert.equal(selectLocale("zh-CN", "en-US"), "zh-CN");
  setLocale("en-US");
  assert.equal(getLocale(), "en-US");
  assert.equal(t("等待你回答：{question}", { question: "原样保留 / keep verbatim" }), "Waiting for your answer: 原样保留 / keep verbatim");
  assert.equal(enumLabel("WAITING_HUMAN"), "Waiting for human");
  setLocale("zh-CN");
  assert.equal(enumLabel("WAITING_HUMAN"), "等待人工");
});
