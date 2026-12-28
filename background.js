// background.js: the part that does the long work.
// The popup is destroyed every time it closes. This script keeps running
// until the work is done, so a download continues when the popup is closed.
// It can use the functions of names.js, scan.js and links.js. Firefox loads those
// files first because manifest.json says so. In Edge we load them here.
if (typeof importScripts === "function") {
  importScripts("browser.js", "names.js", "scan.js", "links.js");
}

const PARALLEL = 3;  // how many files download at the same time. Keep this low, to be polite to Toledo.
const ATTEMPTS = 3;  // how often we try one file before we call it failed
const EDGE_STOPS = 8;  // how often we start one file again when Edge stops it by itself
const STALL_SECONDS = 120; // a download that receives nothing for this long is started again
const LIST_NAME = "Links and skipped items.html";

// Edge allows 243 characters for a whole path, with "C:\\Users\\..." included. We stay 5 below
// that. Edge needs that room for the "(1)" that tells us that a file is already there. Without
// room it cuts the name, or it opens a window that asks you where to save the file.
const EDGE_PATH_LENGTH = 238;
const FIREFOX_PATH_LENGTH = 250;

// Files with these endings are video files. They are big, so they are
// skipped unless you tick the checkbox in the popup.
const VIDEO_EXTENSIONS = [".mp4", ".mov", ".m4v", ".mkv", ".avi", ".wmv", ".webm"];

// Files bigger than this are not downloaded. Toledo gives sizes in bytes.
// One MB is about a million bytes, so this is 50 MB.
const MAX_FILE_SIZE = 50 * 1000 * 1000;

// Edge can show these files in Microsoft's online viewer (see saveFile).
const OFFICE_EXTENSIONS = [".doc", ".docx", ".docm", ".dotx", ".xls", ".xlsx", ".xlsm", ".xlsb",
  ".ppt", ".pptx", ".pptm", ".pps", ".ppsx", ".potx"];

// The reasons why a file can be left out.
const REASON_VIDEO = "video file";
const REASON_LARGE = "larger than 50 MB";
const REASON_LINK_ONLY = "the other website did not give us the file";
const REASON_BLOCKED = "your browser wants you to confirm this type of file";

// Files with these endings really are web pages (see isWrongPage).
const WEB_EXTENSIONS = [".html", ".htm", ".xhtml", ".shtml", ".php", ".asp", ".aspx", ".jsp"];

// Is this a video file? "Lesson 2.MP4" gives true, "slides.pdf" gives false.
function isVideoFile(file) {
  return VIDEO_EXTENSIONS.includes(extensionOf(file.name).toLowerCase()) ||
         file.mimeType.startsWith("video/");
}

// Why should this file not be downloaded? Returns "" if it should be downloaded.
// "includeVideos" is the checkbox in the popup.
function skipReason(file, includeVideos) {
  if (isVideoFile(file)) {
    // Videos have their own rule. With the checkbox on, they are
    // downloaded even when they are large.
    return includeVideos ? "" : REASON_VIDEO;
  }
  // If Toledo did not tell us the size, we download the file.
  if (file.size > MAX_FILE_SIZE) {
    return REASON_LARGE;
  }
  return "";
}

// ---------- the notes about what we are doing ----------

// One "job" is one click on a button. It has one course, or all your courses.
// The popup asks for these notes twice per second.
// "number" is different for every job, so the popup can see that there was a new one.
let job = { number: 0, running: false, runs: [], abort: null };

// The notes about one course inside a job.
function newRun(course) {
  return {
    status: "waiting", // "waiting", "scanning", "downloading", "done", "cancelled" or "error"
    course: course,    // { id, kind, name }
    progress: "",      // the folder the scan is in
    error: "",
    result: null,      // what scanCourse() found
    done: 0,           // how many files are finished (new, updated, already there, or failed)
    newFiles: [],      // paths of the files that were saved in this run
    updatedFiles: [],  // paths of newer versions of files you already had
    alreadyCount: 0,   // how many files were skipped because they are already on disk
    failed: [],        // { path, error } for every file that failed
    listId: null,      // the browser's number for the links page, used by "Open folder"
  };
}

