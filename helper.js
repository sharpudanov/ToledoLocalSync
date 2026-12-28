// helper.js: does a few small jobs for background.js, only in Edge.
// In Edge the background script is a "service worker". It has no page, so it
// cannot read HTML and cannot make a temporary address for a file.
// An invisible page (helper.html) can do both. Firefox does not need this.

const FETCH_MINUTES = 5; // stop fetching one file after this long

// Puts something in memory and returns a temporary address for it.
// "octet-stream" means "just some data". With that, Edge leaves the file name alone.
function addressOf(content, type = "application/octet-stream") {
  return URL.createObjectURL(new Blob([content], { type: type }));
}

// Gets a file from Toledo with your login, and returns a temporary address for it.
async function fetchFile(url) {
  try {
    const response = await fetch(url, { credentials: "include", signal: AbortSignal.timeout(FETCH_MINUTES * 60000) });
    if (!response.ok) {
      return { error: "Toledo answered with error " + response.status };
    }
    if ((response.headers.get("content-type") || "").startsWith("text/html")) {
      return { isWebPage: true };
    }
    return { address: addressOf(await response.arrayBuffer()) };
  } catch (error) {
    return { error: "could not get the file (" + error.message + ")" };
  }
}

browser.runtime.onMessage.addListener(function (message, sender, sendResponse) {
  if (message.type === "helper: read document") {
    sendResponse(parseDocument(message.html));
  }
  if (message.type === "helper: make address") {
    sendResponse(addressOf(message.content, message.contentType));
  }
  if (message.type === "helper: fetch file") {
    fetchFile(message.url).then(sendResponse);
    return true; // the answer comes later
  }
  if (message.type === "helper: make page") {
    makePageAddress(message.request, new AbortController().signal).then(sendResponse);
    return true;
  }
  if (message.type === "helper: forget address") {
    URL.revokeObjectURL(message.address); // free the memory
  }
});
