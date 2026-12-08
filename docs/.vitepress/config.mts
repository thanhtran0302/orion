// The open-source documentation site, served at https://dev.orionspace.app.
import { defineConfig } from "vitepress";
import { withMermaid } from "vitepress-plugin-mermaid";

const REPO = "https://github.com/thanhtran0302/orion";

export default withMermaid(
  defineConfig({
    lang: "en-US",
    title: "Orion",
    description: "Run your own AI agents on your own server: Orion apps for Mac, iPhone, iPad and the web, on top of Hermes Agent.",
    cleanUrls: true,
    lastUpdated: true,
    sitemap: { hostname: "https://dev.orionspace.app" },
    themeConfig: {
      nav: [
        { text: "Self-hosting", link: "/self-hosting" },
        { text: "Features", link: "/features" },
        { text: "OrionSpace", link: "https://orionspace.app" },
      ],
      sidebar: [
        {
          text: "Documentation",
          items: [
            { text: "Introduction", link: "/" },
            { text: "Self-hosting", link: "/self-hosting" },
            { text: "Architecture", link: "/architecture" },
            { text: "Features", link: "/features" },
            { text: "Security", link: "/security" },
          ],
        },
      ],
      socialLinks: [{ icon: "github", link: REPO }],
      outline: { level: [2, 3] },
      editLink: { pattern: `${REPO}/edit/main/docs/:path`, text: "Edit this page on GitHub" },
      search: { provider: "local" },
      footer: { message: "Released under the MIT License.", copyright: "Orion, by OrionSpace" },
    },
  }),
);
