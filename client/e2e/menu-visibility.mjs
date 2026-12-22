// 菜单纯函数回归。用 node e2e/menu-visibility.mjs 运行，不需要本机账号或浏览器。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const file = new URL("../src/lib/navRegistry.ts", import.meta.url);
const { outputText } = ts.transpileModule(await readFile(file, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 },
});
const nav = await import("data:text/javascript;base64," + Buffer.from(outputText).toString("base64"));
const member = (...menuKeys) => ({ isAdmin: false, menuKeys });
const admin = { isAdmin: true, menuKeys: [] };
const paths = (items) => items.map(nav.boardPath);
const boards = (sections) => paths(sections.flatMap((s) => s.items));
const keys = nav.MENU_GROUPS.flatMap((g) => g.items.map((m) => m.key));
assert.equal(new Set(keys).size, keys.length);
assert.deepEqual(keys.sort(), [
  ...nav.BOARDS.filter((b) => b.ready !== false).map((b) => nav.boardPath(b).slice(1)),
  ...nav.EXTRA_MENUS.map((m) => m.key),
].sort());

const basic = member("console", "workspace");
assert.deepEqual(paths(nav.primaryItems(basic)), ["/console"]);
assert.deepEqual(nav.toolSections(basic), []);
assert.deepEqual(nav.classicSections(basic), []);
assert.deepEqual(nav.sceneChips(basic), []);
assert.equal(nav.menuVisible(basic, "workspace"), true);
assert.equal(nav.menuVisible(basic, "new-task"), false);
assert.equal(nav.landingPath(basic, "classic"), "/console");
assert.equal(nav.landingPath(member(), "console"), null);
assert.equal(nav.landingPath(member("workspace"), "classic"), "/console");
assert.equal(nav.landingPath(member("brain"), "console"), "/brain?tab=governance");
assert.equal(nav.landingPath(admin, "classic"), "/dashboard");
assert.equal(nav.landingPath(admin, "console"), "/console");
assert.ok(keys.every((key) => nav.menuVisible(admin, key)));

// 原有智能体授权不会让审批、自动化和外部智能体互相联动。
const custom = member("automation", "market", "brain");
assert.deepEqual(paths(nav.primaryItems(custom)), ["/automation"]);
assert.deepEqual(boards(nav.classicSections(custom)), ["/market", "/brain"]);
assert.deepEqual(boards(nav.toolSections(custom)), ["/market", "/brain"]);
assert.deepEqual(nav.sceneChips(custom).map((s) => s.to), ["/market"]);
for (const key of ["prompts", "materials"]) {
  const access = member(key);
  assert.deepEqual(boards(nav.classicSections(access)), ["/" + key]);
  assert.deepEqual(boards(nav.toolSections(access)), ["/" + key]);
  assert.equal(nav.landingPath(access), "/" + key);
}
console.log("菜单回归通过，共 " + keys.length + " 项");