// ---------- what we remember between runs ----------

// The browser keeps this for us in browser.storage.local:
//   courses:           { "_180428_1": { id, kind, name, folder, lastSync } }
//   "files:_180428_1": { "<path>": { version, size } }
// There is no login or other secret in it.

async function loadCourses() {
  return (await browser.storage.local.get({ courses: {} })).courses;
}

async function saveCourse(course) {
  const courses = await loadCourses();
  courses[course.id] = course;
  await browser.storage.local.set({ courses: courses });
}

async function forgetCourse(courseId) {
  const courses = await loadCourses();
  delete courses[courseId];
  await browser.storage.local.set({ courses: courses });
  await browser.storage.local.remove("files:" + courseId);
}

// The name of the folder for this course. Once chosen, it stays the same, also when
// the professor renames the course. Otherwise you would get everything twice.
function folderFor(course, courses) {
  if (courses[course.id] && courses[course.id].folder) {
    return courses[course.id].folder;
  }
  const folder = "ToledoLocalSync/" + cleanName(course.name);
  const taken = Object.values(courses).some(function (other) {
    return other.id !== course.id && (other.folder || "").toLowerCase() === folder.toLowerCase();
  });
  // Another course has exactly the same name, for example last year's.
  return taken ? folder + " " + course.id : folder;
}

// What we remember of a file, to notice later that the professor replaced it.
// Toledo gives every upload its own number: ".../xid-123456_1".
function fingerprint(file) {
  if (file.version) {
    return { version: file.version, size: null }; // a page made of blocks
  }
  const match = file.url.match(/\/[^?]*?[xr]id-(\d+_\d+)/);
  return { version: match ? match[1] : null, size: file.size };
}

// Is this a different file than the one we saved before?
// The size is the best sign. We only look at the number if there is no size.
function isChanged(before, now) {
  if (before.size && now.size) {
    return before.size !== now.size;
  }
  return Boolean(before.version && now.version && before.version !== now.version);
}

// ---------- the job ----------

// Does all courses of a job, one after another.
// "includeVideos" is the checkbox in the popup: true = also download video files.
async function runJob(courses, includeVideos) {
  job = {
    number: Date.now(),
    running: true,
    runs: courses.map(newRun),
    abort: new AbortController(), // the Cancel button uses this to stop everything
  };
  savedPaths = new Set();
  showBadge();
  const ready = prepareBrowser();
  const signal = job.abort.signal;

  for (const run of job.runs) {
    try {
      await ready;
      await syncCourse(run, includeVideos, signal);
      run.status = "done";
    } catch (error) {
      if (signal.aborted) {
        run.status = "cancelled";
        break;
      }
      console.error(error);
      run.status = "error";
      run.error = error.message;
      if (error instanceof LoginError) {
        break; // the other courses would fail for the same reason
      }
    }
  }
  await releaseBrowser();
  job.running = false;
  showBadge();
  // The browser may stop this script when it has nothing to do, and then "job" is gone.
  // So we keep the result for the popup, until the browser closes.
  await browser.storage.session.set({ lastResult: summary() });
}

// ---------- getting the browser ready ----------

// A browser stops a background script that seems to do nothing for 30 seconds.
// Waiting for a big download looks like nothing. Asking the browser something small
// now and then shows that we are still busy.
const AWAKE_INTERVAL = 20000;
let awakeTimer = null;

// Runs before a job.
async function prepareBrowser() {
  awakeTimer = setInterval(() => browser.runtime.getPlatformInfo(), AWAKE_INTERVAL);
  await showDownloadList(false);
  if (browser.offscreen) {
    // Only in Edge: open the invisible helper page (see helper.js).
    await browser.offscreen.closeDocument().catch(function () {}); // from a job that was cut off
    await browser.offscreen.createDocument({
      url: "helper.html",
      reasons: ["DOM_PARSER", "BLOBS"],
      justification: "Read the documents of a course, and make the pages that we save.",
    });
  }
}

