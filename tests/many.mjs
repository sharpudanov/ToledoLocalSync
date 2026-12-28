// A course with many files: most are already there, and some are new and large.
// This is the normal situation later in the year.

import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { startAll } from "./fake-toledo.mjs";

export function testMany(browserName) {
  let app;
  let items;

  before(async () => {
    app = await startAll({
      browserName,
      courses(toledo) {
        items = Array.from({ length: 40 }, (_, i) => toledo.file("old " + i + ".pdf", "old " + i));
        return { "_1_1": { name: "Course", items: { ROOT: items } } };
      },
    });
    await app.open("_1_1");
  });
  after(() => app?.close());

  test("large new files between many old ones all arrive complete", async () => {
    const { runs: [first] } = await app.sync("start", 40);
    assert.equal(first.newFiles.length, 40);

    const body = "x".repeat(2000000);
    for (let i = 0; i < 12; i++) {
      items.splice(i * 4, 0, app.toledo.file("large " + i + ".pdf", body));
    }
    const { runs: [second] } = await app.sync("start", 40);
    assert.deepEqual(second.failed, []);
    assert.equal(second.alreadyCount, 40);
    assert.equal(second.newFiles.length, 12);
    const disk = app.disk();
    assert.equal(Object.keys(disk).length, 52);
    assert.equal(Object.values(disk).filter((content) => content === body).length, 12);
  });
}
