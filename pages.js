// pages.js: makes one readable page out of a Toledo document that is cut in pieces.
// Some documents contain blocks of HTML. Toledo keeps each block in a file of its own, with
// a name such as "UNSAFE_HTML_20230314145554.html", and shows all blocks below each other.
// We do the same, and we put the pictures inside the page. So you can read it without
// internet and without your Toledo login.
// In Firefox the background script uses this file, in Edge the helper page (see helper.js).

const PIECE_SECONDS = 60; // stop fetching one block or picture after this long

// What a block may do in the saved page. It may run its own scripts, because many blocks have
// tabs or exercises. But it cannot touch the rest of the page.
const PIECE_RIGHTS = "allow-scripts allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox";

// Every block tells the page around it how high it is, so it needs no scroll bar.
// Edge does not measure blocks that are not on the screen yet, so we ask a few times.
const TELL_HEIGHT = `{
  const root = document.documentElement;
  root.style.overflowY = "hidden";
  const tell = () => parent.postMessage({
    height: root.getBoundingClientRect().height + innerHeight - root.clientHeight, // with the bar for wide tables
  }, "*");
  new ResizeObserver(tell).observe(root);
  addEventListener("load", tell);
  [300, 1000, 3000].forEach((time) => setTimeout(tell, time));
}`;
const HEAR_HEIGHT = `addEventListener("message", function (event) {
  for (const frame of document.querySelectorAll("iframe.piece")) {
    if (frame.contentWindow === event.source && event.data.height > 0) {
      frame.style.height = Math.ceil(event.data.height) + "px";
    }
  }
});`;

async function fetchPiece(url, signal) {
  const response = await fetch(url, {
    credentials: "include",
    signal: AbortSignal.any([signal, AbortSignal.timeout(PIECE_SECONDS * 1000)]),
  });
  if (!response.ok) {
    throw new Error("Toledo answered with error " + response.status);
  }
  return response;
}

