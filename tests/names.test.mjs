// Tests for names.js and links.js. They only work with text, so no browser is needed.
// Run all tests with:  node --test tests/

import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";

// The extension files are plain scripts, not modules. Load them the way Firefox does.
const context = vm.createContext({});
for (const name of ["names.js", "links.js"]) {
  vm.runInContext(fs.readFileSync(new URL("../" + name, import.meta.url), "utf8"), context);
}
const manifest = JSON.parse(fs.readFileSync(new URL("../manifest.json", import.meta.url), "utf8"));
const { cleanName, cleanFileName, extensionOf, withExtension, updatedPath, addPaths, makeLinksPage } = context;

function pathsOf(files, base = "ToledoLocalSync/Course") {
  const result = { base, files: files.map(([folders, name]) => ({ folders, name })) };
  addPaths(result);
  return result.files.map((f) => f.path);
}

test("normal names stay as they were in version 0.1", () => {
  assert.equal(cleanName("EE1: Integrated Lab [26-27]"), "EE1 - Integrated Lab [26-27]");
  assert.equal(cleanName("Practical info / Praktische info"), "Practical info _ Praktische info");
  assert.equal(cleanName("  a   b. "), "a b");
  assert.equal(cleanName("..."), "untitled");
  assert.equal(cleanFileName("Session 2 - EN (2).pdf"), "Session 2 - EN (2).pdf");
});

test("names that Firefox or Windows refuse are repaired", () => {
  assert.equal(cleanFileName(".notes.pdf"), "notes.pdf");
  assert.equal(cleanFileName("zero\u200bwidth\u202e.pdf"), "zerowidth.pdf");
  assert.equal(cleanName("Aux"), "_Aux");
  assert.equal(cleanFileName("con.pdf"), "_con.pdf");
  assert.equal(cleanName("Constants"), "Constants");
  assert.equal(cleanFileName("shortcut.url"), "shortcut.url.download");
  assert.equal(cleanFileName("100% notes~1.pdf"), "100_ notes_1.pdf");
  assert.equal(cleanFileName("Chapter 1.2 test"), "Chapter 1_2 test");
  assert.equal(cleanFileName("5. Mr. Smith.pdf"), "5. Mr. Smith.pdf");
  assert.equal(cleanName("2.1 Faculty Vademecum"), "2.1 Faculty Vademecum");
});

test("a very long file name keeps its ending", () => {
  const name = cleanFileName("x".repeat(200) + ".pdf");
  assert.equal(name.length, 120);
  assert.ok(name.endsWith("x.pdf"));
  assert.ok(cleanName("x".repeat(119) + "😀").isWellFormed());
});

test("a missing ending is added when the type is known", () => {
  assert.equal(withExtension("Exercises Module 1", "application/pdf"), "Exercises Module 1.pdf");
  assert.equal(withExtension("Session 2.1", "application/pdf"), "Session 2.1.pdf");
  assert.equal(withExtension("notes.pdf", "application/pdf"), "notes.pdf");
  assert.equal(withExtension("data", undefined), "data");
  assert.equal(extensionOf("archive.7z"), ".7z");
});

test("files with the same name get a number", () => {
  assert.deepEqual(pathsOf([[["A"], "n.pdf"], [["A"], "N.pdf"], [["B"], "n.pdf"]]), [
    "ToledoLocalSync/Course/A/n.pdf",
    "ToledoLocalSync/Course/A/N (2).pdf",
    "ToledoLocalSync/Course/B/n.pdf",
  ]);
});

test("long paths fit, and files of one folder stay together", () => {
  const long = ["First " + "a".repeat(90), "Second " + "b".repeat(90)];
  const paths = pathsOf([[long, "c".repeat(100) + ".pdf"], [long, "short.pdf"], [long, "c".repeat(100) + ".pdf"]]);
  for (const path of paths) {
    assert.ok(path.length <= 225, path.length + ": " + path);
    assert.ok(path.endsWith(".pdf"));
  }
  assert.equal(new Set(paths).size, 3);
  assert.equal(new Set(paths.map((p) => p.slice(0, p.lastIndexOf("/")))).size, 1);
});

test("Edge gets shorter paths, but only the deepest folder gets another name", () => {
  const top = ["Specific elements per faculty", "Faculty of Engineering Science", "Databases Engineering Science", "Databases for all engineers"];
  const make = (maxLength) => {
    const result = { base: "ToledoLocalSync/Course " + "c".repeat(45), maxLength, files: [
      { folders: [...top, "ERIC - for educational purposes"], name: "ERIC_database.pptx" }, { folders: top, name: "a.pdf" }] };
    addPaths(result);
    return result.files.map((f) => f.path);
  };
  const [deep, other] = make(213);
  assert.ok(deep.length <= 213, deep);
  assert.match(deep, /\/ERIC - for[^/]*\/ERIC_dat[^/]*\.pptx$/);
  assert.equal(other, make(undefined)[1]);
});

test("a page made of blocks does not change the names of folders", () => {
  const folders = ["First " + "a".repeat(90), "Second " + "b".repeat(70)];
  const block = "UNSAFE_HTML_20230314145554.html";
  const before = pathsOf([[folders, block]])[0];
  const result = { base: "ToledoLocalSync/Course", files: [{ folders, name: "t".repeat(100) + ".html", pieces: [{ name: block }] }] };
  addPaths(result);
  const { path } = result.files[0];
  assert.equal(path.slice(0, path.lastIndexOf("/")), before.slice(0, before.lastIndexOf("/")));
  assert.ok(path.length <= 225 && path.endsWith("t.html"));
});

test("browser.js has the same version as manifest.json", () => {
  const code = fs.readFileSync(new URL("../browser.js", import.meta.url), "utf8");
  assert.equal(code.match(/CODE_VERSION = "(.*)"/)[1], manifest.version);
});

test("a newer version gets the date in its name", () => {
  const date = new Date(2026, 0, 5);
  assert.equal(updatedPath("a/b.c/notes.pdf", date), "a/b.c/notes (updated 2026-01-05).pdf");
  assert.ok(updatedPath("a/" + "n".repeat(219) + ".pdf", date).length <= 225);
});

test("the links page shows titles as text, never as HTML", () => {
  const result = {
    courseName: "<b>Course</b>", problems: [], videos: [], notDownloaded: [], skipped: [],
    links: [{ folders: ["A & B"], title: "<script>alert(1)</script>", url: 'https://x.be/?a="b"&c=1' }],
  };
  const page = makeLinksPage(result, "https://toledo/", new Date());
  assert.ok(!page.includes("<script>"));
  assert.ok(!page.includes("<b>"));
  assert.ok(page.includes('href="https://x.be/?a=&quot;b&quot;&amp;c=1"'));
  assert.equal(makeLinksPage({ ...result, links: [] }, "https://toledo/", new Date()), "");
});
