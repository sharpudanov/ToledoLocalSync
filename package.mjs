// package.mjs: makes the files that people install. Run it with:  node package.mjs
// It puts two files in the folder "dist":
//   ToledoLocalSync-Edge.zip     to unpack, and load in Edge
//   ToledoLocalSync-Firefox.zip  to upload to Mozilla, which signs it
// The code is the same in both. Only manifest.json differs: each browser gets just the lines
// that it knows, so it has nothing to complain about.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const HERE = import.meta.dirname;
const DIST = path.join(HERE, "dist");
const FILES = ["browser.js", "names.js", "scan.js", "links.js", "pages.js", "background.js",
  "helper.html", "helper.js", "popup.html", "popup.css", "popup.js", "icons"];
// Here a signed Firefox extension looks for a newer version of itself.
const UPDATE_ADDRESS = "https://raw.githubusercontent.com/sharpudanov/ToledoLocalSync/main/updates.json";

function manifestFor(browser) {
  const manifest = JSON.parse(fs.readFileSync(path.join(HERE, "manifest.json"), "utf8"));
  if (browser === "Edge") {
    delete manifest.browser_specific_settings;
    delete manifest.background.scripts;
  } else {
    delete manifest.minimum_chrome_version;
    delete manifest.background.service_worker;
    manifest.permissions = manifest.permissions.filter((name) => name !== "offscreen" && name !== "downloads.ui");
    manifest.browser_specific_settings.gecko.update_url = UPDATE_ADDRESS;
  }
  return manifest;
}

fs.rmSync(DIST, { recursive: true, force: true });
for (const browser of ["Edge", "Firefox"]) {
  const folder = path.join(DIST, browser);
  fs.mkdirSync(folder, { recursive: true });
  for (const name of FILES) {
    fs.cpSync(path.join(HERE, name), path.join(folder, name), { recursive: true });
  }
  fs.writeFileSync(path.join(folder, "manifest.json"), JSON.stringify(manifestFor(browser), null, 2) + "\n");

  // Windows has a program "tar" that can also make ZIP files.
  const zip = path.join(DIST, `ToledoLocalSync-${browser}.zip`);
  const tar = path.join(process.env.SystemRoot || "C:/Windows", "System32/tar.exe");
  execFileSync(tar, ["-a", "-c", "-f", zip, "-C", folder, "manifest.json", ...FILES]);
  console.log(zip, fs.statSync(zip).size, "bytes");
}
