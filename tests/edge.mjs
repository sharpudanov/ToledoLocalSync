// edge.mjs: starts a separate, invisible Edge with the extension in it.
// It does the same as firefox.mjs, but Edge speaks another language: the
// "Chrome DevTools Protocol". Nothing needs to be installed.

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { copyExtension, removeFolder, sleep } from "./tools.mjs";

const EDGE = process.env.EDGE || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";

export async function startEdge({ extension, host, replace = [] }) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "toledo-test-"));
  const profile = path.join(work, "profile");
  const downloads = path.join(work, "downloads");
  const extensionCopy = path.join(work, "extension");
  fs.mkdirSync(path.join(profile, "Default"), { recursive: true });
  fs.mkdirSync(downloads);
  copyExtension(extension, extensionCopy, host, replace);
  fs.writeFileSync(path.join(profile, "Default", "Preferences"), JSON.stringify({
    download: { default_directory: downloads, prompt_for_download: false },
    extensions: { ui: { developer_mode: true } },
  }));

  // Edge listens on "pipe" 3 and answers on pipe 4. Only over a pipe does it allow
  // a test to load an extension.
  const child = spawn(EDGE, [
    "--headless=new", "--remote-debugging-pipe", "--enable-unsafe-extension-debugging",
    "--user-data-dir=" + profile, "--no-first-run", "--no-default-browser-check",
    "--disable-sync", "--disable-background-networking", "--disable-component-update",
    "--disable-features=msForceBrowserSignIn,msImplicitSignin", "--edge-skip-compat-layer-relaunch",
    "about:blank",
  ], { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] });
  child.on("error", (error) => console.error("Could not start Edge: " + error.message));
  const closed = new Promise((resolve) => child.on("exit", resolve));

  let nextId = 1;
  const pending = new Map();
  let buffer = "";
  child.stdio[4].setEncoding("utf8");
  child.stdio[4].on("data", (chunk) => {
    const messages = (buffer + chunk).split("\0"); // every message ends with a zero character
    buffer = messages.pop();
    for (const message of messages.map((text) => JSON.parse(text))) {
      const waiter = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) {
        waiter?.reject(new Error(message.error.message));
      } else {
        waiter?.resolve(message.result);
      }
    }
  });
  function send(method, params = {}, sessionId = undefined) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      child.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + "\0");
    });
  }

  const { id: extensionId } = await send("Extensions.loadUnpacked", { path: extensionCopy });

  async function attach(targetId) {
    return (await send("Target.attachToTarget", { targetId, flatten: true })).sessionId;
  }

  // Runs JavaScript in a tab and returns the result.
  async function evaluate(session, expression) {
    const answer = await send("Runtime.evaluate", {
      expression: `(async () => JSON.stringify(await (${expression})))()`,
      awaitPromise: true, returnByValue: true, userGesture: true,
    }, session);
    if (answer.exceptionDetails) {
      throw new Error(answer.exceptionDetails.exception?.description || answer.exceptionDetails.text);
    }
    return answer.result.value === undefined ? undefined : JSON.parse(answer.result.value);
  }

  async function openTab(url, background = false) {
    const session = await attach((await send("Target.createTarget", { url, background })).targetId);
    for (let i = 0; i < 100; i++) {
      if (await evaluate(session, `document.readyState === "complete" && location.href !== "about:blank"`).catch(() => false)) {
        return session;
      }
      await sleep(50);
    }
    throw new Error("the page did not load: " + url);
  }

  async function screenshot(session, file) {
    const { data } = await send("Page.captureScreenshot", {}, session);
    fs.writeFileSync(file, Buffer.from(data, "base64"));
  }

  // Stops the background script, as Edge does itself when it is idle for 30 seconds.
  async function stopBackground() {
    const { targetInfos } = await send("Target.getTargets");
    const worker = targetInfos.find((t) => t.type === "service_worker" && t.url.includes(extensionId));
    await send("Target.closeTarget", { targetId: worker.targetId });
  }

  async function close() {
    send("Browser.close").catch(() => {});
    await Promise.race([closed, sleep(5000)]);
    await removeFolder(work);
  }

  return {
    name: "edge", send, openTab, evaluate, screenshot, stopBackground, close, downloads,
    findPopup: () => openTab(`chrome-extension://${extensionId}/popup.html`, true),
  };
}
