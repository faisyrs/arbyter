@AGENTS.md

## Claude Code notes

- The Battlefield MCP connector (`mcp__claude_ai_Battlefield__*`) is the deployed
  server, which may be several commits behind `main`. Use it to check live behaviour, not
  to test local changes; use the MCP harness test for those. Never `commit_move` in
  someone's game unless they approve it in chat.
- The Supabase connector can deploy the edge function and apply migrations against the
  project above. Both change production, so confirm with the user first.