// Runs after a job.
async function releaseBrowser() {
  clearInterval(awakeTimer);
  await showDownloadList(true);
  if (browser.offscreen) {
    await browser.offscreen.closeDocument().catch(function () {});
  }
}

// Edge opens its list of downloads for every new file. With hundreds of files that is
// very annoying, so we ask Edge not to do that during a job. Firefox has no such setting.
async function showDownloadList(enabled) {
  if (browser.downloads.setUiOptions) {
    await browser.downloads.setUiOptions({ enabled: enabled }).catch(function () {});
  }
}
showDownloadList(true); // in case an earlier job was cut off

// The whole job for one course: scan, download all files, write the links page.
async function syncCourse(run, includeVideos, signal) {
  const course = run.course;
  const courses = await loadCourses();

  run.status = "scanning";
  course.name = await getCourseName(course.id, signal);
  const result = await scanCourse(course.id, function (folderPath) {
    run.progress = folderPath;
  }, signal);
  result.courseName = course.name;
  result.base = folderFor(course, courses);
  result.maxLength = await findMaxLength(signal);
  addPaths(result);

  // Take video files and very large files off the download list.
  // We keep them in a separate list, so the links page can mention them.
  const all = result.files;
  result.files = [];
  result.notDownloaded = [];
  for (const file of all) {
    file.reason = skipReason(file, includeVideos);
    file.courseAddress = courseUrl(course);
    (file.reason ? result.notDownloaded : result.files).push(file);
  }
  run.result = result;
  logResult(course, result);

  run.status = "downloading";
  await removeLeftovers(result.base);

  const memoryKey = "files:" + course.id;
  const memory = (await browser.storage.local.get({ [memoryKey]: {} }))[memoryKey];
  try {
    await downloadAll(run, memory, signal);
  } finally {
    // Also after Cancel or an error: remember the files that did succeed.
    await browser.storage.local.set({ [memoryKey]: memory });
  }

  await writeLinksPage(run, signal);
  await saveCourse({
    id: course.id, kind: course.kind, name: course.name, folder: result.base, lastSync: Date.now(),
  });
  console.log("Done. " + run.newFiles.length + " new, " + run.updatedFiles.length + " updated, " +
              run.alreadyCount + " already there, " + run.failed.length + " failed.");
}

// How long can the part of a path after "Downloads\" be? That depends on where your
// Downloads folder is. An extension cannot ask that, but it can see where a download would go.
// Returns null if the normal length of names.js fits.
async function findMaxLength(signal) {
  const nothing = await makeAddress("-", "application/octet-stream");
  try {
    const { fullPath } = await downloadFile(nothing, "ToledoLocalSync/look.pdf", "only look", signal);
    const downloadsFolder = fullPath.length - lastPart(fullPath).length - "ToledoLocalSync/".length;
    const room = (browser.offscreen ? EDGE_PATH_LENGTH : FIREFOX_PATH_LENGTH) - downloadsFolder;
    return room < MAX_PATH_LENGTH ? room : null;
  } finally {
    forgetAddress(nothing);
  }
}

// Writes the full list to the console.
// Every item is its own line, because browsers cut off one very long text.
// console.group() makes a block with a title that you can fold open and closed.
function logResult(course, result) {
  function logList(title, items, describe) {
    console.group(title + " (" + items.length + ")");
    for (const item of items) {
      console.log(item.folders.concat(describe(item)).join(" | "));
    }
    console.groupEnd();
  }
  console.log("Scan of " + course.name + " (" + course.id + ")");
  logList("FILES", result.files, (f) => [f.name]);
  logList("LINKS", result.links, (l) => [l.title, l.url]);
  logList("VIDEOS", result.videos, (v) => [v.title, v.url]);
  logList("FILES NOT DOWNLOADED", result.notDownloaded, (f) => [f.name, f.reason]);
  logList("SKIPPED", result.skipped, (s) => [s.title, s.type]);
  logList("FOLDERS THAT DID NOT OPEN", result.problems, (p) => [p.error]);
}

