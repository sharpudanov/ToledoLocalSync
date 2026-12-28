// fake-toledo.mjs: a tiny web server on your own computer that answers like Toledo.
// The tests use it, so they need no login and never contact the real Toledo.

import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { startEdge } from "./edge.mjs";
import { startFirefox } from "./firefox.mjs";
import { sleep } from "./tools.mjs";

export async function startToledo() {
  const toledo = {
    courses: {},        // "_1_1": { name, items: { ROOT: [...], folderId: [...] } }
    files: {},          // "/bbcswebdav/...": { body, type, hang, slow }
    mode: "logged in",  // or "401", "redirect" (to the login page on another website)
    brokenFolders: {},  // folder id: list of error numbers to give, one per request
    requests: [],
  };

  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url, "http://127.0.0.1");
    toledo.requests.push(url.pathname);
    const isApi = url.pathname.startsWith("/learn/api/");

    if (url.pathname === "/login" || url.pathname.startsWith("/ultra/")) {
      response.setHeader("set-cookie", "login=yes; Path=/; HttpOnly; SameSite=Lax");
      response.setHeader("content-type", "text/html");
      return response.end("<title>page</title>a web page");
    }
    // The extension must use the login of the browser, for lists and for files.
    const hasCookie = (request.headers.cookie || "").includes("login=yes");
    if ((toledo.mode === "401" || !hasCookie) && isApi) {
      response.statusCode = 401;
      return response.end("{}");
    }
    if (!url.pathname.startsWith("/storage/") && (toledo.mode !== "logged in" || !hasCookie)) {
      response.statusCode = 302;
      // "localhost" instead of "127.0.0.1": for a browser that is another website.
      response.setHeader("location", `http://localhost:${server.address().port}/login`);
      return response.end();
    }

    if (isApi) {
      const [, id, folder] = url.pathname.match(/courses\/(_\d+_\d+)(?:\/contents\/(\w+)\/children)?$/) || [];
      const error = (toledo.brokenFolders[folder] || []).shift();
      if (error) {
        response.statusCode = error;
        return response.end("error");
      }
      response.setHeader("content-type", "application/json");
      const course = toledo.courses[id];
      if (!folder) {
        return response.end(JSON.stringify({ name: course.name }));
      }
      // Two items per page, to test that all pages are read.
      const items = course.items[folder];
      const from = Number(url.searchParams.get("offset") || 0);
      const paging = from + 2 < items.length ? { nextPage: `${url.pathname}?offset=${from + 2}` } : {};
      return response.end(JSON.stringify({ results: items.slice(from, from + 2), paging }));
    }

    // Toledo keeps its files on a storage server with another name, and sends the browser there.
    // For a browser "localhost" is another website than "127.0.0.1".
    if (url.pathname.startsWith("/bbcswebdav/") && toledo.files[url.pathname]?.stored) {
      response.statusCode = 302;
      response.setHeader("location", `http://localhost:${server.address().port}/storage${url.pathname}`);
      return response.end();
    }
    const file = toledo.files[url.pathname.replace("/storage", "")];
    if (!file) {
      response.statusCode = 404;
      return response.end("not found");
    }
    if (file.type?.includes("officedocument") && file.stored && /Edg\//.test(request.headers["user-agent"]) && request.headers["sec-fetch-mode"] !== "cors") {
      // A normal download of an Office file. The real Edge would open Microsoft's viewer now,
      // and the download would never get any data.
      toledo.openedViewer = true;
      return;
    }
    response.setHeader("content-type", file.type || "application/pdf");
    if (file.hang > 0) {
      file.hang--; // send the beginning, and then nothing more
      response.setHeader("content-length", 1000000);
      return response.write("x".repeat(100));
    }
    if (file.slow) {
      const pieces = file.slow * 10; // "slow" is a number of seconds
      response.setHeader("content-length", pieces * 10000);
      for (let i = 0; i < pieces && !response.destroyed; i++) {
        response.write("x".repeat(10000));
        await sleep(100);
      }
    }
    response.end(file.slow ? undefined : file.body);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));

  // Adds a file to the fake Toledo, and returns the item for a folder list.
  let nextNumber = 100;
  toledo.file = function (name, body, more = {}) {
    const number = nextNumber++;
    const address = `/bbcswebdav/pid-1-dt-content-rid-${number}_1/xid-${number}_1`;
    toledo.files[address] = { body, ...more };
    return {
      title: name, contentHandler: "resource/x-bb-file",
      contentDetail: { "resource/x-bb-file": { file: {
        fileName: name, permanentUrl: address, fileSize: more.size || Buffer.byteLength(body), mimeType: more.type,
      } } },
    };
  };
  toledo.host = `http://127.0.0.1:${server.address().port}`;
  toledo.close = () => {
    server.closeAllConnections();
    server.close();
  };
  return toledo;
}

