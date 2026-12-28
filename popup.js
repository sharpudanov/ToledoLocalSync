// popup.js: the logic of the popup.
// This file runs again every time you open the popup,
// and it stops when the popup closes.
// It does no long work itself. It asks background.js to do it, and shows the result.

const TOLEDO_ORIGIN = "https://ultra.edu.kuleuven.cloud";

// The parts of popup.html that we change.
const statusLine = document.getElementById("status");
const startButton = document.getElementById("start");
const savedSection = document.getElementById("saved");
const courseList = document.getElementById("courses");
const startAllButton = document.getElementById("startAll");
const optionsLine = document.getElementById("options");
const videosBox = document.getElementById("videos");
const busySection = document.getElementById("busy");
const busyText = document.getElementById("busyText");
const bar = document.getElementById("bar");
const cancelButton = document.getElementById("cancel");
const resultsSection = document.getElementById("results");
const outdatedSection = document.getElementById("outdated");
const reloadButton = document.getElementById("reload");

let tabCourse = null;    // the course in the tab you are looking at: { id, kind }
let savedCourses = [];   // the courses you downloaded before
let shown = "";          // what is on the screen now, so we only redraw after a change

// Takes a page address and returns the course in it,
// for example { id: "_180428_1", kind: "courses" }.
// Returns null if the address is not a Toledo course page.
function getCourse(url) {
  // The browser only tells us the address of Toledo tabs (see "host_permissions" in
  // manifest.json). For any other tab, url is empty.
  if (!url) {
    return null;
  }
  const address = new URL(url);
  if (address.origin !== TOLEDO_ORIGIN) {
    return null;
  }
  // Course pages look like /ultra/courses/_180428_1/outline
  // or /ultra/organizations/_180428_1/outline.
  // The parts in round brackets are what we want.
  const match = address.pathname.match(/\/ultra\/(courses|organizations)\/(_\d+_\d+)/);
  return match ? { id: match[2], kind: match[1] } : null;
}

// Makes one piece of the page. The text is always shown as plain text,
// so a strange file name can never do anything.
function make(tag, className, text) {
  const element = document.createElement(tag);
  element.className = className;
  element.textContent = text || "";
  return element;
}

// "1 file", "2 files"
function count(number, word) {
  return number + " " + word + (number === 1 ? "" : "s");
}

// A list that you can fold open, for example "3 new files".
function makeList(title, lines, className, open) {
  const details = make("details", className);
  details.open = open;
  details.append(make("summary", "", title));
  const list = make("ul", "");
  for (const line of lines) {
    list.append(make("li", "", line));
  }
  details.append(list);
  return details;
}

// The result of one course.
function makeResult(run) {
  const block = make("div", "result");
  block.append(make("h2", "", run.courseName));

  if (run.status === "error") {
    block.append(make("p", "bad", run.error));
  } else if (run.status === "cancelled") {
    block.append(make("p", "", "Cancelled. Files that were already saved are kept."));
  } else if (run.status === "waiting") {
    block.append(make("p", "quiet", "Not started."));
    return block;
  }

  // Leave out the folder of the course, it is the same for every file.
  const short = (path) => path.replace(run.folder + "/", "");

  if (run.newFiles.length > 0) {
    block.append(makeList(count(run.newFiles.length, "new file"), run.newFiles.map(short), "", run.newFiles.length <= 10));
  }
  if (run.updatedFiles.length > 0) {
    block.append(makeList(count(run.updatedFiles.length, "updated file") + " (your old version is kept)",
                          run.updatedFiles.map(short), "", true));
  }
  if (run.failed.length > 0) {
    block.append(makeList(count(run.failed.length, "file") + " failed",
                          run.failed.map((f) => short(f.path) + " (" + f.error + ")"), "bad", true));
  }
  if (run.status !== "done") {
    return block;
  }

  if (run.newFiles.length + run.updatedFiles.length + run.failed.length + run.blockedCount === 0) {
    block.append(make("p", "", "Everything is up to date."));
  }
  if (run.problemCount > 0) {
    block.append(make("p", "bad", count(run.problemCount, "folder") + " could not be opened"));
  }
  const notes = [];
  if (run.alreadyCount > 0) {
    notes.push(run.alreadyCount + " already there");
  }
  if (run.videoFileCount > 0) {
    notes.push(count(run.videoFileCount, "video file") + " left out");
  }
  if (run.largeFileCount > 0) {
    notes.push(count(run.largeFileCount, "large file") + " left out");
  }
  if (run.blockedCount > 0) {
    block.append(make("p", "", count(run.blockedCount, "file") + " not saved: your browser wants you to confirm " +
                                "this type of file. Click " + (run.blockedCount === 1 ? "it" : "them") + " in the links page."));
  }
  if (run.linkCount + run.skippedCount > 0) {
    notes.push(count(run.linkCount, "link") + " and " + count(run.skippedCount, "other item") + " in the links page");
  }
  if (notes.length > 0) {
    block.append(make("p", "quiet", notes.join(", ")));
  }
  block.append(make("p", "quiet", "Folder: Downloads/" + run.folder));

  const openButton = make("button", "", "Open folder");
  openButton.addEventListener("click", function () {
    // The browser can only show us a file that it saved itself. The links page is one.
    if (run.listId !== null) {
      browser.downloads.show(run.listId);
    } else {
      browser.downloads.showDefaultFolder();
    }
  });
  block.append(openButton);
  return block;
}