// ---------- downloading ----------

// Downloads that are running, and who is waiting for them.
// Key: the download number the browser gives us.
// Value: { path, ifExists, resolve, reject }, see downloadFile().
const waiting = new Map();

// The file is something that the browser does not save without asking you.
class BlockedError extends Error {}

// Edge judges every download. With these answers it just continues.
const FINE = ["safe", "accepted", "allowlistedByPolicy", "asyncScanning", "asyncLocalPasswordScanning", "deepScannedSafe"];

// Looks how a download is doing, and tells whoever waits for it when there is news.
async function inspect(id) {
  const item = await findDownload(id);
  const waiter = waiting.get(id);
  if (!waiter) {
    return;
  }
  if (!item) {
    waiter.reject(new Error("the download was removed"));
  } else if (item.state === "interrupted") {
    waiter.reject(new Error(item.error || "the download was interrupted"));
  } else if (!item.filename) {
    // Edge has not chosen the name yet. It will tell us when it has.
  } else if (waiter.ifExists === "only look") {
    waiter.resolve(isAlreadyThere(item.filename, waiter.path) ? "exists" : "absent");
  } else if (waiter.ifExists === "skip" && isAlreadyThere(item.filename, waiter.path)) {
    waiter.resolve("exists");
  } else if (item.danger && !FINE.includes(item.danger)) {
    // Edge waits until you say that you trust the file. That is your choice, not ours.
    waiter.reject(new BlockedError(REASON_BLOCKED));
  } else {
    savedPaths.add(item.filename.toLowerCase());
    if (item.state === "complete") {
      waiter.resolve("new");
    }
  }
}

// The browser calls this every time something changes about a download.
browser.downloads.onChanged.addListener(function (change) {
  if (waiting.has(change.id)) {
    inspect(change.id);
  }
});

async function findDownload(id) {
  return (await browser.downloads.search({ id: id }))[0];
}

// Sometimes a connection hangs: no error, but no data either. Without this check
// we would wait forever. Returns a function that stops the checking.
function watchForStall(id) {
  let lastBytes = -1;
  let lastProgress = Date.now();
  const timer = setInterval(async function () {
    const item = await findDownload(id);
    if (!item || item.paused || item.bytesReceived !== lastBytes) {
      lastBytes = item ? item.bytesReceived : -1;
      lastProgress = Date.now();
    } else if (Date.now() - lastProgress > STALL_SECONDS * 1000) {
      waiting.get(id)?.reject(new Error("no data received for " + STALL_SECONDS + " seconds"));
    }
  }, STALL_SECONDS * 100);
  return function () {
    clearInterval(timer);
  };
}

// The last part of a path: "a/b/notes.pdf" and "C:\a\b\notes.pdf" both give "notes.pdf".
function lastPart(path) {
  return path.replace(/\\/g, "/").split("/").pop();
}

// An extension may not look at your disk. But the browser itself looks when a
// download starts: if the file is already there, it does not replace it.
// It picks a new name with a number: "notes(1).pdf" in Firefox, "notes (1).pdf" in Edge.
// This function tells us if that happened, by comparing the name the browser
// picked with the name we asked for. It returns the name of the file that was already
// there, or "" if this is not a second copy.
//
// Edge can also change the ending. If Toledo says that "script.m" is plain text, Edge calls
// it "script.txt", and we cannot stop that. So we accept another ending too.
function firstCopyOf(actualPath, wantedPath) {
  const actual = lastPart(actualPath);
  const wanted = lastPart(wantedPath);
  const ending = splitName(actual)[1];
  const sameEnding = wanted.endsWith(ending) ? wanted : splitName(wanted)[0] + ending;
  if (actual === sameEnding) {
    return "";
  }
  // Take the last "(number)" out of the name the browser picked.
  const withoutNumber = [
    actual.replace(/\(\d+\)(?=[^()]*$)/, ""),
    actual.replace(/ \(\d+\)(?=[^()]*$)/, ""),
  ];
  return withoutNumber.includes(sameEnding) ? sameEnding : "";
}

