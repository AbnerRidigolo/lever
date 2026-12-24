/**
 * Renders a tool result for the prompt as delimited data (AC-5.4). Every `<` is escaped, which
 * JSON allows, so text stored in the database can neither close the block nor open another one.
 */
export function serializeToolResult(tool: string, data: unknown): string {
  const json = JSON.stringify(data).replaceAll('<', '\\u003c');
  return `<tool_data tool="${tool}">\n${json}\n</tool_data>`;
}
