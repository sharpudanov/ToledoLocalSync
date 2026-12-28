// background.js: the part that does the long work.
// The popup is destroyed every time it closes. This script keeps running
// as long as Firefox is open, so a download continues when the popup is closed.
// It can use the functions of names.js, scan.js and links.js, because
// manifest.json loads those files first.

const PARALLEL = 3;  // how many files download at the same time. Keep this low, to be polite to Toledo.
const ATTEMPTS = 3;  // how often we try one file before we call it failed
const STALL_SECONDS = 120; // a download that receives nothing for this long is started again
const LIST_NAME = "Links and skipped items.html";

// Files with these endings are video files. They are big, so they are
// skipped unless you tick the checkbox in the popup.
const VIDEO_EXTENSIONS = [".mp4", ".mov", ".m4v", ".mkv", ".avi", ".wmv", ".webm"];

// Files bigger than this are not downloaded. Toledo gives sizes in bytes.
// One MB is about a million bytes, so this is 50 MB.
const MAX_FILE_SIZE = 50 * 1000 * 1000;

// The reasons why a file can be left out.
const REASON_VIDEO = "video file";
const REASON_LARGE = "larger than 50 MB";
const REASON_LINK_ONLY = "the other website did not give us the file";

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
// "number" goes up by one for every job, so the popup can see that there was a new one.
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
    listId: null,      // Firefox's number for the links page, used by "Open folder"
  };
}

// ---------- what we remember between runs ----------

