import type { OpenClawPluginApi } from "openclaw/plugin-sdk/plugin-entry";

type TestPluginApiOverrides = Partial<
  Omit<OpenClawPluginApi, "runtime" | "lifecycle" | "logger">
> & {
  runtime?: unknown;
  lifecycle?: unknown;
  logger?: unknown;
};

// The public SDK doesn't ship the host's internal test harness. Only provide the
// registration hooks exercised here; never contact a real gateway.
export function createTestPluginApi(overrides: TestPluginApiOverrides = {}): OpenClawPluginApi {
  return {
    logger: { debug() {}, info() {}, warn() {}, error() {} },
    lifecycle: {},
    runtime: {},
    session: { controls: { registerControlUiDescriptor() {} } },
    registerService() {},
    registerGatewayMethod() {},
    registerTool() {},
    registerHttpRoute() {},
    ...overrides,
  } as OpenClawPluginApi;
}
