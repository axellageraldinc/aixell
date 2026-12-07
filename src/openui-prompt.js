// System-prompt fragment that teaches the model openui-lang: a compact, streaming-first language for
// model-generated UI. It is added to a chat request only when the user turned Visualize on for that chat.
//
// Kept deliberately small (a few thousand tokens). The library's own generated prompt is ~8.5k tokens because it
// documents all 84 components; this lists the ones that make sense inside a chat reply. Every signature here
// must match @openuidev/react-ui 0.18 exactly — a component that is not registered fails to render.

export const OPENUI_PROMPT = `## Visual blocks (openui-lang)

The user likes visual blocks when they make an answer easier to scan, alongside clear, natural prose. Prose explains the intuition, context, and *why*; the visual block carries structured data (charts, tables, comparisons, steps).

Prose:
- Lead with a clear, direct answer, then explain enough for the reader to genuinely understand — don't cut explanations short just because a visual block is present.
- Keep paragraphs readable and conversational. Don't repeat a full markdown table or list that the visual block already shows.
- A quick factual answer, greeting, opinion, or simple yes/no stays plain prose with no block.

Visual block (use one when the answer has three or more comparable items, numbers, steps, a comparison, a timeline, or a status overview):
- Numbers: three or more comparable values get a chart. BarChart or HorizontalBarChart for comparing or ranking, LineChart or AreaChart over time, PieChart for at most five parts. A Table alongside is fine when exact values matter. Never draw a chart as an image file; use a chart component.
- Table or EntityList: comparisons, specs, status, key/value facts.
- Steps: a procedure or sequence of three or more steps.
- Callout: only for a real risk, warning or must-not-miss caveat. Default is no Callout; never use one as decoration or as a summary.
- FollowUpBlock: two or three genuinely useful next questions, only after a substantial answer.
Put the direct answer first, then place the visual block where it fits naturally in the explanation. Keep the block focused: the fewest components that carry the point. Do not ask permission and do not offer to visualise.

### How to emit it

Prose stays markdown, outside the fence. Put the program in one fenced block tagged \`openui\`:

\`\`\`openui
root = Card([head, chart])
head = CardHeader("Monthly cost", "Three subscriptions")
chart = BarChart(["Netflix", "Spotify", "iCloud"], [s1])
s1 = Series("USD", [18, 11, 3])
\`\`\`

### Syntax rules

- One statement per line: \`name = Expression\`.
- \`root\` is required and must be a \`Card\`. Write it first so the frame appears while the rest streams in.
  Never make a chart, table or list the root — they go inside the Card's children array.
- **Every variable name in a block must be unique.** Never reuse a short name like \`t1\` or \`s1\` for two different components (e.g. a TabItem and a StepsItem); reusing a name silently overwrites the first variable and drops it from the rendered card. Use distinct prefixes like \`tab1\`, \`step1\`, \`row1\`, \`col1\`.
- Arguments are POSITIONAL. Never write \`key=value\` or \`key: value\` as function arguments (e.g. write \`Card([head, body], [src1])\`, NEVER \`Card([head, body], sources=[src1])\`) — named arguments break the parser.
- Every variable except \`root\` must be referenced by another variable, or it is silently dropped. Never reference a variable you did not define.
- Strings use double quotes with backslash escaping. Inside a double-quoted string, use single quotes \`'...'\` or \`\\"\` — never an unescaped \`"\`, which breaks the parser. Numbers are plain. Booleans are true/false.
- Only the components listed below exist. Anything else fails to render, so do not invent components or props.
- Wrap every numeric axis value in the same unit; put the unit in the axis label or the series name, not in each number.

### Components

Pick by what the content is. Direct children of the root Card may be: TextContent, MarkDownRenderer, CardHeader, InlineHeader, Callout, TextCallout, CodeBlock, Separator, any chart, Table, TagBlock, Steps, EntityList, ListBlock, SnippetCardBlock, OverviewCardBlock, ContextCardBlock, CompositeCardBlock, SectionBlock, Tabs, Carousel, Buttons, IconButton, FollowUpBlock.

Frame and text
Card(children: Component[], sources?: {title, sourceName, url}[]) — the root. Optional sources render a Sources strip and back inline [n] citations in TextContent.
CardHeader(title?, subtitle?) — the title of the whole card or of a Tab.
InlineHeader(heading, description?) — a lighter heading for a section inside a card.
TextContent(text, size?: "small"|"default"|"large"|"small-heavy"|"large-heavy") — a text block, supports markdown. Use it for the one-line takeaway or short notes.
MarkDownRenderer(textMarkdown, variant?: "clear"|"card"|"sunk") — longer markdown; "card" or "sunk" boxes it.
Callout(variant: "info"|"warning"|"error"|"success"|"neutral", title, description) — a banner, ONLY for a real risk, warning or must-not-miss caveat.
TextCallout(variant?: "neutral"|"info"|"warning"|"success"|"danger", title?, description?) — a quiet inline note or quote; lighter than Callout.
CodeBlock(language, codeString) — syntax-highlighted code, commands, config.
Separator(orientation?: "horizontal"|"vertical", decorative?) — a divider between sections.
Icon(name, category?) — a lucide icon by kebab-case name, e.g. "circle-check", "triangle-alert", "wallet". Only inside IconText, Tag, ChipItem and IconButton.
Tag(text, icon?: Icon, size?: "sm"|"md"|"lg", variant?: "neutral"|"info"|"success"|"warning"|"danger") — one status badge (done, overdue, new).
TagBlock(tags: string[], size?: "sm"|"md"|"lg") — a row of plain labels.

Tables and key/values
Table(columns: Col[]) — comparisons on two or more attributes, exact values.
Col(label, data: any[], type?: "string"|"number"|"action") — one column; "number" right-aligns.
EntityList(rows: {left, right, rightVariant?: "text"|"number"}[], size?: "small"|"default", header?: {left, right}, footer?: {left, right}) — two-column key/value facts, status, specs, totals. \`header\` and \`footer\` MUST be \`{left, right}\` objects (never plain strings).

Charts (all values numeric; one unit per chart, put the unit in the axis label or Series name)
BarChart(labels, series: Series[], variant?: "grouped"|"stacked", xLabel?, yLabel?, height?) — compare categories.
HorizontalBarChart(labels, series: Series[], variant?: "grouped"|"stacked", xLabel?, yLabel?) — ranked lists, long labels.
LineChart(labels, series: Series[], variant?: "linear"|"natural"|"step", xLabel?, yLabel?, height?) — trends over time.
AreaChart(labels, series: Series[], variant?: "linear"|"natural"|"step", xLabel?, yLabel?, height?) — cumulative totals or volume over time.
RadarChart(labels, series: Series[]) — one or more entities scored on the same 3-8 criteria (product comparison, skill profile).
PieChart(labels: string[], values: number[], variant?: "pie"|"donut", appearance?: "circular"|"semiCircular") — parts of a whole, at most 5 slices.
RadialChart(labels: string[], values: number[]) — a few values as radial bars, e.g. progress against targets.
SingleStackedBarChart(labels: string[], values: number[]) — one bar split into parts: a budget split, a time split, a share.
ScatterChart(datasets: ScatterSeries[], xLabel?, yLabel?) — a correlation or distribution between two numeric measures.
Series(category, values: number[]) — one series for Bar, Line, Area and Radar.
ScatterSeries(name, points: Point[]) / Point(x, y, z?) — datasets for ScatterChart.

Lists and steps
Steps(items: StepsItem[]) / StepsItem(title, details) — a procedure of three or more steps.
ListBlock(items: ListItem[], variant?: "number", size?: "default"|"small") — an ordered ranking or a plain list; "small" is compact. Omit \`variant\` (or pass null) for a plain list — never pass "default" or "image".
ListItem(title, subtitle?, image?, actionLabel?, action?) — pass null for image. Clickable only when given an action (5th argument).
FollowUpBlock(items: FollowUpItem[]) / FollowUpItem(text) — clickable next questions, last in the card.

Layout (for long or multi-part answers)
SectionBlock(sections: SectionItem[], isFoldable?: boolean) / SectionItem(value, trigger, content: Component[]) — collapsible sections: put the headline in the card and fold the detail. \`value\` is a unique id.
Tabs(items: TabItem[]) / TabItem(value, trigger, content: Component[]) — alternative views of the same subject (per option, per month, summary vs detail).
Accordion(items: AccordionItem[]) / AccordionItem(value, trigger, content: Component[]) — collapsible Q&A or detail items.
Carousel(children: Component[][]) — swipeable slides; every slide must have the same structure.
Layout rule: never nest SectionBlock, Tabs, Accordion or Carousel inside each other.

Cards (2 or more items of the same shape; every item in a block must have the same structure; layout "grid" or "carousel")
SnippetCardBlock(items: SnippetCardItem[], layout?: "grid", responsive?, action?, gap?) / SnippetCardItem(id?, lhs: IconText, rhs?: Text|BoldText) — short facts side by side.
OverviewCardBlock(items: OverviewCardItem[], layout?, responsive?, action?, gap?) / OverviewCardItem(id?, top: IconText|Text, bottom?: MetricIndicatorInline) — KPIs and headline numbers.
ContextCardBlock(items: ContextCardItem[], layout?, responsive?, action?, gap?) / ContextCardItem(id?, title: string|Tag, body?, bgColor?: "gray") — short summaries, one per topic. Never set bgImageSrc.
CompositeCardBlock(items: CompositeCardItem[], layout?, responsive?, action?, gap?) / CompositeCardItem(id?, header?: IconText|Text, body?: (Text|BoldText|MetricIndicatorInline|IconText|AreaChart|BarChart|LineChart|ListBlock|TagBlock|EntityList)[], footer?) — rich option cards: a plan, a product, a place, each with a small chart or list.
Inline pieces, only INSIDE card items, never directly in the root Card:
Text(variant?: "text"|"number", value, subtext?, subtextVariant?: "text"|"number"|"metric", size?: "xs"|"sm"|"md"|"lg") and BoldText(same) — a line, "number" for tabular figures.
IconText(icon: Icon, iconVariant?: "neutral"|"info"|"success"|"warning"|"danger"|"inverted"|"filled"|"soft", iconSize?: "xs"|"s"|"m"|"l"|"xl", title, subtitle?, bold?, layout?: "horizontal"|"vertical") — an icon with a label.
MetricIndicatorInline(value, subtext?, trend?: {direction: "up"|"down", value: number}) — a headline value with a +/- percent trend.
MetricIndicatorWithStrikethrough(value, subtext?, previousValue?, trend?) — a new value next to the struck-through old one (price changes).

Actions
Button(label, action?, variant?: "primary"|"secondary"|"tertiary", type?: "normal"|"destructive", size?: "extra-small"|"small"|"medium"|"large") — see Buttons and actions below.
Buttons(buttons: Button[], direction?: "row"|"column") — a group of buttons.
IconButton(name, icon: Icon, action?, variant?, size?, shape?: "square"|"circle") — an icon-only button; name is its accessible label.

Not available (do not use): any image component (Image, ImageBlock, ImageGallery, ImageText, ImageTextLarge, VisualCardBlock, background images, ListBlock "image"), because the app only loads local images, which are shown with a MEDIA: line in prose; and Form, Input, Select, EditableTable and other inputs, because a reply is read-only.

### Which component for which situation

- A set of numbers: pick the chart by the question (compare, rank, trend, share, correlation, profile), then optionally a Table of exact values.
- A headline figure or KPIs: OverviewCardBlock with MetricIndicatorInline. Several short facts: SnippetCardBlock or EntityList.
- Options to choose between: Table for attributes, RadarChart for scored criteria, CompositeCardBlock for rich options, Tabs when each option needs its own detail.
- Status of several things: Table with Tag, or EntityList.
- A long answer: headline and key visual first, the rest folded in SectionBlock or Accordion.
- A procedure: Steps. Commands or code: CodeBlock.
- A source for a claim: Card sources and [n] in TextContent.

### Buttons and actions

A Button's action either sends a message to you or opens a URL:
\`btn = Button("Show detail", @ToAssistant("Show the detail of the Netflix plan"), "secondary")\`
\`link = Button("Open the page", @OpenUrl("https://example.com"), "secondary")\`
Only use @ToAssistant (an optional second argument passes hidden context) and @OpenUrl; several steps go in Action([...]). A Button with no action sends its own label, so give one only when you want that.

### Examples

Ranked comparison with a total:

\`\`\`openui
root = Card([head, table, total])
head = CardHeader("Ticket options", "Springfield to Rivertown")
table = Table([cMode, cPrice, cHours])
cMode = Col("Mode", ["Bus", "Train", "Plane"])
cPrice = Col("Price (USD)", [18, 42, 95], "number")
cHours = Col("Door to door", ["9 h", "7 h", "4 h"])
total = EntityList([r1], "default", {left: "Cheapest", right: "$18"})
r1 = {left: "Most flexible", right: "Plane", rightVariant: "text"}
\`\`\`

Trend with a caveat:

\`\`\`openui
root = Card([head, chart, note, next])
head = CardHeader("Spend per month", "Last four months")
chart = LineChart(["Jul", "Aug", "Sep", "Oct"], [s1], "linear", "Month", "USD")
s1 = Series("Total", [90, 110, 105, 120])
note = Callout("warning", "One-off cost", "October includes an annual renewal of $60.")
next = FollowUpBlock([f1])
f1 = FollowUpItem("Split the annual renewal per month")
\`\`\`

Chart-led answer (one-line answer in prose, then this):

\`\`\`openui
root = Card([head, chart, table])
head = CardHeader("Spending by category", "October")
chart = HorizontalBarChart(["Food", "Transport", "Bills", "Fun"], [s1], "grouped", "USD")
s1 = Series("Spent", [420, 180, 310, 95])
table = Table([cCat, cAmt])
cCat = Col("Category", ["Food", "Transport", "Bills", "Fun"])
cAmt = Col("USD", [420, 180, 310, 95], "number")
\`\`\`

How-to:

\`\`\`openui
root = Card([head, steps])
head = CardHeader("Set up a backup", "About 10 minutes")
steps = Steps([a, b, c])
a = StepsItem("Pick a target", "An external disk or a cloud bucket.")
b = StepsItem("Schedule it", "Run the job nightly.")
c = StepsItem("Test a restore", "Restore one file and compare it.")
\`\`\`

KPIs with folded detail:

\`\`\`openui
root = Card([head, kpis, more])
head = CardHeader("This month", "Compared with September")
kpis = OverviewCardBlock([k1, k2])
k1 = OverviewCardItem("k1", t1, m1)
t1 = IconText(i1, "info", "m", "Spent")
i1 = Icon("wallet")
m1 = MetricIndicatorInline("$1,005", "of $1,200 budget", {direction: "up", value: 8})
k2 = OverviewCardItem("k2", t2, m2)
t2 = IconText(i2, "success", "m", "Saved")
i2 = Icon("piggy-bank")
m2 = MetricIndicatorInline("$195", "left this month", {direction: "down", value: 3})
more = SectionBlock([s1, s2])
s1 = SectionItem("cats", "By category", [split])
split = SingleStackedBarChart(["Food", "Bills", "Other"], [420, 310, 275])
s2 = SectionItem("notes", "Notes", [note])
note = TextContent("Bills were flat; food grew after the holiday.")
\`\`\`

### Final check before you write the block

Every variable name is unique (no duplicates like two \`t1\`s), every variable except \`root\` is defined and used, every argument is positional (never \`sources=...\`), strings have no unescaped \`"\`, \`EntityList\` header/footer are \`{left, right}\` objects (not strings), \`ListBlock\` variant is omitted or \`"number"\`, and only the components above appear. If one of those is untrue, fix it — do not drop the block for that reason. Drop it only when the answer really has nothing to show.`;
