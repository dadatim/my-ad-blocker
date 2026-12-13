# My Ad Blocker

A Chrome ad blocker built from scratch on **Manifest V3**, as a learning project. It blocks ad and tracker requests with the `declarativeNetRequest` API, hides leftover ad elements, lets you pick elements to hide yourself, and includes a converter that turns EasyList filter lists into Chrome's rule format.

> This is a personal learning project, not a replacement for mature blockers like uBlock Origin.

## Features

- **Network blocking** with `declarativeNetRequest` rules (a small starter set is included; see [Using a bigger filter list](#using-a-bigger-filter-list)).
- **Cosmetic filtering** that hides ad containers left on the page.
- **Element picker**: click anything on a page to hide it. Selectors are saved per site, with an Undo toast.
- **Per-site disable** and a **whitelist manager** in the popup (list, add and remove sites).
- **Toolbar badge** showing how many requests were blocked on the current tab.
- **Filter list converter** (`convert.js`): turns EasyList-style filters into DNR rules and CSS selectors.
- **Best-effort YouTube handling**: hides ad slots, auto-skips video ads, and blocks YouTube's ad endpoints.

## Install (unpacked)

1. Clone or download this repository.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and select the project folder.
4. Pin the extension from the puzzle-piece menu, then open any ad-heavy site.

## How to use it

| Action                             | How                                                              |
| ---------------------------------- | ---------------------------------------------------------------- |
| Turn blocking on or off everywhere | Main switch in the popup                                         |
| Turn blocking off for one site     | **Disable on this site** (reloads the page)                      |
| Review or edit disabled sites      | **Disabled sites** section in the popup                          |
| Hide a specific element            | **Pick an element to hide**, click it on the page, Esc to cancel |
| Undo hidden elements               | **Restore hidden elements** in the popup                         |

If the picker says to reload the page, reload the tab. Pages that were open before the extension loaded don't have its scripts yet.

## Using a bigger filter list

The repo ships with a small starter `rules.json`. To block much more, convert a filter list with the included script (requires [Node.js](https://nodejs.org)):

```bash
# 1. Download the list into the project folder
#    https://easylist.to/easylist/easylist.txt  ->  easylist.txt

# 2. Convert it
node convert.js easylist.txt

# 3. Reload the extension on chrome://extensions
```

This overwrites `rules.json` (network rules) and `cosmetic-selectors.js` (generic hiding selectors). Options:

```
--out <file>            output rules file          (default: rules.json)
--max <n>               max network rules          (default: 30000)
--cosmetic-out <file>   output selectors file      (default: cosmetic-selectors.js)
--max-css <n>           max cosmetic selectors     (default: 5000)
--no-prioritize         keep rules in file order instead of ranking them
```

**What it converts:** `||domain^` style patterns, exception rules (`@@`), `$third-party`, resource types (`$script`, `$image`, ...), `$domain=`, `$match-case`, `$important`, and generic `##selector` hiding rules.

**What it skips** (and counts in its summary): regex filters, `$csp`, `$redirect`, `$removeparam`, procedural cosmetic rules such as `:has-text()`, and site-specific cosmetic rules.

Chrome guarantees only **30,000 static rules** per extension, and EasyList has more than that, so the converter caps its output and keeps room for exception rules. When rules have to be dropped, it ranks them first: whole-domain blocks (`||ads.example.com^`) are kept before domain-plus-path rules, which are kept before generic substring patterns, and rules limited to specific sites rank below global ones. Cosmetic selectors are ranked the same way, with simple selectors like `.adbox` ahead of long chained ones. The summary shows how many rules of each kind were kept.

Block rules get ids 1, 2, 3... and exception (allow) rules get ids above 100,000, so the extension can tell them apart without loading the rules file. Re-run the converter after updating the project.

Filter lists are not included in this repository. EasyList is maintained by [easylist.to](https://easylist.to) and is licensed under GPLv3 and CC BY-SA 3.0. Download it yourself and check its license before redistributing any converted output.

## Running the tests

The converter has a unit test suite (39 tests) that needs nothing installed beyond Node.js 18 or newer:

```bash
npm test
```

The tests cover option parsing (`$third-party`, `$domain=`, resource types, `$important`, `$document`), the filters that must be skipped (regex, `$csp`, non-ASCII, malformed patterns), duplicate removal, the rule cap and exception budget, the ranking order, Chrome's structural requirements for every generated rule, and the command line itself.

## How it works

```
manifest.json            Extension config: permissions, rulesets, content scripts
rules.json               Network block/allow rules (declarativeNetRequest)
youtube-rules.json       Small ruleset for YouTube's ad endpoints
background.js            Service worker: toolbar badge, batched running total, defaults
content.js               Cosmetic filtering (respects the main switch and whitelist)
cosmetic-selectors.js    Generated selector list used by content.js
picker.js                Element picker and per-site hidden elements
youtube.js               YouTube ad slot hiding and video ad skipping
popup.html / popup.js    Popup UI: switch, whitelist manager, element picker
convert.js               EasyList to declarativeNetRequest converter (also importable as a module)
convert.test.js          Unit tests for the converter (Node's built-in test runner)
package.json             npm scripts: npm test, npm run convert
```

- **Blocking** happens in the browser through static rulesets. The extension never reads request contents, so it needs no `webRequest` permission.
- **Whitelisting** adds dynamic `allowAllRequests` rules at priority 1000, which outrank every block rule.
- **Element picker** builds a CSS selector that matches exactly one element. It avoids ids and classes that contain long numbers, since those tend to change between visits, and falls back to `:nth-child()` when siblings look alike.
- **State** (switch, whitelist, hidden elements) lives in `chrome.storage.local`, and content scripts update live when it changes.

## Performance notes

- **The blocked total is written in batches.** Matches are counted in memory and saved to storage about once a second. Counting 500 blocked requests takes 2 storage operations instead of 1,000.
- **No rules file is loaded at runtime.** The service worker never parses the large `rules.json`.
- **The YouTube skipper is event driven.** A `MutationObserver` on the player wakes it only when an ad starts, and a short timer runs only while an ad is on screen. Normal viewing runs nothing except a 5-second check that the player element hasn't been replaced.
- **Cosmetic selectors are ranked and capped** so the stylesheet injected into every page stays small.

## Limitations

- **YouTube is best effort.** Its video ads are served from the same servers as the videos, so network rules alone can't stop them. The skipper depends on YouTube's current page structure and can break when it changes. Blocking ads on YouTube also goes against YouTube's terms of service, so use it at your own discretion.
- **Cosmetic hiding only hides.** Hidden elements are still loaded by the page.
- **The running total in the popup** relies on `onRuleMatchedDebug`, which only works for unpacked extensions. The per-tab toolbar badge works everywhere.
- The element picker works on the top page only, not inside iframes.
- Manifest V3 blocking is rule-based and limited by Chrome's rule caps, so it can't match everything a script-based blocker could.

## What I learned

- How Manifest V3 extensions are structured: service workers, content scripts, popups and message passing.
- The `declarativeNetRequest` API: rule priorities, `allow` vs `allowAllRequests`, static vs dynamic rules, and rule limits.
- Parsing the Adblock Plus filter syntax and mapping it to a different rule model.
- Refactoring a script into testable functions, and checking the refactor by comparing old and new output on a 4,000-line stress list.
- Generating stable CSS selectors, and why one invalid selector can break a whole stylesheet if rules aren't written separately.

## Roadmap

- Options page with toggles for cosmetic filtering and YouTube handling
- EasyPrivacy as a second ruleset
- Per-site list of hidden elements in the popup

## License

[MIT](LICENSE) © Timothy Dada