export function folder(title, id) {
  return { title, id, contentHandler: "resource/x-bb-folder" };
}

export function documentItem(html) {
  return { title: "Document", contentHandler: "resource/x-bb-document", body: { rawText: html } };
}

// A link inside a document, the way Toledo writes it.
export function bbfile(meta, href, text = "") {
  return `<a data-bbfile="${JSON.stringify(meta).replaceAll('"', "&quot;")}" href="${href}">${text}</a>`;
}

// Starts the fake Toledo and a browser, and opens a course page with the popup next to it.
// "browserName" is "firefox" or "edge".
export async function startAll({ browserName, courses, replace = [], prefs = {} }) {
  const toledo = await startToledo();
  toledo.courses = courses(toledo);
  // PACKAGES=dist tests the finished packages (see package.mjs) and not the files in this folder.
  const extension = process.env.PACKAGES
    ? path.resolve(process.env.PACKAGES, browserName === "edge" ? "Edge" : "Firefox")
    : path.resolve(import.meta.dirname, "..");
  const start = browserName === "edge" ? startEdge : startFirefox;
  const browser = await start({ extension, host: toledo.host, replace, prefs });
  const popup = await browser.findPopup();

  const app = {
    toledo, browser, popup,
    run: (code) => browser.evaluate(popup, code),
    state: () => app.run(`browser.runtime.sendMessage({ type: "getState" })`),
    text: () => app.run(`document.body.innerText`),

    // Looks at a course page and opens the popup again.
    async open(courseId, kind = "courses") {
      await browser.openTab(`${toledo.host}/ultra/${kind}/${courseId}/outline`);
      // The mark disappears with the old page. So we know that we look at the new one.
      await app.run(`(window.oldPage = true, setTimeout(() => location.reload(), 0), true)`);
      await app.waitFor(() => app.run(`!window.oldPage && !document.getElementById("start").hidden && shown !== ""`));
    },
    async waitFor(check, seconds = 25) {
      const end = Date.now() + seconds * 1000;
      while (Date.now() < end) {
        const value = await check().catch(() => null); // the page can be loading
        if (value) {
          return value;
        }
        await sleep(100);
      }
      throw new Error("waited too long. The popup says:\n" + await app.text());
    },
    // Clicks a button in the popup and waits until the job is finished.
    async sync(button = "start", seconds = 40) {
      const { number } = await app.state();
      await app.run(`(document.getElementById("${button}").click(), true)`);
      await app.waitFor(async () => (await app.state()).number > number);
      return app.finish(seconds);
    },
    // Waits until the job is finished, and until the popup shows that.
    async finish(seconds = 40) {
      const state = await app.waitFor(async () => {
        const now = await app.state();
        return now.running ? null : now;
      }, seconds);
      await app.waitFor(() => app.run(`shown === ${JSON.stringify(JSON.stringify(state))}`));
      return state;
    },
    // Everything on disk: { "Course/folder/file.pdf": "content" }
    disk() {
      const root = path.join(browser.downloads, "ToledoLocalSync");
      const found = {};
      for (const entry of fs.existsSync(root) ? fs.readdirSync(root, { recursive: true, withFileTypes: true }) : []) {
        if (entry.isFile()) {
          const full = path.join(entry.parentPath, entry.name);
          found[path.relative(root, full).replaceAll("\\", "/")] = fs.readFileSync(full, "utf8");
        }
      }
      return found;
    },
    async close() {
      await browser.close();
      toledo.close();
    },
  };
  return app;
}
