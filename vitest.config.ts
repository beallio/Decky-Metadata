import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    server: {
      deps: {
        inline: ["@beallio/decky-extras", "@decky/ui"],
      },
    },
  },
});