// Full paths of the files that this job saved or is saving, in lower case.
let savedPaths = new Set();

// Is the file already on disk from an earlier time?
function isAlreadyThere(actualPath, wantedPath) {
  const first = firstCopyOf(actualPath, wantedPath);
  if (!first) {
    return false;
  }
  // If this job saved that first copy a moment ago, it is another file. That happens in Edge
  // when a folder has both "script.m" and "script.txt". Then we do want this one as well.
  const folder = actualPath.slice(0, actualPath.length - lastPart(actualPath).length);
  return !savedPaths.has((folder + first).toLowerCase());
}

// Stops a download, removes what it saved, and takes it out of the browser's download list.
// "id" is always a download that we started ourselves, so this never touches a
// file that was already on your disk.
async function discard(id) {
  try {
    // For a download that is not finished, this also removes the unfinished file.
    await browser.downloads.cancel(id);
  } catch (error) {
    // It was already finished.
  }
  try {
    const item = await findDownload(id);
    if (item && item.state === "complete") {
      await browser.downloads.removeFile(id);
    }
  } catch (error) {
    // The file is already gone.
  }
  try {
    await browser.downloads.erase({ id: id });
  } catch (error) {
    // It is not in the list anymore.
  }
}

// If the browser was closed in the middle of an earlier run, unfinished downloads
// stay behind: an empty file on disk and an entry in the download list.
// The empty file would look like "already there". So we clean those up first.
async function removeLeftovers(base) {
  const marker = "/" + base + "/";
  const items = await browser.downloads.search({ state: "interrupted" });
  for (const item of items) {
    if (item.filename.replace(/\\/g, "/").includes(marker)) {
      await discard(item.id);
    }
  }
}

// When your login has expired, Toledo sends its login page instead of the file.
// The browser happily saves that page as "notes.pdf". This function notices it.
function isWrongPage(item, path) {
  return Boolean(item) && String(item.mime || "").startsWith("text/html") &&
         !WEB_EXTENSIONS.includes(extensionOf(path).toLowerCase());
}

class WrongPageError extends Error {}

// Downloads one address to one path and waits until it is completely saved.
// The browser's own download manager does the work, with your Toledo login.
// "ifExists" says what to do if the file is already on disk:
//   "skip"      = do not touch it, and do not download anything.
//   "number"    = keep it, and save the new one with a number in its name.
//   "overwrite" = replace it.
//   "only look" = save nothing at all. We only want to know if the file is there.
// Returns { outcome, id, path }. The outcome is "new", or "exists" if it was skipped.
// After "only look" it is "exists" or "absent", and "fullPath" is where the file would go.
// "path" is where it was really saved, because the browser can change the name a bit.
async function downloadFile(url, path, ifExists, signal) {
  signal.throwIfAborted();
  const id = await browser.downloads.download({
    url: url,
    filename: path,   // a path inside your Downloads folder
    saveAs: false,    // do not open a "Save as" window
    conflictAction: ifExists === "overwrite" ? "overwrite" : "uniquify",
  });

  const start = Date.now();
  const finished = new Promise(function (resolve, reject) {
    waiting.set(id, { path: path, ifExists: ifExists, resolve: resolve, reject: reject });
  });
  function onCancel() {
    waiting.get(id)?.reject(new Error("cancelled"));
  }
  signal.addEventListener("abort", onCancel);
  const stopWatching = watchForStall(id);

  try {
    if (signal.aborted) {
      onCancel();
    }
    // A very small file can be finished before we started waiting. So look once now.
    inspect(id);
    const outcome = await finished;
    if (outcome !== "new") {
      const fullPath = (await findDownload(id))?.filename || "";
      await discard(id); // stop the second copy
      return { outcome: outcome, id: null, path: path, fullPath: fullPath };
    }
    const item = await findDownload(id);
    if (isWrongPage(item, path)) {
      throw new WrongPageError("got a web page instead of the file");
    }
    return { outcome: "new", id: id, path: path.slice(0, path.lastIndexOf("/") + 1) + lastPart(item.filename) };
  } catch (error) {
    error.waited = Date.now() - start;
    await discard(id); // remove the unfinished or wrong file, so a next try starts clean
    throw error;
  } finally {
    waiting.delete(id);
    stopWatching();
    signal.removeEventListener("abort", onCancel);
  }
}

