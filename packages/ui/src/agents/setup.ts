/** The text that connects an assistant, built from the installed app's path and a new token. */

export const TOKEN_VAR = 'QUESTLINE_TOKEN';

/** For a terminal. `--transport` keeps the name from being read as another `--env` value. */
export function claudeCodeCommand(exePath: string, token: string): string {
  return `claude mcp add --env ${TOKEN_VAR}=${token} --transport stdio --scope user questline -- "${exePath}" mcp`;
}

/** For Claude Desktop's configuration file; other MCP clients take the same shape. */
export function claudeDesktopConfig(exePath: string, token: string): string {
  return JSON.stringify(
    {
      mcpServers: {
        questline: { command: exePath, args: ['mcp'], env: { [TOKEN_VAR]: token } },
      },
    },
    null,
    2,
  );
}
