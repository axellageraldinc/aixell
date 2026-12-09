import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openuiToHtml, repairOpenUI } from '../../public/lib/openui-static.js';

const PROGRAM = `root = Card([head, tabs, fu])
head = CardHeader("Roles", "All senior")
tabs = Tabs([t1, t2])
t1 = TabItem("a", "First", [a1, a2])
a1 = TextContent("**Persona:** one \\"quoted\\"")
a2 = TagBlock(["x", "y<z"])
t2 = TabItem("b", "Second", [b1, tbl, chart])
b1 = MarkDownRenderer("- item")
tbl = Table([Col("Name", ["p", "q"]), Col("Score", [1, 2], "number")])
chart = BarChart(["Jan", "Feb"], [Series("Sales", [3, 4])])
fu = FollowUpBlock([FollowUpItem("next?")])`;

test('every tab, table and chart value is written out; follow-up buttons are not', () => {
  const html = openuiToHtml(PROGRAM);
  for (const want of ['<h4>Roles</h4>', '<h4>First</h4>', '<h4>Second</h4>', '&quot;quoted&quot;', 'x</span>', 'y&lt;z', '<th>Name</th>', '<td>q</td>', '<td>2</td>', '<th>Sales</th>', '<td>Feb</td>', '<td>4</td>']) assert.ok(html.includes(want), `${want} in ${html}`);
  assert.doesNotMatch(html, /next\?/);
});

test('a program it cannot write out throws, so the caller keeps the source', () => {
  assert.throws(() => openuiToHtml('root = Mystery("x")'), /no static form/);
  assert.throws(() => openuiToHtml('root = Card([missing])'), /unknown name/);
  assert.throws(() => openuiToHtml('root = Card(['), /openui/);
});

test('repairOpenUI splices orphaned top-level Card children in statement order', () => {
  const broken = `root = Card([head, t1, t2, note])
head = CardHeader("Library", "Checked")
t1 = InlineHeader("Platinum", "Out of the box")
p1 = TagBlock(["Hades", "God of War"], "sm")
t2 = InlineHeader("Gold", "Minor tweaks")
g1 = TagBlock(["Cyberpunk 2077", "Returnal"], "sm")
note = Callout("warning", "Driver note", "Check version")`;
  const repaired = repairOpenUI(broken);
  assert.ok(repaired.startsWith('root = Card([head, t1, p1, t2, g1, note])\n'), repaired);
  const html = openuiToHtml(broken);
  assert.match(html, /Platinum[\s\S]*Hades[\s\S]*God of War[\s\S]*Gold[\s\S]*Cyberpunk 2077[\s\S]*Returnal[\s\S]*Driver note/);
});

test('repairOpenUI leaves valid programs, helpers, sources, and unparseable text intact', () => {
  assert.equal(repairOpenUI(PROGRAM), PROGRAM);
  assert.equal(repairOpenUI('root = Card(['), 'root = Card([');
  const withSources = `root = Card([head], [src1])
head = CardHeader("Title")
extra = TagBlock(["Alpha"])
orphanHelper = Col("Unused", ["x"])
src1 = {title: "Ref", url: "https://example.com"}`;
  assert.ok(repairOpenUI(withSources).startsWith('root = Card([head, extra], [src1])\n'));
});
