// names.js: everything about file names, folder names and paths.
// These functions only work with text. They do not talk to Toledo or to the browser,
// so they are easy to test (see tests/names.test.mjs).

// Windows refuses paths longer than about 260 characters. This is our limit for
// the part after "Downloads\". It leaves room for the Downloads folder itself.
const MAX_PATH_LENGTH = 225;
const SHORT_FOLDER_LENGTH = 30; // a folder name that is too long is cut to this
const MAX_NAME_LENGTH = 120;    // no single file or folder name is longer than this
const MIN_STEM_LENGTH = 8;      // with little room, we still keep at least this much of a file name

// Which ending belongs to which type of file. We need this when Toledo tells us
// the type of a file, but the professor left ".pdf" out of the name.
const EXTENSION_OF_TYPE = {
  "application/pdf": ".pdf",
  "application/msword": ".doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
  "application/vnd.ms-powerpoint": ".ppt",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": ".pptx",
  "application/vnd.ms-excel": ".xls",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx",
  "application/zip": ".zip",
  "application/x-zip-compressed": ".zip",
  "text/plain": ".txt",
  "text/csv": ".csv",
  "text/html": ".html",
  "video/mp4": ".mp4",
};

// The ending of a file name: "notes.pdf" gives ".pdf", "Session 2.1" gives "".
// An ending has a letter in it. That is how we know that ".1" is not one.
function extensionOf(name) {
  const match = name.match(/\.(?=\d*[a-z])[a-z0-9]{1,10}$/i);
  return match ? match[0] : "";
}

// Adds the right ending to a name that has none.
function withExtension(name, mimeType) {
  if (extensionOf(name)) {
    return name;
  }
  return name + (EXTENSION_OF_TYPE[mimeType] || "");
}

// Makes a title safe to use as a Windows file or folder name.
// Python version: clean()
function cleanName(name, maxLength = MAX_NAME_LENGTH) {
  name = name.replace(/:/g, " -");                    // ":" becomes " -"
  name = name.replace(/[<>"/\\|?*\x00-\x1f]/g, "_");  // other forbidden characters become "_"
  name = name.replace(/\s+/g, " ");                   // many spaces become one
  name = name.replace(/\p{C}/gu, "");                 // invisible characters. Browsers refuse them.
  name = name.replace(/%/g, "_");                     // browsers do this themselves. Now we know the real name.
  name = name.replace(/~(?=\d)/g, "_");               // Edge refuses names such as "notes~1"
  name = name.trim().replace(/^[. ]+/, "");           // no dot at the start
  name = name.slice(0, maxLength);
  name = name.replace(/[\ud800-\udbff]$/, "");        // half an emoji, if the cut went through one
  name = name.replace(/[. ]+$/, "");                  // Windows does not allow a dot or space at the end
  // Windows keeps these names for itself, also with something behind the dot.
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name)) {
    name = "_" + name;
  }
  return name || "untitled";
}

// The same for a file name. If it is too long we cut the middle, so ".pdf" stays.
function cleanFileName(name) {
  let result = cleanName(name, Infinity);
  if (result.length > MAX_NAME_LENGTH) {
    const extension = extensionOf(result);
    const stem = result.slice(0, result.length - extension.length);
    result = cleanName(stem, MAX_NAME_LENGTH - extension.length) + extension;
  }
  // "Chapter 1.2 test" has no ending. But a browser thinks that ".2 test" is one, and
  // refuses the name because of the space. So that dot becomes "_".
  result = result.replace(/\.(?=[^.]* [^.]*$)/, "_");
  // Browsers refuse to save shortcut files, because they can start programs.
  if (/\.(lnk|url|local|scf|desktop)$/i.test(result)) {
    result += ".download";
  }
  return result;
}

// Splits "notes.pdf" into ["notes", ".pdf"].
function splitName(name) {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
}

// Glues a path together. If it is too long, the file name is cut, but the ending stays.
function buildPath(folder, stem, extension, maxLength = MAX_PATH_LENGTH) {
  const tooMany = (folder + "/" + stem + extension).length - maxLength;
  if (tooMany > 0) {
    stem = stem.slice(0, Math.max(1, stem.length - tooMany)).replace(/[\ud800-\udbff]$/, "");
    stem = stem.replace(/[. ]+$/, "") || "file";
  }
  return folder + "/" + stem + extension;
}

