// Tests the pages that are made out of the HTML blocks of a document, in a real browser.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test, { after, before } from "node:test";
import { bbfile, folder, startAll } from "./fake-toledo.mjs";
import { sleep } from "./tools.mjs";

const PICTURE = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
// Toledo puts this in front of every block.
const START = '<script class="bb-embedded-html bb-auto-resize" type="text/javascript">new URL(document.referrer);</script>';
const PAGE = "Library/5.1 How to refer_/5.1 How to refer_.html";

export function testPages(browserName) {
  let app;
  let body;
  let blocks;
  const addressOf = (item) => item.contentDetail["resource/x-bb-file"].file.permanentUrl;

  before(async () => {
    app = await startAll({
      browserName,
      courses(toledo) {
        const add = (name, content, type) => addressOf(toledo.file(name, content, { type, stored: true }));
        const picture = add("picture", PICTURE, "image/png");
        const style = add("style", ".tab { height: 1500px }", "text/css");
        // The block is only 1500 pixels high if its style sheet and its own script both work.
        blocks = [
          add("one", START + `<head><link href="${style}" rel="stylesheet"></head><img src="${picture}" alt="first">
            <div id="t">tab</div><script>document.getElementById("t").className = "tab";</script>
            <a href="/bbcswebdav/xid-9_9">more</a>`, "text/html"),
          // A typing mistake in the first address, and a picture that is gone.
          add("two", START + `<p>Second block</p><img src=" ${picture.replace("webdav/", "webdav/ ")}” alt="x">
            <img src="/bbcswebdav/pid-1/xid-404_1"><script src="https://pictures.invalid/include.js"></script>`, "text/html"),
        ];
        const pdf = add("guide.pdf", "guide", "application/pdf");
        body = {
          title: "ultraDocumentBody", contentHandler: "resource/x-bb-document",
          body: { rawText: "<p onclick='alert(1)'>Text of the teacher</p><script>alert(2)</script>" +
            bbfile({ linkName: "UNSAFE_HTML_20230314145554.html", mimeType: "text/html" }, blocks[0]) +
            "<p>Text in between</p>" +
            bbfile({ linkName: "UNSAFE_HTML_20230314153000.html", mimeType: "text/html" }, blocks[1]) +
            bbfile({ linkName: "guide.pdf", mimeType: "application/pdf" }, pdf) },
        };
        return { "_1_1": { name: "Library", items: { ROOT: [folder("5.1 How to refer?", "refer")], refer: [body] } } };
      },
      replace: [["scan.js", "[1000, 4000]", "[50, 100]"]],
    });
    await app.open("_1_1");
  });
  after(() => app?.close());

  test("the blocks of a document become one page, with the pictures inside", async () => {
    const { runs: [run] } = await app.sync();
    assert.deepEqual(run.failed, []);
    const disk = app.disk();
    assert.deepEqual(Object.keys(disk).sort(), [PAGE, "Library/5.1 How to refer_/guide.pdf"]);

    const page = disk[PAGE];
    assert.equal(page.split("data:image/png;base64,").length - 1, 2);
    const order = ["<h1>5.1 How to refer?</h1>", "Text of the teacher", "tab", "Text in between", "Second block", "guide.pdf"];
    assert.deepEqual(order.map((text) => page.indexOf(text)).sort((a, b) => a - b), order.map((text) => page.indexOf(text)));
    assert.ok(page.includes(" 1 picture could not be saved"));
    assert.ok(page.includes("Parts of this page come from pictures.invalid."));
    assert.ok(page.includes(app.toledo.host + "/bbcswebdav/xid-9_9"));
    assert.ok(!page.includes("alert(")); // the text around the blocks gets no scripts
    assert.ok(!page.includes("document.referrer"));
  });

  test("the saved page works, also without Toledo", async () => {
    app.toledo.requests.length = 0;
    const tab = await app.browser.openTab("file:///" + path.join(app.browser.downloads, "ToledoLocalSync", PAGE).replaceAll("\\", "/"));
    const heights = await app.waitFor(async () => {
      const list = await app.browser.evaluate(tab, `[...document.querySelectorAll("iframe.piece")].map((f) => f.offsetHeight)`);
      return list[0] > 1500 && list[1] !== 160 && list; // 160 is the height before a block tells its own
    });
    assert.equal(heights.length, 2);
    assert.ok(heights[0] < 1700 && heights[1] < 160, "heights: " + heights);
    // Only the picture that was missing already. Without a login, that leads to the login page.
    assert.deepEqual(app.toledo.requests.filter((address) => !address.includes("404") && address !== "/login"), []);
  });

  test("a second sync does not get the blocks again", async () => {
    app.toledo.requests.length = 0;
    const { runs: [run] } = await app.sync();
    assert.equal(run.alreadyCount, 2);
    assert.equal(Object.keys(app.disk()).length, 2);
    const asked = blocks.filter((address) => app.toledo.requests.includes(address));
    assert.deepEqual(asked, []);
  });

  test("a changed document is saved next to your own page", async () => {
    body.body.rawText = body.body.rawText.replace("in between", "that is new");
    const { runs: [run] } = await app.sync();
    assert.equal(run.updatedFiles.length, 1);
    assert.match(run.updatedFiles[0], /How to refer_ \(updated [\d-]+\)\.html$/);
    const disk = app.disk();
    assert.ok(disk[run.updatedFiles[0].replace("ToledoLocalSync/", "")].includes("that is new"));
    assert.ok(disk[PAGE].includes("in between"));
  });

  test("if a block looks different than expected, you still get the blocks", async () => {
    fs.rmSync(path.join(app.browser.downloads, "ToledoLocalSync", PAGE));
    app.toledo.files[blocks[1]].body = "<p>something else</p>";
    const { runs: [run] } = await app.sync();
    assert.deepEqual(run.failed, []);
    const disk = app.disk();
    assert.equal(disk[PAGE], undefined);
    assert.equal(disk["Library/5.1 How to refer_/UNSAFE_HTML_20230314153000.html"], "<p>something else</p>");
    assert.ok(disk["Library/5.1 How to refer_/UNSAFE_HTML_20230314145554.html"].includes("tab"));
  });

  test("after an update the popup asks you to reload the extension", async () => {
    const isAsked = () => app.run(`!document.getElementById("outdated").hidden && document.getElementById("startAll").disabled`);
    assert.equal(await isAsked(), false);
    const file = path.join(path.dirname(app.browser.downloads), "extension", "browser.js");
    fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(/CODE_VERSION = ".*"/, 'CODE_VERSION = "99"'));
    await app.run(`(setTimeout(() => location.reload(), 0), true)`);
    await app.waitFor(isAsked);
    await app.run(`(setTimeout(() => document.getElementById("reload").click(), 0), true)`);
    await sleep(2000); // a page of the extension that opens during the reload can hang
    await app.waitFor(async () => {
      app.popup = await app.browser.findPopup();
      return app.browser.evaluate(app.popup, `shown !== "" && document.getElementById("outdated").hidden`);
    });
  });
}
