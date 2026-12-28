// scan.js: finds everything in a course.
// This is the JavaScript version of the "content walking" part of
// toledo_download.py. It only reads lists from Toledo. It downloads nothing.
// The functions for names, such as withExtension(), are in names.js.

const HOST = "https://ultra.edu.kuleuven.cloud";
const SKIP_IMAGES = true; // inline logos and decoration images are not worth saving

// How long we wait before we ask Toledo again after an error, in milliseconds.
// Two numbers means: two extra tries.
const SCAN_RETRY_WAITS = [1000, 4000];

// Links to other websites are only listed, except when the address ends like this.
// Then it is a document, and we download it.
const DOCUMENT_EXTENSIONS = [".pdf", ".doc", ".docx", ".ppt", ".pptx", ".xls", ".xlsx", ".odt", ".odp", ".ods"];

const LOGIN_MESSAGE = "You are not logged in to Toledo. Log in to Toledo in this browser and try again.";

// An error that means: stop everything, trying the next folder or course is useless.
class LoginError extends Error {}

function wait(milliseconds) {
  return new Promise(function (resolve) {
    setTimeout(resolve, milliseconds);
  });
}

// Does Toledo send us to another address? It does that when you must log in first.
// The login page is on another website, and an extension may not read that one.
// So a normal fetch() just fails, exactly as if there were no internet.
async function isSentElsewhere(url, signal) {
  try {
    const response = await fetch(url, { credentials: "include", signal: signal, redirect: "manual" });
    return response.type === "opaqueredirect";
  } catch (error) {
    return false;
  }
}

// Asks Toledo for one piece of data and returns it as a JavaScript object.
// "credentials: include" tells the browser to send your Toledo login along,
// the same login your Toledo tab uses. We never see or store it ourselves.
// "signal" is how the Cancel button stops us in the middle.
async function getJson(path, signal) {
  const url = new URL(path, HOST).href;
  for (let attempt = 0; ; attempt++) {
    const triesLeft = attempt < SCAN_RETRY_WAITS.length;

    let response;
    try {
      response = await fetch(url, { credentials: "include", signal: signal });
    } catch (error) {
      if (signal.aborted) {
        throw error;
      }
      if (await isSentElsewhere(url, signal)) {
        throw new LoginError(LOGIN_MESSAGE);
      }
      if (!triesLeft) {
        throw new Error("Could not reach Toledo. Check your internet connection.");
      }
      await wait(SCAN_RETRY_WAITS[attempt]);
      continue;
    }

    if (response.status === 401) {
      throw new LoginError(LOGIN_MESSAGE);
    }
    // 429 means "you ask too fast", 500 and higher means "problem on our side".
    // Both often disappear after a short wait.
    if ((response.status === 429 || response.status >= 500) && triesLeft) {
      await wait(SCAN_RETRY_WAITS[attempt]);
      continue;
    }
    if (!response.ok) {
      throw new Error("Toledo answered with error " + response.status);
    }
    const text = await response.text();
    try {
      return JSON.parse(text);
    } catch (error) {
      // A web page instead of data. That is the login page.
      throw new LoginError(LOGIN_MESSAGE);
    }
  }
}

// Returns the list of items inside one folder.
// A long folder comes in several pages. We follow "nextPage" until there is none.
// Python version: children()
async function getChildren(courseId, contentId, signal) {
  let path = "/learn/api/v1/courses/" + courseId + "/contents/" + contentId + "/children?limit=200";
  const results = [];
  while (path) {
    const data = await getJson(path, signal);
    results.push(...(data.results || []));
    path = (data.paging || {}).nextPage;
  }
  return results;
}

// Turns a link from Toledo into a full address.
// "/bbcswebdav/..." becomes "https://ultra.edu.kuleuven.cloud/bbcswebdav/...".
// Returns null for something that is not a web address, such as "mailto:...".
function fullUrl(url) {
  if (!url) {
    return null;
  }
  try {
    const address = new URL(url, HOST);
    return address.protocol === "https:" || address.protocol === "http:" ? address.href : null;
  } catch (error) {
    return null; // a typing mistake in the link
  }
}

// Is this a file that Toledo itself keeps?
function isToledoFile(url) {
  const address = new URL(url);
  return address.origin === HOST || address.pathname.includes("/bbcswebdav/");
}

// Is this the address of a document on another website, such as ".../book.pdf"?
function isDocumentUrl(url) {
  const address = new URL(url);
  return address.protocol === "https:" &&
         DOCUMENT_EXTENSIONS.includes(extensionOf(address.pathname).toLowerCase());
}

// The file name inside an address: "https://a.be/docs/my%20book.pdf" gives "my book.pdf".
function nameFromUrl(url) {
  const last = new URL(url).pathname.split("/").pop();
  try {
    return decodeURIComponent(last);
  } catch (error) {
    return last;
  }
}