// Gives every file a "path": where it will be saved inside your Downloads folder.
// Example: ToledoLocalSync/<Course name>/Lectures/Course text/file.pdf
// "result.base" is the folder of the course.
// "result.maxLength" is only there if your browser and Downloads folder allow less than
// MAX_PATH_LENGTH. In Edge that is almost always so.
// Python version: the loop in main() that builds "dest".
function addPaths(result) {
  const base = result.base;
  const used = new Set(); // paths we already gave away, in lower case

  // "shortNames" remembers which folders got a shorter name, because the path
  // would be too long for Windows.
  // Key: the folder as Toledo names it, for example "Exams/Extra exercises per topic".
  // Value: the short name for its last part.
  const shortNames = new Map();

  // The folder names for one file, with short names where we decided on one.
  function folderNames(file) {
    return file.folders.map(function (title, i) {
      const key = file.folders.slice(0, i + 1).join("/");
      return shortNames.get(key) || cleanName(title);
    });
  }

  // First round: find the folders that must get a shorter name.
  // We decide per folder, not per file, so all files of one folder stay together.
  for (const file of result.files) {
    // A page (see pages.js) used to be saved as separate blocks. We still count with the length of
    // those names. Otherwise folders could get another name, and you would get everything twice.
    const oldNames = (file.pieces || []).map((piece) => piece.name).sort((a, b) => b.length - a.length);
    const name = cleanFileName(oldNames[0] || file.name);
    while (true) {
      const names = folderNames(file);
      if ([base].concat(names, [name]).join("/").length <= MAX_PATH_LENGTH) {
        break; // it fits
      }
      // Find the longest folder name in this path.
      let longest = 0;
      for (let i = 1; i < names.length; i++) {
        if (names[i].length > names[longest].length) {
          longest = i;
        }
      }
      if (names.length === 0 || names[longest].length <= SHORT_FOLDER_LENGTH) {
        break; // no folder left to cut. buildPath() cuts the file name.
      }
      const key = file.folders.slice(0, longest + 1).join("/");
      shortNames.set(key, cleanName(names[longest], SHORT_FOLDER_LENGTH));
    }
  }

  // With less room it can happen that almost nothing is left for the file name.
  // Then we also cut the deepest folder. The folders above it keep their name, because they
  // have other files in them.
  const maxLength = result.maxLength || MAX_PATH_LENGTH;
  for (const file of result.maxLength ? result.files : []) {
    const [stem, extension] = splitName(cleanFileName(file.name));
    for (let i = file.folders.length - 1; i >= 0; i--) {
      const names = folderNames(file);
      const needed = [base].concat(names).join("/").length + 1 + Math.min(stem.length, MIN_STEM_LENGTH) + extension.length;
      if (needed <= maxLength) {
        break;
      }
      const shorter = Math.min(names[i].length, Math.max(10, names[i].length - (needed - maxLength)));
      shortNames.set(file.folders.slice(0, i + 1).join("/"), cleanName(names[i], shorter));
    }
  }

  // Second round: build the path of every file.
  for (const file of result.files) {
    const folder = [base].concat(folderNames(file)).join("/");
    const [stem, extension] = splitName(cleanFileName(file.name));

    // Two files in one folder can have the same name.
    // The second one becomes "notes (2).pdf", the third "notes (3).pdf".
    let path = buildPath(folder, stem, extension, maxLength);
    let number = 2;
    while (used.has(path.toLowerCase())) {
      path = buildPath(folder, stem, " (" + number + ")" + extension, maxLength);
      number++;
    }
    used.add(path.toLowerCase());
    file.path = path;
  }
}

// The path for a newer version of a file you already have.
// "Lectures/notes.pdf" becomes "Lectures/notes (updated 2026-12-28).pdf".
function updatedPath(path, date, maxLength = MAX_PATH_LENGTH) {
  const slash = path.lastIndexOf("/");
  const [stem, extension] = splitName(path.slice(slash + 1));
  const day = [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-");
  return buildPath(path.slice(0, slash), stem, " (updated " + day + ")" + extension, maxLength);
}