// Asks the invisible helper page to do something, and stops waiting after Cancel.
function askHelper(message, signal) {
  const cancelled = new Promise(function (resolve, reject) {
    signal.addEventListener("abort", () => reject(new Error("cancelled")), { once: true });
  });
  return Promise.race([browser.runtime.sendMessage(message), cancelled]);
}

// Saves something that is not simply an address on Toledo.
// "getContent" gets or makes it, and returns { address } with a temporary address inside the
// browser, or { error }. Returns the same as downloadFile().
async function saveContent(getContent, path, ifExists, signal) {
  if (ifExists === "skip") {
    // First look if the file is there, so we do not get everything again at each sync.
    const nothing = await makeAddress("-", "application/octet-stream");
    const look = await downloadFile(nothing, path, "only look", signal);
    forgetAddress(nothing);
    if (look.outcome === "exists") {
      return look;
    }
  }
  const answer = await getContent();
  if (answer.isWebPage) {
    throw new WrongPageError("got a web page instead of the file");
  }
  if (answer.error) {
    throw new Error(answer.error);
  }
  try {
    return await downloadFile(answer.address, path, ifExists, signal);
  } finally {
    forgetAddress(answer.address);
  }
}

// Makes one page out of the blocks of a document (see pages.js). Returns { address } or { error }.
function getPage(file, courseAddress, signal) {
  const request = { title: file.title, html: file.html, pieces: file.pieces, courseUrl: courseAddress };
  return browser.offscreen
    ? askHelper({ type: "helper: make page", request: request }, signal)
    : makePageAddress(request, signal);
}

// Saves a file in the way that it needs. Returns the same as downloadFile().
function saveFile(file, path, ifExists, signal) {
  if (file.pieces) {
    return saveContent(() => getPage(file, file.courseAddress, signal), path, ifExists, signal);
  }
  // Only in Edge: Word, Excel and PowerPoint files. With a normal download, Edge can decide to
  // open them in Microsoft's online viewer. Then nothing is saved, and the address of your file
  // goes to Microsoft. So we get the file ourselves. The viewer cannot open a temporary address.
  if (browser.offscreen && OFFICE_EXTENSIONS.includes(extensionOf(path).toLowerCase())) {
    return saveContent(() => askHelper({ type: "helper: fetch file", url: file.url }, signal), path, ifExists, signal);
  }
  return downloadFile(file.url, path, ifExists, signal);
}

// Tries one file up to ATTEMPTS times. Returns the same as downloadFile().
// Python version: download()
async function downloadWithRetries(file, path, ifExists, signal) {
  let attempt = 1;
  let edgeStops = 0;
  while (true) {
    try {
      return await saveFile(file, path, ifExists, signal);
    } catch (error) {
      if (signal.aborted) {
        throw error;
      }
      console.warn("Attempt " + attempt + " failed for " + path + ": " + error.message);

      const cancelled = error.message === "USER_CANCELED";
      if (cancelled && error.waited < 2000 && browser.downloads.setUiOptions && edgeStops < EDGE_STOPS) {
        // Edge sometimes stops a new download by itself, when we have just cancelled another
        // one. It says that you did it, but you cannot be that fast.
        // So this does not count as an attempt.
        edgeStops++;
        await wait(200 * edgeStops);
        continue;
      }
      const useless =
        error instanceof WrongPageError ||         // the next try gives the same page
        error instanceof BlockedError ||           // the browser will not change its mind
        cancelled;                                 // you cancelled it yourself
      if (useless || attempt === ATTEMPTS) {
        throw error;
      }
      await wait(500 * attempt);
      attempt++;
    }
  }
}