// The information that Toledo puts in a link to a file: {"linkName": "notes.pdf", ...}
function readMeta(link) {
  try {
    return JSON.parse(link.getAttribute("data-bbfile")) || {};
  } catch (error) {
    return {};
  }
}

// Is this one block of a document, that Toledo keeps in a file of its own? See pages.js.
function isPiece(name) {
  return /^UNSAFE_HTML_\d+/i.test(name || "");
}

// A Toledo "document" is a piece of HTML. Files and videos are links inside it:
//   <a data-bbfile="{...json...}" href="...">
// This function finds those links, and the normal links to other websites.
// Python version: _EmbedParser
function parseDocument(html) {
  const files = [];  // { name, url, mimeType }
  const videos = []; // { title, url }
  const links = [];  // { title, url }
  const pieces = []; // { name, url }, blocks that belong together on one page

  // DOMParser is built into the browser. It reads HTML text without running it.
  const page = new DOMParser().parseFromString(html, "text/html");

  for (const link of page.querySelectorAll("a[data-bbfile], a[href], iframe[src]")) {
    const href = link.getAttribute("href") || link.getAttribute("src");
    const text = (link.textContent || "").replace(/\s+/g, " ").trim();

    if (!link.getAttribute("data-bbfile")) {
      // A normal link or an embedded page, for example a YouTube video.
      const url = fullUrl(href);
      if (url && !href.startsWith("#")) {
        links.push({ title: text || link.getAttribute("title") || url, url: url });
      }
      continue;
    }

    const meta = readMeta(link);

    // Kaltura lecture videos. We only keep the link.
    if (meta.bbtype === "embedded-app" || link.getAttribute("data-bbtype") === "embedded-app") {
      videos.push({ title: meta.title || "video", url: fullUrl(meta.url) });
      continue;
    }

    if (!href || href === "undefined") {
      continue;
    }
    const mimeType = String(meta.mimeType || "");
    if (SKIP_IMAGES && mimeType.startsWith("image/")) {
      continue;
    }

    const url = fullUrl(href);
    const title = meta.linkName || text;
    if (isPiece(title) && url) {
      pieces.push({ name: withExtension(title, "text/html"), url: url });
      continue;
    }
    // Toledo also wraps links to other websites like this, for example YouTube.
    // Downloading those would only save a useless web page.
    const isFile = !url || isToledoFile(url) || isDocumentUrl(url) ||
                   (mimeType !== "" && !mimeType.startsWith("text/html"));
    if (isFile) {
      files.push({ name: withExtension(title || "file", mimeType), url: url, mimeType: mimeType });
    } else {
      links.push({ title: title || url, url: url });
    }
  }
  return { files, videos, links, pieces, text: page.body.textContent };
}

// The same, but it also works in Edge. There the background script cannot read HTML
// itself, so it asks the invisible helper page (see helper.js).
async function readDocument(html) {
  if (typeof DOMParser !== "undefined") {
    return parseDocument(html);
  }
  return browser.runtime.sendMessage({ type: "helper: read document", html: html });
}

// Finds the web address of an "external link" item.
// Toledo puts it in the details of the item, under the name of the item type.
function externalUrl(item) {
  const details = item.contentDetail || {};
  for (const detail of [details[item.contentHandler], ...Object.values(details)]) {
    const url = detail && typeof detail === "object" ? fullUrl(detail.url || detail.href) : null;
    if (url) {
      return url;
    }
  }
  return null;
}