// Turns a picture into text, so it can be inside the page: "data:image/png;base64,...".
function asDataAddress(blob) {
  return new Promise(function (resolve, reject) {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

// The full address of something that a page uses. Teachers sometimes type an address with
// a space or a wrong quote in it. For files on Toledo we can repair that.
function repairedUrl(address) {
  const match = (address || "").match(/\/bbcswebdav\/\s*((?:pid-[\w-]+\/)?xid-\d+_\d+)/);
  return match ? HOST + "/bbcswebdav/" + match[1] : fullUrl((address || "").trim());
}

// Makes the whole page. "request" has:
//   title, courseUrl, html (the text of the document), pieces (a list of { name, url })
async function makePage(request, signal) {
  const pictures = new Map(); // address: the picture as text. The same one is often used twice.
  let missing = 0;            // pictures that we could not get
  const websites = new Set(); // other websites that a block needs, such as "interactive-img.com"

  async function getPicture(url) {
    const blob = await (await fetchPiece(url, signal)).blob();
    if (!/^(image\/|application\/octet-stream|$)/.test(blob.type)) {
      throw new Error("this is not a picture");
    }
    return asDataAddress(blob);
  }

  // Puts the pictures inside, and makes every other address complete.
  async function repairAddresses(page) {
    for (const image of page.querySelectorAll("img[src]:not([src^='data:'])")) {
      const url = repairedUrl(image.getAttribute("src"));
      if (!url) {
        continue;
      }
      image.removeAttribute("srcset");
      image.setAttribute("src", url); // if we cannot get it, it still works with internet
      if (!isToledoFile(url)) {
        continue;
      }
      try {
        if (!pictures.has(url)) {
          pictures.set(url, await getPicture(url));
        }
        image.setAttribute("src", pictures.get(url));
      } catch (error) {
        signal.throwIfAborted();
        console.warn("No picture from " + url + ": " + error.message);
        missing++;
      }
    }
    for (const [selector, name] of [["a[href]", "href"], ["iframe[src], video[src], audio[src], source[src], script[src]", "src"]]) {
      for (const element of page.querySelectorAll(selector)) {
        const address = element.getAttribute(name);
        if (!address.startsWith("#")) {
          element.setAttribute(name, repairedUrl(address) || address);
        }
      }
    }
  }

  // Reads one block, and returns the frame that shows it.
  async function makeFrame(piece) {
    const html = await (await fetchPiece(piece.url, signal)).text();
    if (!html.includes("bb-embedded-html")) {
      // Toledo puts this word in every block. So this is something else, such as a login page.
      throw new WrongPieceError("got another page instead of a part of the document");
    }
    const page = new DOMParser().parseFromString(html, "text/html");
    // This script only works inside Toledo. TELL_HEIGHT does its job.
    page.querySelectorAll("script.bb-auto-resize").forEach((script) => script.remove());

    // The style sheets that the teacher keeps on Toledo.
    for (const link of page.querySelectorAll("link[href*='/bbcswebdav/']")) {
      const url = repairedUrl(link.getAttribute("href"));
      link.setAttribute("href", url);
      try {
        const response = await fetchPiece(url, signal);
        if ((response.headers.get("content-type") || "").startsWith("text/html")) {
          throw new Error("this is not a style sheet");
        }
        const style = page.createElement("style");
        style.textContent = (await response.text()).replaceAll("</", "<\\/");
        link.replaceWith(style);
      } catch (error) {
        signal.throwIfAborted();
        console.warn("No style sheet from " + url + ": " + error.message);
      }
    }
    await repairAddresses(page);

    for (const element of page.querySelectorAll("script[src], iframe[src]")) {
      const url = fullUrl(element.getAttribute("src"));
      if (url && !isToledoFile(url)) {
        websites.add(new URL(url).hostname);
      }
    }
    // A website inside the block does not always work in a saved page. So we add a link.
    for (const frame of page.querySelectorAll("iframe[src]")) {
      const link = page.createElement("a");
      link.href = frame.getAttribute("src");
      link.textContent = "Open this part in the browser";
      const line = page.createElement("p");
      line.append(link);
      frame.after(line);
    }

    const base = page.createElement("base");
    base.target = "_blank"; // links open in a new tab, not inside the frame
    const style = page.createElement("style");
    style.textContent = "body { font-family: 'Open Sans', system-ui, sans-serif; } img, video { max-width: 100%; }";
    page.head.prepend(base, style);
    const script = page.createElement("script");
    script.textContent = TELL_HEIGHT;
    page.body.append(script);

    const frame = document.createElement("iframe");
    frame.className = "piece";
    frame.setAttribute("sandbox", PIECE_RIGHTS);
    frame.setAttribute("srcdoc", "<!DOCTYPE html>" + page.documentElement.outerHTML);
    return frame;
  }

  // The text of the document itself. This part gets no scripts at all.
  const page = new DOMParser().parseFromString(request.html, "text/html");
  page.querySelectorAll("script, base, meta, link, object, embed").forEach((element) => element.remove());
  for (const element of page.querySelectorAll("*")) {
    for (const { name, value } of [...element.attributes]) {
      if (name.startsWith("on") || /^\s*(javascript|data|vbscript):/i.test(value)) {
        element.removeAttribute(name);
      }
    }
  }

  // Put every block in its place.
  const pieces = [...request.pieces];
  for (const link of page.querySelectorAll("a[data-bbfile]")) {
    const meta = readMeta(link);
    link.removeAttribute("data-bbfile");
    const position = pieces.findIndex((piece) => piece.url === fullUrl(link.getAttribute("href")));
    if (position >= 0) {
      link.replaceWith(await makeFrame(pieces.splice(position, 1)[0]));
    } else if (String(meta.mimeType || "").startsWith("image/")) {
      const image = page.createElement("img");
      image.setAttribute("src", link.getAttribute("href"));
      image.alt = meta.alternativeText || meta.linkName || "";
      link.replaceWith(image);
    } else {
      link.textContent = link.textContent.trim() || meta.linkName || meta.title || "file";
      if (meta.url) {
        link.setAttribute("href", meta.url); // a lecture video
      }
    }
  }
  // Blocks that are not mentioned in the text come at the end.
  for (const piece of pieces) {
    page.body.append(await makeFrame(piece));
  }
  await repairAddresses(page);

  const title = escapeHtml(request.title);
  let note = "";
  if (missing > 0) {
    note += " " + missing + (missing === 1 ? " picture" : " pictures") + " could not be saved. You only see them when you are logged in to Toledo.";
  }
  if (websites.size > 0) {
    note += " Parts of this page come from " + escapeHtml([...websites].join(", ")) + ". You only see them with internet.";
  }
  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<title>${title}</title>
<style>
  body { max-width: 60rem; margin: 2rem auto; padding: 0 1rem; font: 16px/1.5 'Open Sans', system-ui, sans-serif; color: #222; background: #fff; }
  h1 { font-size: 1.5rem; }
  img { max-width: 100%; }
  .piece { display: block; width: 100%; height: 10rem; border: 0; margin: 1rem 0; }
  footer { margin-top: 2rem; border-top: 1px solid #ccc; font-size: 0.85rem; opacity: 0.7; }
</style>
<script>${HEAR_HEIGHT}</script>
</head>
<body>
<h1>${title}</h1>
${page.body.innerHTML}
<footer><p>Saved from <a href="${escapeHtml(request.courseUrl)}">this course on Toledo</a>.${note}</p></footer>
</body>
</html>
`;
}

// The block was something else than we expected.
class WrongPieceError extends Error {}

// Makes the page and returns a temporary address for it, or what went wrong.
async function makePageAddress(request, signal) {
  try {
    const page = await makePage(request, signal);
    return { address: URL.createObjectURL(new Blob([page], { type: "text/html;charset=utf-8" })) };
  } catch (error) {
    return { error: error.message, isWebPage: error instanceof WrongPieceError };
  }
}