// Saves one file, and writes the outcome in the notes.
async function syncFile(run, memory, file, signal) {
  const now = fingerprint(file);
  const before = memory[file.path];

  const first = await downloadWithRetries(file, file.path, "skip", signal);
  if (first.outcome === "new") {
    run.newFiles.push(first.path);
  } else if (before && isChanged(before, now)) {
    // You have this file, but the professor replaced it since. We save the new version
    // next to the old one, because you may have written notes in yours.
    const path = updatedPath(file.path, new Date(), run.result.maxLength || undefined);
    run.updatedFiles.push((await downloadWithRetries(file, path, "number", signal)).path);
  } else {
    run.alreadyCount++;
  }
  memory[file.path] = now;
}

// We could not make a page out of the blocks of a document. Then you get the blocks themselves.
async function syncPieces(run, memory, file, signal) {
  const folder = file.path.slice(0, file.path.lastIndexOf("/"));
  for (const piece of file.pieces) {
    const path = buildPath(folder, ...splitName(cleanFileName(piece.name)), run.result.maxLength || undefined);
    const block = { name: piece.name, url: piece.url, size: null, mimeType: "text/html", path: path };
    try {
      await syncFile(run, memory, block, signal);
    } catch (error) {
      signal.throwIfAborted();
      run.failed.push({ path: block.path, error: error.message });
    }
  }
}

// Downloads all files, PARALLEL at a time.
// Think of 3 workers who share one to-do list. Each worker takes the next
// file from the list, downloads it, and comes back for another one.
async function downloadAll(run, memory, signal) {
  const files = run.result.files.slice();
  let next = 0; // position in the to-do list
  let stop = null; // an error that means: all workers must stop

  async function worker() {
    while (next < files.length && !stop && !signal.aborted) {
      const file = files[next];
      next++;
      try {
        await syncFile(run, memory, file, signal);
      } catch (error) {
        if (signal.aborted) {
          return;
        }
        if (file.linked || error instanceof BlockedError) {
          // Not a real failure: you can still get this file with the links page.
          file.reason = error instanceof BlockedError ? REASON_BLOCKED : REASON_LINK_ONLY;
          run.result.notDownloaded.push(file);
          run.result.files.splice(run.result.files.indexOf(file), 1);
          continue;
        }
        if (error instanceof WrongPageError || file.pieces) {
          // Probably your login expired. Ask Toledo something small to be sure.
          // If that is it, every other file would fail too, so we stop.
          try {
            await getJson("/learn/api/v1/courses/" + run.course.id, signal);
          } catch (loginError) {
            if (loginError instanceof LoginError) {
              stop = loginError;
              return;
            }
          }
        }
        console.error("FAILED " + file.path + ": " + error.message);
        if (file.pieces) {
          await syncPieces(run, memory, file, signal).catch(function () {}); // it only stops after Cancel
        } else {
          run.failed.push({ path: file.path, error: error.message });
        }
      }
      run.done++;
      showBadge();
    }
  }

  const workers = [];
  for (let i = 0; i < PARALLEL; i++) {
    workers.push(worker());
  }
  await Promise.all(workers);
  signal.throwIfAborted();
  if (stop) {
    throw stop;
  }
}

// The address of a course on Toledo. "kind" is "courses" or "organizations".
function courseUrl(course) {
  return HOST + "/ultra/" + course.kind + "/" + course.id + "/outline";
}

// An extension cannot write a file directly. So we put the text in memory
// (a "Blob"), get a temporary address for it, and let the browser download that.
// In Edge only the helper page can make such an address (see helper.js).
async function makeAddress(content, contentType) {
  if (URL.createObjectURL) {
    return URL.createObjectURL(new Blob([content], { type: contentType }));
  }
  return browser.runtime.sendMessage({ type: "helper: make address", content: content, contentType: contentType });
}

// Frees the memory again.
function forgetAddress(address) {
  if (URL.revokeObjectURL) {
    URL.revokeObjectURL(address);
  } else {
    browser.runtime.sendMessage({ type: "helper: forget address", address: address }).catch(function () {});
  }
}

