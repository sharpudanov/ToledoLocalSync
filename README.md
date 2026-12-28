# ToledoLocalSync

An extension for Firefox and Microsoft Edge that downloads all files of a Toledo course
(KU Leuven) into folders that match the course, and keeps them up to date.

Files are saved in `Downloads/ToledoLocalSync/<course name>/`.

## What it does

- Downloads every file of a course, including files inside documents.
- Saves a document with HTML blocks as one page, with its pictures inside. You can read it
  without internet. Exercises and tabs in it keep working, but a video or another website
  inside the page still needs internet, and sometimes your Toledo login.
- Skips files you already have, so you can run it as often as you like.
- Notices when a file was replaced on Toledo. The new version is saved next to
  yours as `notes (updated 2026-12-28).pdf`. Your own copy is never changed.
- Syncs all your courses with one click, once you have downloaded each of them once.
- Saves a page called `Links and skipped items.html` in each course folder, with the
  external links, lecture videos, tests, and files that were left out.
- Leaves out files larger than 50 MB. Video files are left out too, unless you tick
  the box in the popup.

Lecture videos are streams, so only their links are saved.

## Install

### Edge (123 or newer)

1. **[Download the extension](https://github.com/sharpudanov/ToledoLocalSync/releases/latest/download/ToledoLocalSync-Edge.zip)**
   and unpack it: right-click the file and choose **Extract All**. Put the folder somewhere
   it can stay, such as Documents.
2. Open `edge://extensions` and switch on **Developer mode**.
3. Click **Load unpacked** and pick the unpacked folder.

It stays installed, as long as you do not move or delete the folder. The button is behind the
puzzle piece in the toolbar.

For a new version, download it again, replace the files in the folder, and click **Reload** on
the extension in `edge://extensions`. If you forget to reload, the popup asks you to.

### Firefox (128 or newer)

1. Download this repository (**Code → Download ZIP**) and unpack it.
2. Open `about:debugging#/runtime/this-firefox`.
3. Click **Load Temporary Add-on** and pick `manifest.json`.

Firefox removes a temporary add-on when it closes, together with its list of courses
and what it knows about file versions. Your files stay, and the extension recognizes them
the next time.

## Use

1. Log in to Toledo and open a course.
2. Click the ToledoLocalSync button, then **Download this course**.

You can close the popup or switch tabs while it works. The button in the toolbar shows
the progress, and afterwards how many files are new.

### What is different in Edge

- **Some files need your OK.** Edge does not save `.py`, `.js`, `.jar`, `.xml` and some other
  types until you confirm. The extension leaves those files out and puts them in the links
  page, so you can click them yourself. Save them in the same folder, and the next sync
  recognizes them.
- **Some endings change.** If Toledo says that a file such as `script.m` is plain text, Edge
  saves it as `script.txt`. What is in the file stays the same.
- **Office files.** Edge can open Word, Excel and PowerPoint files in Microsoft's online viewer
  instead of saving them. The extension gets these files itself, so that does not happen.
- **Switch off the question for every file.** If Edge asks what to do with each download, it does
  that for every file of the course. You can switch it off in `edge://settings/downloads`.
- Edge does not show its list of downloads while the extension is busy.
- If you load this repository instead of the download above, Edge shows an "Errors" button with
  `'background.scripts' requires manifest version of 2 or lower`. That is harmless: the line is
  for Firefox, and Edge skips it.

You can use both browsers with the same Downloads folder. Files that the other browser
saved are recognized, except the ones with a changed ending.

## Privacy

The extension uses the Toledo login of your own browser and never sees or stores your
password or cookies. It remembers your list of courses and the sizes and version numbers
of downloaded files, only inside your browser. It sends nothing to anyone.

The files belong to your teachers and the university. Downloading them for yourself is
one thing, sharing them is another.

## The code

| File | What it does |
| --- | --- |
| `scan.js` | finds everything in a course |
| `names.js` | makes names and paths that Windows and the browsers accept |
| `background.js` | downloads the files and remembers what was saved |
| `links.js` | builds the page with links and skipped items |
| `pages.js` | joins the HTML blocks of a document into one page |
| `popup.html`, `popup.css`, `popup.js` | the popup |
| `browser.js`, `helper.html`, `helper.js` | what Edge needs to run the same code as Firefox |
| `package.mjs` | makes the files that people download, one for each browser |
| `updates.json` | tells an installed Firefox extension where a newer version is |
| `toledo_download.py` | an older version as a Python script, see `README.txt` |

You can load this folder directly in both browsers, without building anything. The tests need Node.js 22 or newer, Firefox and Edge:

```
node --test --test-concurrency=4 tests/
```

They start separate, invisible browsers with an empty profile and a fake Toledo on your own
computer, and take one to two minutes. If a browser is not in its usual place, put the path to
it in the `FIREFOX` or `EDGE` environment variable. With `PACKAGES=dist` they test the packages of
`package.mjs`.

This is a personal project. It is not made or supported by KU Leuven or Blackboard.
