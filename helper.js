// helper.js: does two small jobs for background.js, only in Edge.
// In Edge the background script is a "service worker". It has no page, so it
// cannot read HTML and cannot make a temporary address for a file.
// An invisible page (helper.html) can do both. Firefox does not need this.

browser.runtime.onMessage.addListener(function (message, sender, sendResponse) {
  if (message.type === "helper: read document") {
    sendResponse(parseDocument(message.html));
  }
  if (message.type === "helper: make address") {
    sendResponse(URL.createObjectURL(new Blob([message.page], { type: "text/html;charset=utf-8" })));
  }
});
