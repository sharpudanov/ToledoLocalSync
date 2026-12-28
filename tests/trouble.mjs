// Tests what happens when things go wrong, in a real browser.

import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { startAll } from "./fake-toledo.mjs";

export function testTrouble(browserName) {
  let app;
  let items;

  before(async () => {
    app = await startAll({
      browserName,
      courses(toledo) {
        items = Array.from({ length: 8 }, (_, i) => toledo.file(`file ${i}.pdf`, `content ${i}`));
        return { "_1_1": { name: "Course", items: { ROOT: items } } };
      },
      replace: [
        ["scan.js", "[1000, 4000]", "[50, 100]"],
        ["background.js", "STALL_SECONDS = 120", "STALL_SECONDS = 1"],
      ],
    });
    await app.open("_1_1");
  });
  after(() => app?.close());

  const addressOf = (item) => item.contentDetail["resource/x-bb-file"].file.permanentUrl;

  for (const mode of ["401", "redirect"]) {
    test(`not logged in (${mode}) gives a clear message`, async () => {
      app.toledo.mode = mode;
      const { runs: [run] } = await app.sync();
      assert.equal(run.status, "error");
      assert.match(await app.text(), /You are not logged in to Toledo/);
      assert.deepEqual(app.disk(), {});
      app.toledo.mode = "logged in";
    });
  }

  test("a login that expires halfway never saves the login page as a file", async () => {
    // The files send us to the login page, and the lists of Toledo do the same after that.
    const original = { ...app.toledo.files };
    for (const item of items.slice(3)) {
      delete app.toledo.files[addressOf(item)];
      Object.defineProperty(app.toledo.files, addressOf(item), {
        configurable: true, enumerable: true,
        get() {
          app.toledo.mode = "redirect";
          return { body: "<title>Log in</title>", type: "text/html" };
        },
      });
    }
    const { runs: [run] } = await app.sync();
    assert.equal(run.status, "error");
    assert.match(run.error, /not logged in/);
    for (const [name, content] of Object.entries(app.disk())) {
      assert.match(content, /^content \d$/, name + " has the wrong content");
    }
    for (const item of items.slice(3)) {
      delete app.toledo.files[addressOf(item)];
    }
    Object.assign(app.toledo.files, original);
    app.toledo.mode = "logged in";

    // After logging in again, the rest arrives.
    const { runs: [second] } = await app.sync();
    assert.equal(second.status, "done");
    assert.equal(Object.keys(app.disk()).length, 8);
  });

  test("one bad file does not stop the others", async () => {
    const page = app.toledo.file("page.pdf", "<p>oops</p>", { type: "text/html" });
    const gone = app.toledo.file("gone.pdf", "gone");
    delete app.toledo.files[addressOf(gone)];
    items.push(page, gone, app.toledo.file("fine.pdf", "fine"));
    const { runs: [run] } = await app.sync();
    assert.equal(run.status, "done");
    assert.deepEqual(run.failed.map((f) => f.path.split("/").pop()).sort(), ["gone.pdf", "page.pdf"]);
    assert.equal(app.disk()["Course/fine.pdf"], "fine");
    assert.equal(Object.keys(app.disk()).length, 9);
    items.splice(8, 2);
  });

  test("a download that hangs is started again", async () => {
    items.push(app.toledo.file("hangs.pdf", "finally", { hang: 1 }));
    const { runs: [run] } = await app.sync();
    assert.deepEqual(run.failed, []);
    assert.equal(app.disk()["Course/hangs.pdf"], "finally");
  });

  test("Cancel stops quickly and leaves no half files", async () => {
    const before = app.disk();
    items.push(app.toledo.file("slow 1.pdf", "", { slow: 10, size: 1000000 }),
               app.toledo.file("slow 2.pdf", "", { slow: 10, size: 1000000 }));
    await app.run(`(document.getElementById("start").click(), true)`);
    await app.waitFor(async () => (await app.state()).runs[0]?.done === 10);
    assert.equal(await app.run(`document.getElementById("busy").hidden`), false);
    const start = Date.now();
    await app.run(`(document.getElementById("cancel").click(), true)`);
    const { runs: [run] } = await app.finish();
    assert.ok(Date.now() - start < 5000);
    assert.equal(run.status, "cancelled");
    assert.deepEqual(app.disk(), before);
    assert.match(await app.text(), /Cancelled/);
  });
}
