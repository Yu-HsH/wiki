import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const fixture = name => fileURLToPath(new URL(name, import.meta.url));
const mockedNames = ["authContext", "supabaseClient", "profileRewardService", "achievementService", "profileStatsService", "xpService", "rankingService", "dailyChallengeService", "siteNewsService", "wikiService", "audioManager", "analyticsService"];

export default defineConfig(({ command }) => {
  if (command !== "serve") throw new Error("Reward discovery review config is development-only. Restore the production config before building.");
  return {
    root: fixture("../../../"),
    envDir: fixture("./"),
    resolve: { alias: [
      ...mockedNames.map(name => ({ find: new RegExp(`^(?:.*\\/)?${name}(?:\\.jsx?)?$`), replacement: fixture("./mocks.jsx") })),
      { find: /^(?:.*\/)?(?:WikiHighlights|AdBanner)(?:\.jsx?)?$/, replacement: fixture("./EmptyPanel.jsx") },
    ] },
    plugins: [
      { name: "reward-review-index", transformIndexHtml: { order: "pre", handler: () => readFileSync(fixture("./index.html"), "utf8") } },
      { name: "reward-review-local-fonts", enforce: "pre", transform(code, id) {
        if (!id.endsWith(".css")) return null;
        return code.replace(/@import\s+url\(["']?https?:[^;]+;/g, "")
          .replace(/url\(["']https?:[^)]+\)/g, 'local("Arial")');
      } },
    ],
  };
});
