// Browsers stop a background script that seems idle. These tests check that this never
// happens during a job, and that the popup still knows the result after it.

import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { startAll } from "./fake-toledo.mjs";
import { sleep } from "./tools.mjs";

export function testAwake(browserName) {
  // Edge stops the script after 30 seconds, and we cannot change that. In Firefox we can.
  const seconds = browserName === "edge" ? 36 : 8;
  let app;

  before(async () => {
    app = await startAll({
      browserName,
      courses: (toledo) => ({
        "_1_1": { name: "Course", items: { ROOT: [toledo.file("big.pdf", "", { slow: seconds, size: seconds * 100000 })] } },
      }),
      replace: browserName === "edge" ? [] : [["background.js", "AWAKE_INTERVAL = 20000", "AWAKE_INTERVAL = 500"]],
      prefs: { "extensions.background.idle.timeout": 2000 },
    });
    await app.open("_1_1");
  });
  after(() => app?.close());

  const starts = async () => (await app.run(`browser.storage.session.get("starts")`)).starts;

  test("a long download goes on while the popup is closed", async () => {
    const before = await starts();
    // Stop the popup from asking for news twice per second. That would keep the script awake.
    await app.run(`(document.getElementById("start").click(), setTimeout(() => {
      for (let i = 0; i < 1000; i++) clearInterval(i);
    }, 300), true)`);
    // Look at the disk, not at the extension. Asking the extension would keep it awake.
    await app.waitFor(async () => app.disk()["Course/big.pdf"]?.length === seconds * 100000, seconds + 20);
    await sleep(1500); // time to write the result
    assert.equal(await starts(), before, "the background script was stopped during the job");
  });

  test("the result is still there after the browser stopped the script", async () => {
    const before = await starts();
    if (browserName === "edge") {
      await app.browser.stopBackground();
    } else {
      await sleep(4000);
    }
    const state = await app.state();
    assert.equal(await starts(), before + 1, "the background script was not stopped, so this tests nothing");
    assert.equal(state.runs[0].status, "done");
    assert.equal(state.runs[0].newFiles.length, 1);
  });
}
