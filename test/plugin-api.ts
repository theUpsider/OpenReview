import type { OpenClawPluginApi } from "openclaw/plugin-sdk/plugin-entry";

// The public SDK doesn't ship the host's internal test harness. Only provide the
// registration hooks exercised here; never start services or contact a gateway.
export function createTestPluginApi(overrides: Partial<OpenClawPluginApi>): OpenClawPluginApi {
  return {
    session: { controls: { registerControlUiDescriptor() {} } },
    registerService() {},
    registerGatewayMethod() {},
    registerTool() {},
    registerHttpRoute() {},
    ...overrides,
  } as OpenClawPluginApi;
}
