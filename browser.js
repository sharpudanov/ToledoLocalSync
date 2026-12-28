// browser.js: Firefox calls the extension tools "browser", Edge calls them "chrome".
// After this line, "browser" works in both.
globalThis.browser ??= globalThis.chrome;

// The version of the files on your disk. It must be the same as "version" in manifest.json.
// After an update, the background script can still be the old one while the popup is already
// new. That goes wrong, so the popup compares this number with the one of the background script.
const CODE_VERSION = "0.4.1";
