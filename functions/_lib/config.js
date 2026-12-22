// site/config.js assigns window.LPCONFIG. Pages Functions have no window, so provide one
// before that file runs: the server and the site then share a single configuration.
globalThis.window ??= globalThis;
