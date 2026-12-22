import { afterEach, describe, expect, it, vi } from "vitest";

const load = () => import("../src/config.js");

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("paper-only guard", () => {
  it("refuses to load with the live trading URL", async () => {
    vi.stubEnv("ALPACA_BASE_URL", "https://api.alpaca.markets");
    await expect(load()).rejects.toThrow(/never trades a live account/);
  });

  it("refuses any other host", async () => {
    vi.stubEnv("ALPACA_BASE_URL", "https://paper-api.alpaca.markets.example.com");
    await expect(load()).rejects.toThrow(/never trades a live account/);
  });

  it("accepts the paper URL, with or without a trailing slash", async () => {
    vi.stubEnv("ALPACA_BASE_URL", "https://paper-api.alpaca.markets/");
    const { config } = await load();
    expect(config.alpaca.tradingUrl).toBe("https://paper-api.alpaca.markets");
  });

  it("defaults to the paper URL when none is set", async () => {
    vi.stubEnv("ALPACA_BASE_URL", "");
    const { config } = await load();
    expect(config.alpaca.tradingUrl).toBe("https://paper-api.alpaca.markets");
  });
});

describe("missing broker keys", () => {
  it("fails a market tool with words the model can pass on, not a crash", async () => {
    vi.stubEnv("ALPACA_KEY_ID", "");
    vi.stubEnv("ALPACA_SECRET_KEY", "");
    const { portfolio } = await import("../src/tools/index.js");
    const { ToolError } = await import("../src/errors.js");
    await expect(portfolio()).rejects.toBeInstanceOf(ToolError);
    await expect(portfolio()).rejects.toThrow(/Alpaca paper keys are not set/);
  });
});
