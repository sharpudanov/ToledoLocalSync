// firefox.mjs: starts a separate, invisible Firefox with the extension in it.
// It uses its own empty profile in a temporary folder, so your normal Firefox,
// your logins and your Downloads folder are never touched.
// It talks to Firefox through "WebDriver BiDi", which is built into Firefox.
// Nothing needs to be installed.

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const EXTENSION_FILES = ["manifest.json", "icon.svg", "names.js", "scan.js", "links.js", "background.js", "popup.html", "popup.css", "popup.js"];

const FIREFOX = process.env.FIREFOX || "C:/Program Files/Mozilla Firefox/firefox.exe";

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Copies the extension and points the copy at our fake Toledo.
// "replace" makes extra changes in the copy, for example shorter waiting times.
function copyExtension(source, target, host, replace) {
  fs.mkdirSync(target, { recursive: true });
  for (const name of EXTENSION_FILES) {
    const from = path.join(source, name);
    if (!fs.existsSync(from)) {
      continue;
    }
    let text = fs.readFileSync(from, "utf8");
    if (name === "manifest.json") {
      text = text.replaceAll("https://ultra.edu.kuleuven.cloud/*", "http://127.0.0.1/*");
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
      // Firefox does not let a test open an extension page from outside,
      // so the test copy opens its own popup in a background tab.
      text += '\nbrowser.tabs.create({ url: browser.runtime.getURL("popup.html"), active: false });\n';
    }
    fs.writeFileSync(path.join(target, name), text);
  }
}

export async function startFirefox({ extension, host, replace = [] }) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "toledo-test-"));
  const profile = path.join(work, "profile");
  const downloads = path.join(work, "downloads");
  const extensionCopy = path.join(work, "extension");
  fs.mkdirSync(profile);
  fs.mkdirSync(downloads);
  copyExtension(extension, extensionCopy, host, replace);

  const prefs = {
    "browser.download.dir": downloads,
    "browser.download.folderList": 2,
    "browser.download.useDownloadDir": true,
    "browser.shell.checkDefaultBrowser": false,
    "datareporting.policy.dataSubmissionEnabled": false,
    "app.update.enabled": false,
    "browser.startup.homepage": "about:blank",
    "browser.aboutwelcome.enabled": false,
  };
  fs.writeFileSync(path.join(profile, "user.js"), Object.entries(prefs)
    .map(([key, value]) => `user_pref(${JSON.stringify(key)}, ${JSON.stringify(value)});`).join("\n"));

  const child = spawn(FIREFOX, ["--headless", "--no-remote", "--profile", profile, "--remote-debugging-port", "0"],
    // The variable lets the test look inside the extension's own pages. It only counts for this Firefox.
    { stdio: "ignore", env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: "1" } });
  child.on("error", (error) => console.error("Could not start Firefox: " + error.message));

  // Firefox writes the address of its control channel into the profile folder.
  const portFile = path.join(profile, "WebDriverBiDiServer.json");
  let server = null;
  for (let i = 0; i < 150 && !server; i++) {
    await sleep(200);
    try {
      server = JSON.parse(fs.readFileSync(portFile, "utf8"));
    } catch {
      // Not there yet.
    }
  }
  if (!server) {
    throw new Error("Firefox did not start within 30 seconds");
  }

  const socket = new WebSocket(`ws://${server.ws_host}:${server.ws_port}/session`);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = () => reject(new Error("could not connect to Firefox"));
  });
  let nextId = 1;
  const pending = new Map();
  socket.onmessage = (event) => {
    const message = JSON.parse(event.data);
    const waiter = pending.get(message.id);
    if (!waiter) {
      return;
    }
    pending.delete(message.id);
    if (message.type === "error") {
      waiter.reject(new Error(message.error + ": " + message.message));
    } else {
      waiter.resolve(message.result);
    }
  };
  function send(method, params = {}) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params }));
    });
  }

  await send("session.new", { capabilities: {} });
  await send("webExtension.install", { extensionData: { type: "path", path: extensionCopy } });

  async function openTab(url, background = false) {
    const { context } = await send("browsingContext.create", { type: "tab", background });
    await send("browsingContext.navigate", { context, url, wait: "complete" });
    return context;
  }

  // Runs JavaScript in a tab and returns the result.
  async function evaluate(context, expression) {
    const answer = await send("script.evaluate", {
      expression: `(async () => JSON.stringify(await (${expression})))()`,
      target: { context },
      awaitPromise: true,
    });
    if (answer.type === "exception") {
      throw new Error(answer.exceptionDetails.text);
    }
    return answer.result.value === undefined ? undefined : JSON.parse(answer.result.value);
  }

  // Finds the popup page that the test copy of the extension opened.
  async function findPopup() {
    for (let i = 0; i < 50; i++) {
      const { contexts } = await send("browsingContext.getTree", { maxDepth: 0 });
      const popup = contexts.find((c) => c.url.startsWith("moz-extension://") && c.url.includes("popup.html"));
      if (popup) {
        return popup.context;
      }
      await sleep(100);
    }
    throw new Error("the popup page did not open");
  }

  async function screenshot(context, file) {
    const { data } = await send("browsingContext.captureScreenshot", { context, origin: "document" });
    fs.writeFileSync(file, Buffer.from(data, "base64"));
  }

  async function close() {
    try {
      await send("browser.close");
    } catch {
      // The connection can close before the answer arrives.
    }
    socket.close();
    // Firefox needs a moment to let go of its files.
    for (let i = 0; i < 20; i++) {
      try {
        fs.rmSync(work, { recursive: true, force: true });
        return;
      } catch {
        await sleep(250);
      }
    }
  }

  return { send, openTab, findPopup, evaluate, screenshot, close, downloads };
}
