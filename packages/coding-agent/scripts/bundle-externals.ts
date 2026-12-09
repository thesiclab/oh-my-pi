/**
 * External dependencies required by the CLI, excluding on-demand model runtimes.
 * Keep patched dependencies bundled so installs do not load unpatched npm copies.
 */
export const BUNDLE_RUNTIME_DEPENDENCIES = ["@oh-my-pi/pi-natives", "puppeteer-core", "@babel/parser"] as const;