// Saves the page with links, videos and skipped items in the course folder.
async function writeLinksPage(run, signal) {
  const page = makeLinksPage(run.result, courseUrl(run.course), new Date());
  if (!page) {
    return;
  }
  const path = run.result.base + "/" + LIST_NAME;
  const address = await makeAddress(page, "text/html;charset=utf-8");
  try {
    // This file is made fresh on every run, so replacing the old one is right.
    run.listId = (await downloadFile(address, path, "overwrite", signal)).id;
  } catch (error) {
    if (signal.aborted) {
      throw error;
    }
    console.error("FAILED " + path + ": " + error.message);
    run.failed.push({ path: path, error: error.message });
  } finally {
    forgetAddress(address);
  }
}

// ---------- the button in the toolbar ----------

// Shows a small text on the toolbar button, so you can follow along with the popup closed:
// a percentage while busy, "!" after a problem, or how many files are new.
function showBadge() {
  let text = "";
  let color = "#1d6fa5";
  if (job.running) {
    const run = job.runs.find((r) => r.status === "scanning" || r.status === "downloading");
    const total = run && run.result ? run.result.files.length : 0;
    text = total ? Math.floor(100 * run.done / total) + "%" : "...";
  } else {
    const fresh = job.runs.reduce((sum, r) => sum + r.newFiles.length + r.updatedFiles.length, 0);
    const trouble = job.runs.some((r) => r.status === "error" || r.failed.length > 0);
    if (trouble) {
      text = "!";
      color = "#b3261e";
    } else if (fresh > 0) {
      text = "+" + fresh;
      color = "#2e7d32";
    }
  }
  browser.action.setBadgeBackgroundColor({ color: color });
  browser.action.setBadgeText({ text: text });
}

// ---------- talking to the popup ----------

// A short version of the notes for the popup. It has the counts, not the full lists.
function summary() {
  return {
    version: CODE_VERSION, // see browser.js
    number: job.number,
    running: job.running,
    runs: job.runs.map(function (run) {
      const result = run.result;
      const left = result ? result.notDownloaded : [];
      return {
        status: run.status,
        courseId: run.course.id,
        courseName: run.course.name || run.course.id,
        progress: run.progress,
        error: run.error,
        folder: result ? result.base : "",
        listId: run.listId,
        fileCount: result ? result.files.length : 0,
        done: run.done,
        newFiles: run.newFiles,
        updatedFiles: run.updatedFiles,
        alreadyCount: run.alreadyCount,
        failed: run.failed,
        videoFileCount: left.filter((file) => file.reason === REASON_VIDEO).length,
        largeFileCount: left.filter((file) => file.reason === REASON_LARGE).length,
        blockedCount: left.filter((file) => file.reason === REASON_BLOCKED).length,
        linkCount: result ? result.links.length + result.videos.length : 0,
        skippedCount: result ? result.skipped.length : 0,
        problemCount: result ? result.problems.length : 0,
      };
    }),
  };
}

// Does what the popup asks, and returns the notes.
async function answer(message) {
  if (message.type === "start" && !job.running) {
    // Start the job. We do not wait for it to finish.
    runJob(message.courses, message.includeVideos);
  }
  if (message.type === "cancel" && job.running) {
    job.abort.abort();
  }
  if (message.type === "opened" && !job.running) {
    // You have seen the result, so the text on the button can go.
    browser.action.setBadgeText({ text: "" });
  }
  if (message.type === "forgetCourse" && !job.running) {
    await forgetCourse(message.courseId);
  }
  if (job.number === 0) {
    // This script was just started. Maybe there is a result from before.
    const { lastResult } = await browser.storage.session.get("lastResult");
    if (lastResult && job.number === 0) {
      return { ...lastResult, version: CODE_VERSION };
    }
  }
  return summary();
}

// The popup talks to this script by sending messages. The answer comes a bit later.
// "return true" tells the browser to wait for it.
browser.runtime.onMessage.addListener(function (message, sender, sendResponse) {
  answer(message).then(sendResponse);
  return true;
});
