# Test suite

Runs the built app in a test terminal and compares it with saved results of the TypeScript pi. `pi-version.json` names its version. Every test gets its own temporary home folder and mock model. On macOS the programs can reach neither the internet nor the clipboard of the user. The clipboard tools in their `PATH` are fakes that use a file in the test home.

It needs Node.js, Python 3, `npm install --ignore-scripts` at the repository root, a built app, and an installed pi of the saved version, which runs the extensions.

The results in `saved/` are in git, so nothing has to be recorded first. They were recorded on macOS; the suite has not been run on Linux yet.

## Run

```sh
node suite/run.mjs                 # all tests, two more at a time than there are cores
node suite/run.mjs model "/tree"   # tests whose file or name holds one of the words
node suite/run.mjs --list          # the names
node suite/run.mjs model --show    # print the screens
node suite/run.mjs --max-fails 1   # stop at the first failed test, otherwise after 10
node suite/run.mjs --speed         # the timing tests, one after the other
node suite/run.mjs --speed --on-pi # the same tests on pi
```

## When something fails

- A test ends at its first failed check. Compared screens are all listed.
- Every wait ends as soon as its result is there. It also ends when the app has ended or the mock model broke. A limit is only the longest time it may take.
- A test that hangs is ended after 30 seconds (`limit` changes that) and shows the last screen. Its processes are ended too.
- A build that does not start, hangs or gives no answer is reported before the first test.

`node --test suite/self-test.mjs` breaks apps and tests on purpose and checks all of this.

## Write a test

A file in `tests/` exports `tests`. A new file or entry is found by itself.

```js
import { keys } from "../lab.mjs";

export const tests = {
	"model picker filters": async (t) => {
		await t.say("/model");
		await t.press("mock-b");
		t.matchesPi("filtered");
		await t.press(keys.enter);
		await t.sees("mock-b");
	},
};
```

- `t.say(text)` types a line and presses Enter, `t.press(...keys)` sends keys, `t.session.screen.resize(columns, rows)` changes the window.
- `t.matchesPi(name)` compares the whole screen, `t.same(name, value)` any other value.
- `t.check(name, problem)` fails when `problem` is not empty. It needs no result of pi.
- `t.run(args)` runs the app without a screen and gives its output and exit code.
- `t.mock.requests` holds what the model was asked. A prompt such as `use bash {"command":"ls"}` makes the mock call a tool; `answer` replaces the mock.
- `options` set the window size, theme, settings, files and extensions. `pi: false` marks a test that pi has no part in.

Record pi's results for new tests with `--record` and their name.

## Differences from pi

`accepted/` holds the app's own result where it differs, with a reason. Such a result still fails when it changes, or when it equals pi again. `--accept <reason>` writes it for the chosen tests. Reasons that start with `to port` or `to fix` are open work.

## Move to a newer pi

1. `node suite/run.mjs --record --dry --pi <new cli.js> --search-tools <folder>` lists what pi changed.
2. The same without `--dry` saves the new results and the version in `pi-version.json`. Every test runs twice; a result that is not the same twice is reported and not saved.
3. `node suite/run.mjs --pi <new cli.js>` then fails where the app does not follow yet.
4. Port each change, or accept it with a reason. Add tests for new features: no recording finds those.

`--search-tools` is a folder with the original `rg` (16.0.0) and `fd` (10.5.2), which pi's `grep` and `find` need. Only recording uses it.
