/**
 * Cross-provider smoke test. Proves one consumer code path drives all three SDKs.
 *
 *   bun run examples/smoke.ts codex
 *   bun run examples/smoke.ts claude
 *   bun run examples/smoke.ts copilot
 *
 * Requires the relevant credentials in the environment:
 *   - claude:  ANTHROPIC_API_KEY
 *   - codex:   `codex login` (or CODEX_API_KEY) + a git repo cwd
 *   - copilot: COPILOT_GITHUB_TOKEN (or `copilot` logged in)
 */
import { AbstractAgent, type ProviderName } from "../src/index.ts";

const provider = (process.argv[2] ?? "codex") as ProviderName;
const prompt =
  process.argv[3] ??
  "Make a plan to write a complete Sequential Diagram how about this projects works";

const agent = new AbstractAgent({
  provider,
  defaults: {
    cwd: process.cwd(),
    sandbox: "read-only",
    permissionMode: "plan",
    providerOptions: {
      skipGitRepoCheck: true,
    },
  },
});

const session = await agent.createSession();
console.log(
  `\n--- provider=${provider} caps=${JSON.stringify(session.capabilities)} ---\n`,
);

try {
  for await (const event of session.runStreamed(prompt)) {
    switch (event.type) {
      case "session.start":
        console.log(`[start] ${event.sessionId}`);
        break;
      case "message.delta":
        // Providers that stream token-by-token (Claude, Copilot) arrive here.
        process.stdout.write(event.text);
        break;
      case "message":
        // Providers that deliver the reply in one chunk (often Codex) arrive here.
        console.log(`\n[message] ${event.text}`);
        break;
      case "tool.start":
        console.log(`\n[tool] ${event.tool.name}`, event.tool.input ?? "");
        break;
      case "turn.complete":
        console.log(`\n[usage] ${JSON.stringify(event.usage)}`);
        break;
      case "session.error":
        console.error(`\n[error] ${event.message}`);
        break;
    }
  }
} finally {
  await session.dispose();
}