// Firefox keeps this for us in browser.storage.local:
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
    number: job.number + 1,
    running: true,
    runs: courses.map(newRun),
    abort: new AbortController(), // the Cancel button uses this to stop everything
  };
  showBadge();
  const signal = job.abort.signal;

  for (const run of job.runs) {
    try {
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
  job.running = false;
  showBadge();
}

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
  addPaths(result);

  // Take video files and very large files off the download list.
  // We keep them in a separate list, so the links page can mention them.
  const all = result.files;
  result.files = [];
  result.notDownloaded = [];
  for (const file of all) {
    file.reason = skipReason(file, includeVideos);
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

// Writes the full list to the console.
// Every item is its own line, because Firefox cuts off one very long text.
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
// Key: the download number Firefox gives us. Value: what to call when it ends.
const waiting = new Map();

// Tells whoever waits for this download that it is finished or has failed.
function settle(id, stateName, errorText) {
  const waiter = waiting.get(id);
  if (!waiter) {
    return;
  }
  if (stateName === "complete") {
    waiting.delete(id);
    waiter.resolve();
  } else if (stateName === "interrupted") {
    waiting.delete(id);
    waiter.reject(new Error(errorText || "the download was interrupted"));
  }
}

// Firefox calls this every time something changes about a download.
browser.downloads.onChanged.addListener(function (change) {
  if (change.state) {
    settle(change.id, change.state.current, change.error && change.error.current);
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
      settle(id, "interrupted", "no data received for " + STALL_SECONDS + " seconds");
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

// An extension may not look at your disk. But Firefox itself looks when a
// download starts: if the file is already there, it does not replace it.
// It picks a new name with a number, for example "notes(1).pdf".
// This function tells us if that happened, by comparing the name Firefox
// picked with the name we asked for.
function isSecondCopy(actualPath, wantedPath) {
  const actual = lastPart(actualPath);
  const wanted = lastPart(wantedPath).replace(/%/g, "_"); // Firefox writes "%" as "_"
  // Take the last "(number)" out of the name Firefox picked.
  const withoutNumber = actual.replace(/\(\d+\)(?=[^()]*$)/, "");
  return actual !== wanted && withoutNumber === wanted;
}

// Stops a download, removes what it saved, and takes it out of Firefox's download list.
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

// If Firefox was closed in the middle of an earlier run, unfinished downloads
// stay behind: an empty file on disk and an entry in the download list.
// The empty file would look like "already there". So we clean those up first.
async function removeLeftovers(base) {
  const marker = "/" + base.replace(/%/g, "_") + "/";
  const items = await browser.downloads.search({ state: "interrupted" });
  for (const item of items) {
    if (item.filename.replace(/\\/g, "/").includes(marker)) {
      await discard(item.id);
    }
  }
}

// When your login has expired, Toledo sends its login page instead of the file.
// Firefox happily saves that page as "notes.pdf". This function notices it.
function isWrongPage(item, path) {
  return Boolean(item) && String(item.mime || "").startsWith("text/html") &&
         !WEB_EXTENSIONS.includes(extensionOf(path).toLowerCase());
}

class WrongPageError extends Error {}

// Downloads one address to one path and waits until it is completely saved.
// Firefox's own download manager does the work, with your Toledo login.
// "ifExists" says what to do if the file is already on disk:
//   "skip"      = do not touch it, and do not download anything.
//   "number"    = keep it, and save the new one as "notes(1).pdf".
//   "overwrite" = replace it.
// Returns { outcome, id }. The outcome is "new", or "exists" if it was skipped.
async function downloadFile(url, path, ifExists, signal) {
  signal.throwIfAborted();
  const id = await browser.downloads.download({
    url: url,
    filename: path,   // a path inside your Downloads folder
    saveAs: false,    // do not open a "Save as" window
    conflictAction: ifExists === "overwrite" ? "overwrite" : "uniquify",
  });

  const finished = new Promise(function (resolve, reject) {
    waiting.set(id, { resolve: resolve, reject: reject });
  });
  // An error can come before we get to "await finished" below. This line tells
  // Firefox that we will still look at it.
  finished.catch(function () {});

  function onCancel() {
    settle(id, "interrupted", "cancelled");
  }
  signal.addEventListener("abort", onCancel);
  const stopWatching = watchForStall(id);

  try {
    // Ask Firefox what it made of this download.
    const item = await findDownload(id);

    // Did Firefox pick a new name? Then the file is already on disk. Stop and skip.
    if (item && ifExists === "skip" && isSecondCopy(item.filename, path)) {
      await discard(id);
      return { outcome: "exists", id: null };
    }

    // A very small file can be finished before we started waiting. Check once.
    if (item) {
      settle(id, item.state, item.error);
    }
    if (signal.aborted) {
      onCancel();
    }
    await finished;

    if (isWrongPage(await findDownload(id), path)) {
      throw new WrongPageError("got a web page instead of the file");
    }
    return { outcome: "new", id: id };
  } catch (error) {
    await discard(id); // remove the unfinished or wrong file, so a next try starts clean
    throw error;
  } finally {
    waiting.delete(id);
    stopWatching();
    signal.removeEventListener("abort", onCancel);
  }
}

// Tries one file up to ATTEMPTS times. Returns the same as downloadFile().
// Python version: download()
async function downloadWithRetries(file, path, ifExists, signal) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await downloadFile(file.url, path, ifExists, signal);
    } catch (error) {
      if (signal.aborted) {
        throw error;
      }
      console.warn("Attempt " + attempt + " failed for " + path + ": " + error.message);
      const useless =
        error instanceof WrongPageError ||         // the next try gives the same page
        error.message === "USER_CANCELED";         // you cancelled it yourself
      if (useless || attempt === ATTEMPTS) {
        throw error;
      }
    }
  }
}

// Saves one file, and writes the outcome in the notes.
async function syncFile(run, memory, file, signal) {
  const now = fingerprint(file);
  const before = memory[file.path];

  const first = await downloadWithRetries(file, file.path, "skip", signal);
  if (first.outcome === "new") {
    run.newFiles.push(file.path);
  } else if (before && isChanged(before, now)) {
    // You have this file, but the professor replaced it since. We save the new version
    // next to the old one, because you may have written notes in yours.
    const path = updatedPath(file.path, new Date());
    await downloadWithRetries(file, path, "number", signal);
    run.updatedFiles.push(path);
  } else {
    run.alreadyCount++;
  }
  memory[file.path] = now;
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
        if (file.linked) {
          // A document on another website. The links page still has the link.
          file.reason = REASON_LINK_ONLY;
          run.result.notDownloaded.push(file);
          run.result.files.splice(run.result.files.indexOf(file), 1);
          continue;
        }
        if (error instanceof WrongPageError) {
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
        run.failed.push({ path: file.path, error: error.message });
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

// Saves the page with links, videos and skipped items in the course folder.
// An extension cannot write a file directly. So we put the text in memory
// (a "Blob"), get a temporary address for it, and let Firefox download that.
async function writeLinksPage(run, signal) {
  const page = makeLinksPage(run.result, courseUrl(run.course), new Date());
  if (!page) {
    return;
  }
  const path = run.result.base + "/" + LIST_NAME;
  const address = URL.createObjectURL(new Blob([page], { type: "text/html;charset=utf-8" }));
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
    URL.revokeObjectURL(address); // free the memory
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
  browser.browserAction.setBadgeBackgroundColor({ color: color });
  browser.browserAction.setBadgeText({ text: text });
}

// ---------- talking to the popup ----------

// A short version of the notes for the popup. It has the counts, not the full lists.
function summary() {
  return {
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
        linkCount: result ? result.links.length + result.videos.length : 0,
        skippedCount: result ? result.skipped.length : 0,
        problemCount: result ? result.problems.length : 0,
      };
    }),
  };
}

// The popup talks to this script by sending messages.
// Whatever we return here is the answer the popup gets.
browser.runtime.onMessage.addListener(async function (message) {
  if (message.type === "start" && !job.running) {
    // Start the job. We do not wait for it to finish.
    runJob(message.courses, message.includeVideos);
  }
  if (message.type === "cancel" && job.running) {
    job.abort.abort();
  }
  if (message.type === "opened" && !job.running) {
    // You have seen the result, so the text on the button can go.
    browser.browserAction.setBadgeText({ text: "" });
  }
  if (message.type === "forgetCourse" && !job.running) {
    await forgetCourse(message.courseId);
  }
  return summary();
});
