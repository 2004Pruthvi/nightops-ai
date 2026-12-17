import { OmegaRuntime, ProviderRegistry, ToolRegistry, type ModelProvider, type OmegaAgent } from '@future-agi/omega-core';

export async function runBoundAgent(entry: OmegaAgent, model: ModelProvider, sessionId: string, input: string) {
  const tools = new ToolRegistry({ validateInput: true });
  for (const definition of entry.tools) tools.register(definition);
  const runtime = new OmegaRuntime({ tools, autoTracing: false, maxTurns: 8, providers: new ProviderRegistry().register(model) });
  runtime.guardrailChecks.setAgentChecks(entry.spec.id, entry.guardrailChecks ?? []);
  const startedAtUtc = new Date().toISOString();
  const output = await runtime.run(entry.spec, { sessionId, input }, { strictToolAllowlist: true });
  return { output, runtimeRunId: output.id, startedAtUtc, endedAtUtc: new Date().toISOString() };
}
