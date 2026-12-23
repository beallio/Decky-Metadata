import { afterEach, expect, it, vi } from "vitest";

const frontendLog = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => true));
vi.mock("../backend", () => ({ frontendLog }));
vi.mock("./core", () => ({ steamInternals: () => globalThis }));

import { logSteamClientVersion } from "./clientVersion";

afterEach(() => {
  vi.unstubAllGlobals();
  frontendLog.mockClear();
});

it("logs the client version without the hostname", async () => {
  vi.stubGlobal("SteamClient", {
    System: {
      GetSystemInfo: async () => ({
        nSteamVersion: 1797451042,
        sSteamBuildDate: "Dec 16 2026",
        sHostname: "my-deck",
      }),
    },
  });
  await logSteamClientVersion();
  expect(frontendLog).toHaveBeenCalledWith(
    "load", "steam client version", { steam: 1797451042, built: "Dec 16 2026" }, "info",
  );
});

it("logs Unknown when Steam does not offer the call", async () => {
  vi.stubGlobal("SteamClient", {});
  await logSteamClientVersion();
  expect(frontendLog).toHaveBeenCalledWith(
    "load", "steam client version", { steam: "Unknown", built: "Unknown" }, "info",
  );
});
