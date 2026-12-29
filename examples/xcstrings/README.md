# The French file compiled. Why does it say `sign_out`?

I put two labels in an [Xcode string catalog](https://developer.apple.com/documentation/xcode/localizing-and-varying-text-with-a-string-catalog). I translated “Retry” into French and left “Sign out” in English only. Xcode built the catalog. The French table had one entry.

I loaded that French table directly on a Mac. The same missing key produced two different results.

```swift
let fr = Bundle(path: "fr.lproj")!
fr.localizedString(forKey: "sign_out", value: nil, table: nil)        // sign_out
fr.localizedString(forKey: "sign_out", value: "Sign out", table: nil) // Sign out
```

[Foundation uses the fallback you pass in](https://developer.apple.com/documentation/foundation/bundle/localizedstring%28forkey:value:table:%29). An app loading its main bundle may also pick another language. This test selects `fr.lproj` directly.

## Run the four cases

On macOS with Xcode selected, Node.js 20+ and npm, save [reproduce.mjs](reproduce.mjs) and run it in Terminal.

```sh
node reproduce.mjs
```

The script uses `npx` to download `locinai@1.6.2` if needed. It creates its own sample in a temporary folder each time, checks the results and removes the folder. You can run it outside your project. No LocIn account is needed.

| French entry | Swift lookup without a fallback | Key coverage | Exit code |
| --- | --- | ---: | ---: |
| Missing | `sign_out` | 50% | 3 |
| Added | Se déconnecter | 100% | 0 |
| Marked `needs_review` | Quitter | 100% | 0 |
| Lost the `%@` in “Sign out, %@” | Se déconnecter | 100% | 0 |

In the last row, the key exists but the name is gone. **Version 1.6.2 misses that error.** I also tried those two JSON files with [the change in #27](https://github.com/LocIn-AI/locin-cli/pull/27/commits/796cd6ead6f9d7ebe404d356c28c94ba78f5dcb1). It reported `placeholder_mismatch` and exited 3 at 100% coverage. The script above runs the published 1.6.2 release.

## What the test covers

Apple’s `xcstringstool` compiles the catalog. `plutil` turns the two plain `.strings` files into JSON. `locinai validate` compares those JSON files. Swift reads the French table directly. I ran this on macOS with Xcode 26.4, Swift 6.3 and Node.js 24.11.1.

Use this example for simple entries with explicit English values. An English key can supply its own text without appearing in the compiled English table. Plurals can go into a separate `.stringsdict`. Check those, device variants and review state in Xcode. LocIn has no native `.xcstrings` import here.
