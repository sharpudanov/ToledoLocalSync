// tools.mjs: small things that the tests for both browsers need.

import fs from "node:fs";
import path from "node:path";

const EXTENSION_FILES = ["manifest.json", "icons", "browser.js", "names.js", "scan.js", "links.js", "pages.js", "background.js",
  "helper.html", "helper.js", "popup.html", "popup.css", "popup.js"];

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Copies the extension and points the copy at our fake Toledo.
// "replace" makes extra changes in the copy, for example shorter waiting times.
export function copyExtension(source, target, host, replace) {
  fs.mkdirSync(target, { recursive: true });
  for (const name of EXTENSION_FILES) {
    const from = path.join(source, name);
    if (name === "icons") {
      fs.cpSync(from, path.join(target, name), { recursive: true });
      continue;
    }
    let text = fs.readFileSync(from, "utf8");
    if (name === "manifest.json") {
      text = text.replaceAll("https://ultra.edu.kuleuven.cloud/*", "http://127.0.0.1/*");
      text = text.replaceAll("https://*.files.blackboard.com/*", "http://localhost/*"); // the storage server
      text = text.replaceAll("https://alt-61d42c1e6231a.blackboard.com/*", "http://localhost/*"); // the server with HTML blocks
    } else {
      text = text.replaceAll("https://ultra.edu.kuleuven.cloud", host);
    }
    for (const [file, from, to] of replace) {
      if (file === name) {
        if (!text.includes(from)) {
          throw new Error("not found in " + name + ": " + from);
        }
        text = text.replace(from, to);
      }
    }
    if (name === "background.js") {
      // The test copy counts how often the browser starts this script. And Firefox does not let a
      // test open an extension page from outside, so there the first start opens the popup in a tab.
      text += `
browser.storage.session.get({ starts: 0 }).then(async ({ starts }) => {
  await browser.storage.session.set({ starts: starts + 1 });
  if (starts === 0 && location.protocol === "moz-extension:") {
    browser.tabs.create({ url: browser.runtime.getURL("popup.html"), active: false });
  }
});
`;
    }
    fs.writeFileSync(path.join(target, name), text);
  }
}

// Removes the temporary folder of a test. A browser needs a moment to let go of its files.
export async function removeFolder(folder) {
  for (let i = 0; i < 60; i++) {
    try {
      fs.rmSync(folder, { recursive: true, force: true });
      return;
    } catch {
      await sleep(250);
    }
  }
}
