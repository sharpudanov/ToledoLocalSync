// links.js: builds the web page with everything that is not a file on your disk:
// links to other websites, lecture videos, tests, and files that were left out.
// The page is saved in the course folder. It works without the extension.

// Makes text safe to put inside HTML. Without this, a title such as
// "a < b" would break the page.
function escapeHtml(text) {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// Toledo gives the size in bytes. One MB is about a million bytes.
function sizeText(bytes) {
  return bytes ? Math.max(1, Math.round(bytes / 1000000)) + " MB" : "";
}

// One part of the page, for example "Lecture videos (5)".
// "items" is a list of { folders, title, url, note }. Items of one folder are kept together.
// Returns "" if there are no items.
function makeSection(heading, explanation, items) {
  if (items.length === 0) {
    return "";
  }
  const groups = new Map(); // key: folder path, value: the items in it
  for (const item of items) {
    const folder = item.folders.join(" / ") || "Course page";
    if (!groups.has(folder)) {
      groups.set(folder, []);
    }
    groups.get(folder).push(item);
  }

  let html = "<section>\n<h2>" + escapeHtml(heading) + " (" + items.length + ")</h2>\n" +
             "<p>" + escapeHtml(explanation) + "</p>\n";
  for (const [folder, group] of groups) {
    html += "<h3>" + escapeHtml(folder) + "</h3>\n<ul>\n";
    for (const item of group) {
      const title = escapeHtml(item.title);
      html += "<li>" + (item.url ? '<a href="' + escapeHtml(item.url) + '">' + title + "</a>" : title);
      html += item.note ? ' <span class="note">' + escapeHtml(item.note) + "</span>" : "";
      html += "</li>\n";
    }
    html += "</ul>\n";
  }
  return html + "</section>\n";
}

// Builds the whole page. "courseUrl" is the address of the course on Toledo.
// Returns "" if there is nothing to list.
// Python version: the "lecture video links.txt" part of main().
function makeLinksPage(result, courseUrl, date) {
  const sections =
    makeSection("Folders that could not be opened",
      "Toledo gave an error for these folders, so their files are missing here. Sync again later.",
      result.problems.map(function (p) {
        return { folders: p.folders, title: p.error, url: courseUrl };
      })) +
    makeSection("Links", "Links to other websites.", result.links) +
    makeSection("Lecture videos",
      "Lecture videos are streams, so they are not downloaded. You need to be logged in to Toledo to watch them.",
      result.videos.map(function (v) {
        return { folders: v.folders, title: v.title, url: v.url || courseUrl };
      })) +
    makeSection("Files that were not downloaded",
      "Click a file to download it yourself. You need to be logged in to Toledo.",
      result.notDownloaded.map(function (f) {
        return { folders: f.folders, title: f.name, url: f.url, note: [f.reason, sizeText(f.size)].filter(Boolean).join(", ") };
      })) +
    makeSection("Only on Toledo",
      "Tests, assignments, tools and locked files are not files we can save. These links open the course page.",
      result.skipped.map(function (s) {
        return { folders: s.folders, title: s.title, url: courseUrl, note: s.type };
      }));

  if (!sections) {
    return "";
  }
  const name = escapeHtml(result.courseName);
  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<title>${name}: links</title>
<style>
  :root { color-scheme: light dark; }
  body { max-width: 46rem; margin: 2rem auto; padding: 0 1rem; font: 16px/1.5 system-ui, sans-serif; }
  h1 { font-size: 1.5rem; margin-bottom: 0; }
  h2 { font-size: 1.15rem; margin: 2rem 0 0; }
  h3 { font-size: 0.95rem; margin: 1rem 0 0.25rem; }
  p { margin: 0.25rem 0; }
  ul { margin: 0; padding-left: 1.25rem; }
  a { overflow-wrap: anywhere; }
  .note, section > p { opacity: 0.7; font-size: 0.9rem; }
</style>
</head>
<body>
<h1>${name}</h1>
<p><a href="${escapeHtml(courseUrl)}">Open this course on Toledo</a>. Last synced: ${escapeHtml(date.toLocaleString())}</p>
${sections}</body>
</html>
`;
}
