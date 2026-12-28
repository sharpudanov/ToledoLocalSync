// browser.js: Firefox calls the extension tools "browser", Edge calls them "chrome".
// After this line, "browser" works in both.
globalThis.browser ??= globalThis.chrome;
