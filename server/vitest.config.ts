import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Tests never touch the desk's real database file.
    env: { DESK_DB: ":memory:" },
  },
});
