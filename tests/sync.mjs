// Tests a normal sync from start to finish, in a real browser.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test, { after, before } from "node:test";
import { bbfile, documentItem, folder, startAll } from "./fake-toledo.mjs";

export function testSync(browserName) {
  const LIST = "Maths - Part 1/Links and skipped items.html";
  let app;
  let lectures;
  let notes;
  let report;

  before(async () => {
    app = await startAll({
      browserName,
      courses(toledo) {
        notes = toledo.file("notes.pdf", "version one");
        report = toledo.file("report.docx", "word one", { stored: true, type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" });
        toledo.files["/bbcswebdav/xid-1_1"] = { body: "embedded" };
        const embedded = bbfile({ linkName: "Exercises Module 1", mimeType: "application/pdf" }, "/bbcswebdav/xid-1_1");
        lectures = [
          notes,
          toledo.file("notes.pdf", "other file, same name"),
          toledo.file("100% sure.pdf", "percent"),
          toledo.file(".hidden\u200b.pdf", "strange name"),
          toledo.file("L".repeat(150) + ".pdf", "long name"),
          report,
          // Edge calls the first one "script.txt" too. It must still save both.
          toledo.file("script.m", "matlab", { type: "text/plain" }),
          toledo.file("script.txt", "text", { type: "text/plain" }),
          toledo.file("Chapter 1.2 test", "no ending"),
          toledo.file("notes~1.pdf", "strange for Edge"),
          toledo.file("program.py", "python", { type: "text/x-python" }), // Edge asks you first
          toledo.file("lesson.mp4", "video", { type: "video/mp4" }),
          toledo.file("huge.zip", "huge", { size: 60000000 }),
          { title: "locked.pdf", contentHandler: "resource/x-bb-file",
            contentDetail: { "resource/x-bb-file": { file: { fileName: "locked.pdf" } } } },
          documentItem(
            embedded + embedded + // twice the same
            bbfile({ bbtype: "embedded-app", title: "Lecture 1", url: "/kaltura/1" }, "undefined") +
            bbfile({}, "https://www.youtube.com/watch?v=abc", "Clip one") +
            bbfile({ linkName: "broken" }, "http://[oops") +
            '<a href="https://example.com/page">A normal link</a><a href="mailto:a@b.c">Mail</a>'),
        ];
        return {
          "_1_1": { name: "Maths: Part 1", items: {
            ROOT: [folder("Lectures", "lectures"), folder("Aux", "aux"), folder("Closed", "closed"), folder("Busy", "busy")],
            lectures,
            aux: [
              toledo.file("page.html", "<p>a real web page</p>", { type: "text/html" }),
              { title: "ECTS", contentHandler: "resource/x-bb-externallink",
                contentDetail: { "resource/x-bb-externallink": { url: "https://example.com/ects" } } },
              { title: "Lab 1", contentHandler: "resource/x-bb-blti-link" },
            ],
            closed: [toledo.file("never.pdf", "never")],
            busy: [toledo.file("later.pdf", "later")],
          } },
          "_2_1": { name: "Maths: Part 1", items: { ROOT: [toledo.file("second.pdf", "second course")] } },
        };
      },
      replace: [["scan.js", "[1000, 4000]", "[50, 100]"]],
    });
    app.toledo.brokenFolders = { closed: Array(100).fill(403), busy: [503] };
  });
  after(() => app?.close());

  test("the first sync saves every file in the right place", async () => {
    await app.open("_1_1");
    const { runs: [run] } = await app.sync();
    const disk = app.disk();
    delete disk[LIST];

    const scripts = Object.keys(disk).filter((name) => name.includes("/script"));
    assert.deepEqual(scripts.map((name) => path.basename(name)).sort(),
      browserName === "firefox" ? ["script.m", "script.txt"] : ["script (1).txt", "script.txt"]);
    assert.deepEqual(scripts.map((name) => disk[name]).sort(), ["matlab", "text"]);
    scripts.forEach((name) => delete disk[name]);

    assert.deepEqual(disk, {
      "Maths - Part 1/Lectures/notes.pdf": "version one",
      "Maths - Part 1/Lectures/notes (2).pdf": "other file, same name",
      "Maths - Part 1/Lectures/100_ sure.pdf": "percent",
      "Maths - Part 1/Lectures/hidden.pdf": "strange name",
      ["Maths - Part 1/Lectures/" + "L".repeat(116) + ".pdf"]: "long name",
      "Maths - Part 1/Lectures/Exercises Module 1.pdf": "embedded",
      "Maths - Part 1/Lectures/Chapter 1_2 test": "no ending",
      "Maths - Part 1/Lectures/notes_1.pdf": "strange for Edge",
      "Maths - Part 1/Lectures/report.docx": "word one",
      ...(browserName === "firefox" ? { "Maths - Part 1/Lectures/program.py": "python" } : {}),
      "Maths - Part 1/_Aux/page.html": "<p>a real web page</p>",
      "Maths - Part 1/Busy/later.pdf": "later",
    });
    assert.equal(run.status, "done");
    assert.equal(run.newFiles.length, browserName === "firefox" ? 14 : 13);
    assert.deepEqual(run.failed, []);
    assert.equal(run.problemCount, 1);
  });

  test("the links page has everything that is not on disk", async () => {
    const page = app.disk()[LIST];
    for (const expected of [
      '<a href="https://www.youtube.com/watch?v=abc">Clip one</a>',
      '<a href="https://example.com/page">A normal link</a>',
      '<a href="https://example.com/ects">ECTS</a>',
      `<a href="${app.toledo.host}/kaltura/1">Lecture 1</a>`,
      "<h3>Closed</h3>", "Toledo answered with error 403",
      "Lab 1</a>", "tool inside Toledo", "locked.pdf</a>", "broken</a>",
      "lesson.mp4</a>", "video file", "huge.zip</a>", "larger than 50 MB, 60 MB",
      `${app.toledo.host}/ultra/courses/_1_1/outline`,
    ]) {
      assert.ok(page.includes(expected), "missing in the links page: " + expected);
    }
    assert.ok(!page.includes("mailto:"));
  });

  test("a file that the browser wants you to confirm is in the links page", async () => {
    const isListed = app.disk()[LIST].includes('program.py</a> <span class="note">your browser wants you to confirm');
    assert.equal(isListed, browserName === "edge");
    assert.equal((await app.text()).includes("1 file not saved: your browser wants you to confirm"), browserName === "edge");
    // Now you save it yourself. The next test checks that the extension recognizes it.
    fs.writeFileSync(path.join(app.browser.downloads, "ToledoLocalSync/Maths - Part 1/Lectures/program.py"), "python");
  });

  test("a second sync downloads nothing and makes no copies", async () => {
    const before = Object.keys(app.disk());
    app.toledo.requests.length = 0;
    const { runs: [run] } = await app.sync();
    if (browserName === "edge") {
      // Edge must see that the Word file is there without getting it again.
      assert.deepEqual(app.toledo.requests.filter((address) => address.startsWith("/storage/")), []);
    }
    assert.deepEqual(Object.keys(app.disk()), before);
    assert.equal(run.alreadyCount, 14);
    assert.match(await app.text(), /14 already there/);
  });

  test("a replaced file is saved next to your own version", async () => {
    const file = notes.contentDetail["resource/x-bb-file"].file;
    app.toledo.files[file.permanentUrl].body = "version two, longer";
    file.fileSize = 19;
    lectures.push(app.toledo.file("new.pdf", "new"));
    const { runs: [run] } = await app.sync();
    const disk = app.disk();
    assert.equal(disk["Maths - Part 1/Lectures/notes.pdf"], "version one");
    const updated = Object.keys(disk).filter((name) => name.includes("(updated "));
    assert.equal(updated.length, 1);
    assert.match(updated[0], /Lectures\/notes \(updated \d{4}-\d\d-\d\d\)\.pdf$/);
    assert.equal(disk[updated[0]], "version two, longer");
    assert.deepEqual(run.newFiles, ["ToledoLocalSync/Maths - Part 1/Lectures/new.pdf"]);
    assert.match(await app.text(), /1 updated file \(your old version is kept\)/);

    // And only once.
    const again = await app.sync();
    assert.equal(again.runs[0].updatedFiles.length, 0);
    assert.equal(Object.keys(app.disk()).length, Object.keys(disk).length);
  });

  test("a replaced Word file is saved too, without Microsoft's viewer", async () => {
    const file = report.contentDetail["resource/x-bb-file"].file;
    app.toledo.files[file.permanentUrl].body = "word two, longer";
    file.fileSize = 16;
    const { runs: [run] } = await app.sync();
    const disk = app.disk();
    assert.equal(disk["Maths - Part 1/Lectures/report.docx"], "word one");
    assert.equal(run.updatedFiles.length, 1);
    assert.match(run.updatedFiles[0], /report \(updated [\d-]+\)\.docx$/);
    assert.equal(disk[run.updatedFiles[0].replace("ToledoLocalSync/", "")], "word two, longer");
    assert.equal(app.toledo.openedViewer, undefined);
  });

  test("sync all does every course, and equal names do not mix", async () => {
    await app.open("_2_1", "organizations");
    await app.sync();
    assert.equal(app.disk()["Maths - Part 1 _2_1/second.pdf"], "second course");
    await app.waitFor(async () => (await app.text()).includes("Sync all 2 courses"));
    app.toledo.brokenFolders = {}; // the closed folder is open now
    const { runs } = await app.sync("startAll");
    assert.deepEqual(runs.map((r) => r.status), ["done", "done"]);
    assert.deepEqual(runs.map((r) => r.newFiles), [["ToledoLocalSync/Maths - Part 1/Closed/never.pdf"], []]);
  });

  test("Open folder shows the links page, and Remove takes a course off the list", async () => {
    const id = await app.run(`(() => {
      let shown = null;
      // Do not open a real window during the test.
      browser.downloads.show = (id) => { shown = id; };
      browser.downloads.showDefaultFolder = () => { shown = "default"; };
      document.querySelector(".result > button").click();
      return shown;
    })()`);
    const item = (await app.run(`browser.downloads.search({ id: ${id} })`))[0];
    assert.equal(path.basename(item.filename), "Links and skipped items.html");

    if (process.env.SCREENSHOTS) {
      await app.browser.screenshot(app.popup, path.join(process.env.SCREENSHOTS, browserName + "-popup.png"));
      const page = await app.browser.openTab("file:///" + item.filename.replaceAll("\\", "/"));
      await app.browser.screenshot(page, path.join(process.env.SCREENSHOTS, browserName + "-links.png"));
    }
    await app.run(`(document.querySelector("#courses button").click(), true)`);
    await app.waitFor(async () => (await app.text()).includes("Sync this course again"));
  });
}
