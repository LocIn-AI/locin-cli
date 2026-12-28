# LocIn local checks

The German version cuts off **Retry**. The French version cuts off **Sign out**. [Try the two buttons](https://locin.dev/check-demo/?lng=de), then ask your agent to find both problems.

```text
/locin:locin-clipping Check https://locin.dev/check-demo/ at 390x440 in French and German. English is the source. Use ?lng=fr and ?lng=de. Show the two clipped labels, then repeat with ?width=auto. Leave my code alone.
```

At 120 px, look for `#retry` in German and `#sign-out` in French. With Auto, both labels should fit. The result can vary with the browser and font.

## What you can check

- **locin-clipping** opens the requested pages and measures text in a browser.
- **locin-i18n-testing** compares i18next JSON files for missing keys and changed placeholders.
- **locin-localization-audit** finds hardcoded text in JavaScript and TypeScript.
- **locin-pseudo-localization** makes longer and right-to-left test strings in a separate folder.
- **locin-translation-qa** compares wording, numbers, and meaning in context.
- **locin-playwright-i18n** helps turn a confirmed issue into a Playwright test.

## What runs and where data goes

These are instructions for your coding agent. They add no hooks or MCP servers. You can run the checks without a LocIn account. The command examples need a terminal and Node.js 20 or later. The browser checks also need Playwright and Chromium.

Review commands before you run them. If tools are missing, the examples use npm to download pinned versions of the LocIn CLI and Playwright. Playwright may also download Chromium. Browser checks load the URLs you choose and any resources those pages request.

The agent can read project files, text, and test output. Reports and screenshots are saved locally and can include private content. Use sample data, follow your agent’s data settings, and review any files before sharing them. The checks do not require uploading the project to LocIn.

[Installation and removal](https://github.com/LocIn-AI/locin-cli#install-all-six-as-an-editor-plugin) · [Report a reproducible issue](https://github.com/LocIn-AI/locin-cli/issues)
