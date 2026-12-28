// Tests files that are deep inside folders with long names, in a real browser.

import assert from "node:assert/strict";
import path from "node:path";
import test, { after, before } from "node:test";
import { folder, startAll } from "./fake-toledo.mjs";

export function testPaths(browserName) {
  let app;
  let count = 0;

  before(async () => {
    app = await startAll({
      browserName,
      courses(toledo) {
        // Folders with a longer and longer name, so one of them is exactly on the limit.
        const items = { ROOT: [], all: [] };
        for (let length = 60; length <= 140; length += 4) {
          const id = "f" + length;
          items.ROOT.push(folder(length + " " + "d".repeat(length - 4), id));
          items[id] = [folder("ERIC - for educational purposes", id + "x")];
          items[id + "x"] = [
            toledo.file("ERIC_database.pdf", "short " + length),
            toledo.file("A much longer name for a file, as teachers like to give them.pdf", "long " + length),
          ];
          count += 2;
        }
        return { "_1_1": { name: "Course", items } };
      },
      replace: [["scan.js", "[1000, 4000]", "[50, 100]"]],
    });
    await app.open("_1_1");
  });
  after(() => app?.close());

  test("every file is saved once, and the next sync recognizes all of them", async () => {
    const { runs: [first] } = await app.sync();
    assert.deepEqual(first.failed, []);
    const disk = app.disk();
    assert.equal(Object.keys(disk).length, count);
    assert.equal(new Set(Object.values(disk)).size, count);
    const longest = Math.max(...Object.keys(disk).map((name) => path.join(app.browser.downloads, "ToledoLocalSync", name).length));
    const limit = browserName === "edge" ? 238 : 250;
    assert.ok(longest <= limit && longest > limit - 8, "longest path: " + longest);

    const { runs: [second] } = await app.sync();
    assert.equal(second.alreadyCount, count);
    assert.deepEqual(app.disk(), disk);
  });
}
