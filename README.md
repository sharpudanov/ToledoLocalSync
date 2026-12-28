# ToledoLocalSync

A Firefox extension that downloads all files of a Toledo course (KU Leuven) into
folders that match the course, and keeps them up to date.

Files are saved in `Downloads/ToledoLocalSync/<course name>/`.

## What it does

- Downloads every file of a course, including files inside documents.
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

You need Firefox 128 or newer.

1. Download this repository (**Code → Download ZIP**) and unpack it.
2. Open `about:debugging#/runtime/this-firefox` in Firefox.
3. Click **Load Temporary Add-on** and pick `manifest.json`.

Firefox removes a temporary add-on when it closes, together with its list of courses
and what it knows about file versions. Your files stay, and the extension recognizes them
the next time. To install it permanently, Firefox requires a signed version. You can sign
it for yourself for free at [addons.mozilla.org](https://addons.mozilla.org/developers/)
by choosing "On your own".

## Use

1. Log in to Toledo and open a course.
2. Click the ToledoLocalSync button, then **Download this course**.

You can close the popup or switch tabs while it works. The button in the toolbar shows
the progress, and afterwards how many files are new.

## Privacy

The extension uses the Toledo login of your own Firefox and never sees or stores your
password or cookies. It remembers your list of courses and the sizes and version numbers
of downloaded files, only inside Firefox. It sends nothing to anyone.

The files belong to your teachers and the university. Downloading them for yourself is
one thing, sharing them is another.

## The code

| File | What it does |
| --- | --- |
| `scan.js` | finds everything in a course |
| `names.js` | makes names and paths that Windows and Firefox accept |
| `background.js` | downloads the files and remembers what was saved |
| `links.js` | builds the page with links and skipped items |
| `popup.html`, `popup.css`, `popup.js` | the popup |
| `toledo_download.py` | an older version as a Python script, see `README.txt` |

There is nothing to build or install. The tests need Node.js 22 or newer and Firefox:

```
node --test tests/
```

They start a separate, invisible Firefox with an empty profile and a fake Toledo on your
own computer. If Firefox is not in `C:/Program Files/Mozilla Firefox`, put the path to it
in the `FIREFOX` environment variable.

This is a personal project. It is not made or supported by KU Leuven or Blackboard.
