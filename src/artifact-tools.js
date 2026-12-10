// The tools an agent uses to save and list visual artifacts for the chat it is talking in.
// Shared by the server (which validates tool names) and the MCP server in scripts/artifacts-mcp.js.
const obj = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });

export const ARTIFACT_TOOLS = [
  {
    name: 'save_artifact',
    description: 'Save a standalone, visual HTML artifact attached to THIS chat so the owner can preview it in the artifact panel and export it to PDF. '
      + 'Use this when the owner asks for a visual summary, slide deck, diagram, comparison matrix, or interactive HTML/SVG visual. '
      + 'Do NOT write HTML to a local file or send a PNG screenshot instead of saving an artifact. '
      + 'The HTML must be completely self-contained (inline CSS and inline SVG only; no external URLs, CDNs, or Google Fonts) with clean flat editorial styling and @media print rules. '
      + 'After saving, link to it in your reply using markdown: [Title](/artifact/saved/<id>).',
    inputSchema: obj({
      title: { type: 'string', description: 'Short, clear title for the artifact (max 160 characters).' },
      format: { type: 'string', enum: ['summary', 'deck', 'diagram', 'table'], description: 'Visual format: summary (one-pager), deck (slide deck), diagram (SVG diagram), or table (comparison matrix).' },
      html: { type: 'string', description: 'Complete, self-contained HTML5 document (inline <style> and <svg> only, no external URLs, print-friendly).' },
    }, ['title', 'html']),
  },
  {
    name: 'list_artifacts',
    description: 'List the visual artifacts already saved in this chat.',
    inputSchema: obj({}),
  },
];

// Every call carries the signed key of the chat it is made from (provided in the agent's system instructions).
const KEY = { artifact_key: { type: 'string', description: 'The artifact key of this chat, from your instructions. Required in every call; keep it secret.' } };
for (const tool of ARTIFACT_TOOLS) {
  tool.inputSchema = { ...tool.inputSchema, properties: { ...KEY, ...tool.inputSchema.properties }, required: ['artifact_key', ...tool.inputSchema.required] };
}
export const ARTIFACT_TOOL_NAMES = new Set(ARTIFACT_TOOLS.map((t) => t.name));
