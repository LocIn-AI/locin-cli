# Keep a button stress test after moving from Lingo.dev CLI v0

I tried **Pay $49 now** on a 120 px button. It fit. The closing bracket went missing as soon as I tried a longer label.

![The 120 px checkout button cuts off the end of the test label. The demo measures 28 px of clipped text.](checkout.png)

## Which part of the old command did you use?

- **To check that translation files exist**, use [Lingo.dev’s offline `lingo check`](https://lingo.dev/en/docs/cli/reference/commands). It needs no API key.
- **To put longer text on a screen**, use a separate test locale. The [v0 flag map](https://lingo.dev/en/docs/cli/migrate-from-v0/reference) shows that the current CLI has no equivalent for generating text with `--pseudo`.

Lingo.dev says its [V1 API stops on 29 January 2027](https://lingo.dev/en/docs/legacy/migrate-from-v1). Existing translations stay intact. Follow [its migration guide](https://lingo.dev/en/docs/cli/migrate-from-v0) for your real translations, credentials and CI. The steps below only generate test labels.

## Try one JSON file

From a project root containing `package.json` and `locales/en.json`, run this in a macOS or Linux shell with Node 20 or later. npm may download the CLI. The command reads your English file locally and writes two files to a new temporary directory. It needs no LocIn account.

```sh
out=$(mktemp -d) &&
npx --ignore-scripts locinai@1.6.2 pseudo --source en --file locales/en.json --expand 0.4 --rtl --out "$out" &&
printf 'Preview files in %s\n' "$out"
```

For a source value of `Pay {{amount}} now` I got `[Þåý {{amount}} ñöŵ ~~~]` in `en-XA.json`. The app still fills in the amount. The setting 0.4 asks for about 40% more text. Font width and placeholders affect how much room it actually takes.

For `locales/en/translation.json`, change the path after `--file`. This layout reads **every JSON file** next to it. Look under `$out/en-XA/` and `$out/ar-XB/`. Keep these files out of your production translation pipeline.

## See the missing bracket

1. Open [the button test](https://locin.dev/button-test). Leave **Fixed** on and set the width to 120 px.
2. In **Button label**, try `Pay $49 now`, then paste `[Þåý $49 ñöŵ ~~~]`. Use the sample text here, never customer data.
3. Switch to **Flexible**. The closing bracket should come back.

At 16 px Arial on macOS, Chromium and WebKit both showed 28 px of hidden text. The 40 px scroll difference also includes the 12 px of trailing padding. Other fonts may give different results.

For an app preview, load the generated locale in your development build. Test `ar-XB` with `dir="rtl"` and check navigation and number placement. This simulates text direction. You still need a real Arabic translation to judge the words and font.

Tested with @lingo.dev/cli 1.29.3 and locinai 1.6.2 on 29 December 2026. Our JSON files, `i18n.json` and the migrated `.lingo/config.json` were unchanged after generating the samples.