// Goes through one folder, and through every folder inside it.
// "folders" is the list of folder titles that leads to where we are now,
// for example ["Lectures", "Course text"].
// Everything found is added to "out".
// Python version: walk()
async function walk(courseId, contentId, folders, out, onFolder, signal) {
  // A link to another website. If it leads straight to a document, we also download it.
  function addLink(title, url) {
    out.links.push({ folders: folders, title: title, url: url });
    if (isDocumentUrl(url)) {
      out.linkedFiles.push({ folders: folders, name: nameFromUrl(url), url: url, size: null, mimeType: "", linked: true });
    }
  }

  function addFile(name, url, size, mimeType) {
    if (url) {
      out.files.push({ folders: folders, name: name, url: url, size: size, mimeType: mimeType });
    } else {
      out.skipped.push({ folders: folders, title: name, type: "the link to this file is broken" });
    }
  }

  // A document with HTML blocks becomes one page. "text" is only used to notice changes.
  function addPage(title, html, pieces, text) {
    // Toledo calls the inside of a document "ultraDocumentBody". The folder has the real name.
    const isRealTitle = title !== "untitled" && title !== "ultraDocumentBody" && !isPiece(title);
    const name = isRealTitle ? title : folders[folders.length - 1] || "Course page";
    const numbers = pieces.map((piece) => (piece.url.match(/xid-(\d+_\d+)/) || [])[1] || piece.name);
    out.files.push({
      folders: folders, name: name + ".html", url: pieces[0].url, size: null, mimeType: "text/html",
      title: name, html: html, pieces: pieces, version: numbers.join(" ") + " " + shortCode(text),
    });
  }

  const loosePieces = []; // blocks that are not in a document. We put them together.
  for (const item of await getChildren(courseId, contentId, signal)) {
    const handler = item.contentHandler || "";
    const title = item.title || "untitled";
    const file = ((item.contentDetail || {})["resource/x-bb-file"] || {}).file;

    if (file) {
      // A normal uploaded file.
      const name = withExtension(file.fileName || title, file.mimeType);
      if (isPiece(name) && fullUrl(file.permanentUrl)) {
        loosePieces.push({ name: name, url: fullUrl(file.permanentUrl) });
      } else if (file.permanentUrl) {
        addFile(name, fullUrl(file.permanentUrl), file.fileSize || null, file.mimeType || "");
      } else {
        // Toledo gave no download address. This happens when the professor has
        // locked the file ("Content isn't available" on Toledo).
        // We list it, so you know it exists.
        out.skipped.push({ folders: folders, title: name, type: "file is not available yet (locked on Toledo)" });
      }
    } else if (handler === "resource/x-bb-document") {
      // A document with files, videos and links inside its text.
      const html = (item.body || {}).rawText || "";
      const found = await readDocument(html);
      if (found.pieces.length > 0) {
        addPage(title, html, found.pieces, found.text);
      }
      for (const f of found.files) {
        addFile(f.name, f.url, null, f.mimeType);
      }
      for (const v of found.videos) {
        out.videos.push({ folders: folders, title: v.title, url: v.url });
      }
      for (const l of found.links) {
        addLink(l.title, l.url);
      }
    } else if (handler.includes("folder") || handler.includes("lesson")) {
      // A folder or learning module: go inside.
      const deeper = folders.concat([title]);
      onFolder(deeper.join("/"));
      try {
        await walk(courseId, item.id, deeper, out, onFolder, signal);
      } catch (error) {
        if (signal.aborted || error instanceof LoginError) {
          throw error;
        }
        // One folder that does not open is no reason to give up on the whole course.
        out.problems.push({ folders: deeper, error: error.message });
      }
    } else if (handler === "resource/x-bb-externallink" && externalUrl(item)) {
      addLink(title, externalUrl(item));
    } else {
      // Tests, assignments, surveys and so on. We only list them.
      out.skipped.push({ folders: folders, title: title, type: describeType(handler) });
    }
  }
  if (loosePieces.length > 0) {
    addPage("untitled", "", loosePieces, "");
  }
}

// Turns a text into a short number. Another text almost always gives another number.
function shortCode(text) {
  let code = 0;
  for (let i = 0; i < text.length; i++) {
    code = (code * 31 + text.charCodeAt(i)) | 0; // "| 0" keeps it a normal whole number
  }
  return String(code);
}

// Turns Toledo's name for a type of item into something readable.
function describeType(handler) {
  const known = {
    "resource/x-bb-asmt-test-link": "test or assignment",
    "resource/x-bb-asmt-survey-link": "survey",
    "resource/x-bb-assignment": "assignment",
    "resource/x-bb-blti-link": "tool inside Toledo",
    "resource/x-bb-externallink": "link to another website (Toledo gave no address)",
  };
  return known[handler] || handler.replace("resource/x-bb-", "") || "unknown type of item";
}

// The same thing can be linked twice in one folder. Keep only the first one.
function withoutDoubles(items) {
  const seen = new Set();
  return items.filter(function (item) {
    const key = item.folders.join("/") + "\n" + item.url;
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

// Asks Toledo for the name of the course.
// Python version: course_title()
async function getCourseName(courseId, signal) {
  const data = await getJson("/learn/api/v1/courses/" + courseId, signal);
  return data.name || courseId;
}

// Scans a whole course. This is the function background.js calls.
// "onFolder" is called with the folder path each time we enter a folder,
// so the popup can show where the scan is.
async function scanCourse(courseId, onFolder, signal) {
  const out = { files: [], linkedFiles: [], videos: [], links: [], skipped: [], problems: [] };
  await walk(courseId, "ROOT", [], out, onFolder, signal);
  return {
    // Files from other websites come last. So when two files have the same name,
    // the one from Toledo keeps it.
    files: withoutDoubles(out.files.concat(out.linkedFiles)),
    videos: out.videos,
    links: withoutDoubles(out.links),
    skipped: out.skipped,
    problems: out.problems, // folders that could not be opened
  };
}
