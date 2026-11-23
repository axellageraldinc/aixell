import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openuiToHtml } from '../../public/lib/openui-static.js';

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