// Shows in the popup what background.js is doing.
function render(state) {
  // An old background script does not fit with new files. See browser.js.
  const isOutdated = state.version !== CODE_VERSION;
  outdatedSection.hidden = !isOutdated;
  reloadButton.disabled = state.running;

  // No second job while one is running.
  for (const element of [startButton, startAllButton, videosBox, ...courseList.querySelectorAll("button")]) {
    element.disabled = state.running || isOutdated;
  }

  // Drawing again closes the lists you folded open. So we only do it after a change.
  const now = JSON.stringify(state);
  if (now === shown) {
    return;
  }
  shown = now;

  busySection.hidden = !state.running;
  if (state.running) {
    const position = state.runs.findIndex((r) => r.status === "scanning" || r.status === "downloading");
    const run = state.runs[Math.max(0, position)];
    const which = state.runs.length > 1 ? "Course " + (Math.max(0, position) + 1) + " of " + state.runs.length + ": " : "";
    if (run.status === "downloading") {
      busyText.textContent = which + run.courseName + "\n" + run.done + " of " + count(run.fileCount, "file");
      bar.max = Math.max(1, run.fileCount);
      bar.value = run.done;
    } else {
      busyText.textContent = which + run.courseName + "\nLooking for files... " + run.progress;
      bar.removeAttribute("value"); // a moving bar: we do not know how long this takes
    }
  }

  const finished = state.running ? state.runs.filter((r) => r.status === "done" || r.status === "error") : state.runs;
  resultsSection.replaceChildren(...finished.map(makeResult));
}

// Shows the courses you downloaded before.
async function showSavedCourses() {
  const { courses } = await browser.storage.local.get({ courses: {} });
  savedCourses = Object.values(courses).sort((a, b) => a.name.localeCompare(b.name));
  savedSection.hidden = savedCourses.length === 0;
  optionsLine.hidden = !tabCourse && savedCourses.length === 0;
  if (tabCourse) {
    const known = savedCourses.find((c) => c.id === tabCourse.id);
    statusLine.textContent = known ? known.name : "Course " + tabCourse.id;
  }
  startAllButton.textContent = savedCourses.length === 1 ? "Sync this course again" : "Sync all " + savedCourses.length + " courses";

  courseList.replaceChildren(...savedCourses.map(function (course) {
    const line = make("li", "");
    const name = make("span", "name", course.name);
    name.title = course.name;
    const remove = make("button", "link", "Remove");
    remove.title = "Take this course off the list. Your files stay.";
    remove.addEventListener("click", async function () {
      await browser.runtime.sendMessage({ type: "forgetCourse", courseId: course.id });
      await showSavedCourses();
    });
    line.append(name, make("span", "quiet", new Date(course.lastSync).toLocaleDateString()), remove);
    return line;
  }));
}

// Asks background.js to start. We send along whether the video checkbox is ticked.
async function startJob(courses) {
  render(await browser.runtime.sendMessage({
    type: "start",
    courses: courses.map((c) => ({ id: c.id, kind: c.kind, name: c.name || "" })),
    includeVideos: videosBox.checked,
  }));
}

// Asks background.js what it is doing, and shows it.
let lastFinished = 0; // the number of the last job that we saw finish
async function refresh() {
  const state = await browser.runtime.sendMessage({ type: "getState" });
  if (!state.running && state.number !== lastFinished) {
    lastFinished = state.number;
    await showSavedCourses(); // a course can be new in the list
  }
  render(state);
}

// Runs once when the popup opens.
async function start() {
  // Ask the browser for the tab you are looking at right now.
  const tabs = await browser.tabs.query({ active: true, currentWindow: true });
  tabCourse = getCourse(tabs[0].url);
  await showSavedCourses();

  if (tabCourse) {
    startButton.hidden = false;
  } else {
    statusLine.textContent = "To add a course, open it on Toledo and click this button again.";
  }

  startButton.addEventListener("click", () => startJob([tabCourse]));
  startAllButton.addEventListener("click", () => startJob(savedCourses));
  cancelButton.addEventListener("click", () => browser.runtime.sendMessage({ type: "cancel" }));
  reloadButton.addEventListener("click", () => browser.runtime.reload()); // this also closes the popup

  // Show the current state now, and again twice per second.
  await browser.runtime.sendMessage({ type: "opened" });
  await refresh();
  setInterval(refresh, 500);
}

start();
