// One stylesheet for the panel and the editor, built from Orca's `--orca-*` theme variables with
// quiet fallbacks, in the spirit of Linear Review: dense type, thin headings, subtle surfaces.
// `<html data-theme>` (bridge.ts) picks the light or dark tokens; `data-forced` (the theme toggle
// set against Orca's scheme) swaps in a complete palette of our own. Injected as a <style>.

export const CSS = String.raw`
:root {
  --bg: var(--orca-background, #ffffff);
  --fg: var(--orca-foreground, #1b1d22);
  --card: var(--orca-card, var(--bg));
  --card-fg: var(--orca-card-foreground, var(--fg));
  --pop: var(--orca-popover, var(--card));
  --pop-fg: var(--orca-popover-foreground, var(--fg));
  /* an opaque color under popovers: a theme whose popover color has alpha still paints solid */
  --pop-base: #ffffff;
  --muted: var(--orca-muted, #f4f5f7);
  --muted-fg: var(--orca-muted-foreground, #6b6f76);
  --accent: var(--orca-accent, #eeeff2);
  --accent-fg: var(--orca-accent-foreground, var(--fg));
  --primary: var(--orca-primary, #5e6ad2);
  --primary-fg: var(--orca-primary-foreground, #ffffff);
  --danger: var(--orca-destructive, #d93f3f);
  --border: var(--orca-border, #e4e5e9);
  --input: var(--orca-input, var(--border));
  --ring: var(--orca-ring, var(--primary));
  --radius: var(--orca-radius, 6px);
  --sans: var(--orca-font-sans, "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif);
  --mono: var(--orca-font-mono, "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace);

  /* light surfaces: Linear's cool grays (#f7f8f9, #f1f3f5, …) as steps of a slate tint over the
     background, with crisp but quiet hairlines. Dark mixes the foreground instead. */
  --tint: #375069;
  --surface: color-mix(in srgb, var(--tint) 4%, var(--bg));
  --surface-2: color-mix(in srgb, var(--tint) 7%, var(--bg));
  --surface-3: color-mix(in srgb, var(--tint) 10.5%, var(--bg));
  --line: color-mix(in srgb, var(--tint) 12.5%, var(--bg));
  --line-strong: color-mix(in srgb, var(--tint) 18%, var(--bg));
  --scroll-thumb: color-mix(in srgb, var(--fg) 16%, transparent);

  --green: #1a7f37;
  --red: #cf222e;
  --purple: #8250df;
  --yellow: #9a6700;
  --blue: #0969da;
  --merge: #1f883d;
  /* selected diff rows: warm and unmistakable on white and on top of add/del */
  --sel: rgba(234, 179, 8, 0.22);
  --sel-bar: #c99a0e;
  --sel-edge: rgba(191, 135, 0, 0.45);
  /* soft line backgrounds, saturated but crisp word highlights */
  --add-bg: rgba(46, 160, 67, 0.12);
  --add-num: rgba(46, 160, 67, 0.20);
  --add-word: rgba(46, 160, 67, 0.34);
  --del-bg: rgba(229, 62, 62, 0.10);
  --del-num: rgba(229, 62, 62, 0.17);
  --del-word: rgba(229, 62, 62, 0.30);
  --hunk-bg: color-mix(in srgb, var(--tint) 5.5%, var(--bg));
  --pending-bg: color-mix(in srgb, #d4a72c 9%, var(--bg));
  --shadow: 0 0 0 0.5px rgba(15, 23, 42, 0.04), 0 4px 12px -2px rgba(15, 23, 42, 0.08), 0 16px 36px -8px rgba(15, 23, 42, 0.16);
  --shadow-xs: 0 1px 2px rgba(15, 23, 42, 0.05);

  /* agent picker popover: light rail, crisp slider */
  --ap-hover: color-mix(in srgb, var(--pop-fg) 12%, var(--pop));
  --ap-on: color-mix(in srgb, var(--pop-fg) 14%, var(--pop));
  --ap-track: color-mix(in srgb, var(--primary) 20%, var(--pop));

  /* syntax (light): deep GitHub/Linear Light tones, ≥ 6:1 on white */
  --t-kw: #7c2fd0;
  --t-str: #0b6b34;
  --t-num: #a04800;
  --t-com: #6a737d;
  --t-type: #875700;
  --t-fn: #0550ae;
  --t-prop: #0b6670;
  --t-tag: #bf1f2c;
  --t-attr: #6639ba;
  --t-op: #0e6a74;
  --t-lit: #a04800;
  --t-var: #8a3600;
  --t-meta: #57606a;

  /* file icons (light): deep enough to read as strokes on white */
  --fi-ts: #3178c6;
  --fi-js: #e2bd1b;
  --fi-tsx: #1784cc;
  --fi-jsx: #0893a6;
  --fi-json: #b47a00;
  --fi-yaml: #c42d48;
  --fi-md: #3f70b8;
  --fi-mdx: #bf7d00;
  --fi-css: #2f6fdc;
  --fi-scss: #c0487f;
  --fi-html: #e04e28;
  --fi-xml: #b56f0c;
  --fi-sql: #c46400;
  --fi-sh: #2f8a43;
  --fi-go: #008fb0;
  --fi-rs: #b8572a;
  --fi-rb: #cc342d;
  --fi-java: #c96524;
  --fi-kt: #7f4fe8;
  --fi-swift: #ea4a30;
  --fi-php: #5e6aad;
  --fi-c: #50659e;
  --fi-cpp: #4566b5;
  --fi-cs: #7b3fb0;
  --fi-vue: #2f9e6c;
  --fi-svelte: #e8410f;
  --fi-docker: #1d86d6;
  --fi-config: #64707e;
  --fi-env: #9c7f00;
  --fi-lock: #8a6c2f;
  --fi-image: #188a7d;
  --fi-git: #e04a26;
  --fi-node: #3d8a33;
  --fi-api: #d4572a;
  --fi-text: #6e7781;
  --fi-file: #7d8590;
  --fi-py-a: #3572a5;
  --fi-py-b: #dba514;
}
:root[data-theme="dark"] {
  --pop-base: #17181b;
  --surface: color-mix(in srgb, var(--fg) 2.5%, var(--bg));
  --surface-2: color-mix(in srgb, var(--fg) 5%, var(--bg));
  --surface-3: color-mix(in srgb, var(--fg) 8%, var(--bg));
  --line: color-mix(in srgb, var(--fg) 9%, var(--bg));
  --line-strong: color-mix(in srgb, var(--fg) 14%, var(--bg));
  --scroll-thumb: color-mix(in srgb, var(--fg) 10%, transparent);
  --hunk-bg: color-mix(in srgb, var(--fg) 3.5%, var(--bg));

  --green: #4ac26b;
  --red: #ff6369;
  --purple: #a78bfa;
  --yellow: #e3b341;
  --blue: #6cb6ff;
  --merge: #238636;
  --sel: rgba(227, 179, 65, 0.2);
  --sel-bar: #e3b341;
  --sel-edge: rgba(227, 179, 65, 0.5);
  --add-bg: rgba(46, 160, 67, 0.12);
  --add-num: rgba(46, 160, 67, 0.20);
  --add-word: rgba(46, 160, 67, 0.36);
  --del-bg: rgba(248, 81, 73, 0.11);
  --del-num: rgba(248, 81, 73, 0.19);
  --del-word: rgba(248, 81, 73, 0.34);
  --pending-bg: color-mix(in srgb, #e3b341 8%, var(--bg));
  --shadow: 0 12px 34px rgba(0, 0, 0, 0.5), 0 1px 3px rgba(0, 0, 0, 0.3);
  --shadow-xs: 0 1px 2px rgba(0, 0, 0, 0.2);

  --ap-hover: color-mix(in srgb, var(--pop-fg) 14%, var(--pop));
  --ap-on: color-mix(in srgb, var(--pop-fg) 14%, var(--pop));
  --ap-track: color-mix(in srgb, var(--primary) 20%, var(--pop));

  /* syntax (dark) */
  --t-kw: #c792ea;
  --t-str: #a5d6a7;
  --t-num: #f78c6c;
  --t-com: #6b7280;
  --t-type: #e5c07b;
  --t-fn: #82aaff;
  --t-prop: #8fd3e8;
  --t-tag: #f07178;
  --t-attr: #c3a6ff;
  --t-op: #89ddff;
  --t-lit: #f78c6c;
  --t-var: #f2cc8f;
  --t-meta: #8b93a7;

  /* file icons (dark) */
  --fi-ts: #3d8ee6;
  --fi-js: #f1d74b;
  --fi-tsx: #4fb6f0;
  --fi-jsx: #3dd0e0;
  --fi-json: #e5b84b;
  --fi-yaml: #f06a7e;
  --fi-md: #79a7e8;
  --fi-mdx: #f0b33c;
  --fi-css: #5b9bff;
  --fi-scss: #e57bb0;
  --fi-html: #f3784f;
  --fi-xml: #e8a33d;
  --fi-sql: #f0a04b;
  --fi-sh: #64c47a;
  --fi-go: #16a9cf;
  --fi-rs: #e88a5a;
  --fi-rb: #f0605a;
  --fi-java: #dc7a3b;
  --fi-kt: #8d68f5;
  --fi-swift: #f0583f;
  --fi-php: #7280cc;
  --fi-c: #5f7cc4;
  --fi-cpp: #5a7bd4;
  --fi-cs: #8a55c4;
  --fi-vue: #5dd39e;
  --fi-svelte: #f3532a;
  --fi-docker: #4aaaf2;
  --fi-config: #9aa5b1;
  --fi-env: #e1c542;
  --fi-lock: #c9a764;
  --fi-image: #45c4b4;
  --fi-git: #f47a56;
  --fi-node: #6cc35f;
  --fi-api: #f2865a;
  --fi-text: #9aa3ad;
  --fi-file: #8b929c;
  --fi-py-a: #5b9bd5;
  --fi-py-b: #f3cd4b;
}
/* A scheme other than Orca's (the theme toggle): Orca's variables hold the other palette, so the
   plugin brings a complete one of its own. Same scheme as Orca keeps Orca's colors. */
:root[data-forced][data-theme="light"] {
  --bg: #ffffff;
  --fg: #1b1d22;
  --card: #ffffff;
  --card-fg: #1b1d22;
  --pop: #ffffff;
  --pop-fg: #1b1d22;
  --pop-base: #ffffff;
  --muted: #f1f3f5;
  --muted-fg: #6b6f76;
  --accent: #f1f3f5;
  --accent-fg: #1b1d22;
  --primary: #5e6ad2;
  --primary-fg: #ffffff;
  --danger: #d93f3f;
  --border: #e6e8eb;
  --input: #dfe1e4;
  --ring: #5e6ad2;
}
:root[data-forced][data-theme="dark"] {
  --bg: #0f1012;
  --fg: #eeeff1;
  --card: #0f1012;
  --card-fg: #eeeff1;
  --pop: #1a1b1e;
  --pop-fg: #eeeff1;
  --pop-base: #1a1b1e;
  --muted: #1c1d20;
  --muted-fg: #8f939b;
  --accent: #222327;
  --accent-fg: #eeeff1;
  --primary: #5e6ad2;
  --primary-fg: #ffffff;
  --danger: #eb5757;
  --border: rgba(255, 255, 255, 0.08);
  --input: rgba(255, 255, 255, 0.1);
  --ring: #6e79e0;
}

* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; height: 100%; }
html { background: var(--bg); }
body {
  font: 13px/1.5 var(--sans);
  color: var(--fg);
  background: var(--bg);
  -webkit-font-smoothing: antialiased;
  text-rendering: optimizeLegibility;
  overflow: hidden;
}
button, input, textarea, select { font: inherit; color: inherit; }
a { color: var(--primary); }
::-webkit-scrollbar { width: 9px; height: 9px; background: transparent; }
::-webkit-scrollbar-track { background: transparent; }
::-webkit-scrollbar-thumb { background: var(--scroll-thumb); border-radius: 10px; border: 2.5px solid transparent; background-clip: content-box; min-height: 28px; }
::-webkit-scrollbar-thumb:hover { background-color: color-mix(in srgb, var(--fg) 22%, transparent); }
::-webkit-scrollbar-thumb:active { background-color: color-mix(in srgb, var(--fg) 30%, transparent); }
::-webkit-scrollbar-corner { background: transparent; }
.icon { flex: none; vertical-align: -2px; }
.icon.flip { transform: rotate(180deg); }
.muted { color: var(--muted-fg); }
.small { font-size: 12px; }
.xs { font-size: 11px; }
.mono { font-family: var(--mono); }
.grow { flex: 1 1 auto; min-width: 0; }
.row { display: flex; align-items: center; gap: 6px; min-width: 0; }
.wrap { flex-wrap: wrap; }
.ellipsis { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.hidden, [hidden] { display: none !important; }
.sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); }

/* ---------------- controls ---------------- */
.btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  height: 28px; padding: 0 10px; border-radius: 7px;
  border: 1px solid var(--line-strong); background: var(--surface); color: var(--fg);
  cursor: pointer; white-space: nowrap; font-weight: 500; font-size: 12.5px; flex: none;
  transition: background-color .12s, border-color .12s, color .12s;
}
.btn:hover:not(:disabled) { background: var(--surface-3); }
.btn:disabled { opacity: 0.5; cursor: default; }
.btn:focus-visible, .icon-btn:focus-visible, .seg button:focus-visible, .pill-tab:focus-visible, .tb-btn:focus-visible, .menu-item:focus-visible, .tree-item:focus-visible { outline: 2px solid var(--ring); outline-offset: 1px; }
.btn-primary { background: var(--primary); color: var(--primary-fg); border-color: transparent; }
.btn-primary:hover:not(:disabled) { background: color-mix(in srgb, var(--primary) 88%, #000); }
.btn-success, .btn-merge { background: var(--merge); color: #fff; border-color: transparent; }
.btn-success:hover:not(:disabled), .btn-merge:hover:not(:disabled) { background: color-mix(in srgb, var(--merge) 86%, #000); }
.btn-danger { color: var(--red); }
.btn-ghost { background: transparent; border-color: transparent; color: var(--muted-fg); }
.btn-ghost:hover:not(:disabled) { color: var(--fg); background: var(--surface-2); }
.btn-sm { height: 26px; padding: 0 9px; font-size: 12px; }
.btn-xs { height: 22px; padding: 0 7px; font-size: 11.5px; gap: 4px; border-radius: 6px; }
.btn.copied { color: var(--green); }
.icon-btn {
  display: inline-flex; align-items: center; justify-content: center;
  width: 28px; height: 28px; border-radius: 7px; border: 1px solid transparent;
  background: transparent; color: var(--muted-fg); cursor: pointer; flex: none; padding: 0;
  transition: background-color .12s, color .12s;
}
.icon-btn.sm { width: 24px; height: 24px; border-radius: 6px; }
.icon-btn.xs { width: 20px; height: 20px; border-radius: 5px; }
.icon-btn:hover:not(:disabled) { background: var(--surface-2); color: var(--fg); }
.icon-btn.active { color: var(--fg); background: var(--surface-3); }
.icon-btn:disabled { opacity: 0.4; cursor: default; }
.theme-btn[data-pref="light"], .theme-btn[data-pref="dark"] { color: var(--fg); }
.input, .textarea, .select {
  width: 100%; border: 1px solid var(--line-strong); border-radius: 7px;
  background: var(--bg); color: var(--fg); padding: 6px 9px; outline: none; min-width: 0;
}
.input { height: 30px; }
.textarea { resize: vertical; min-height: 64px; line-height: 1.5; display: block; }
.input:focus, .textarea:focus, .select:focus { border-color: color-mix(in srgb, var(--ring) 70%, var(--line-strong)); box-shadow: 0 0 0 3px color-mix(in srgb, var(--ring) 16%, transparent); }
.input::placeholder, .textarea::placeholder { color: color-mix(in srgb, var(--muted-fg) 75%, transparent); }
.select { height: 28px; padding: 0 6px; }
.seg { display: inline-flex; background: var(--surface-2); border-radius: 7px; padding: 2px; gap: 2px; flex: none; }
.seg button { border: 0; background: transparent; padding: 0 9px; height: 22px; border-radius: 5px; cursor: pointer; color: var(--muted-fg); font-size: 12px; display: inline-flex; align-items: center; gap: 5px; }
.seg button:hover:not(:disabled) { color: var(--fg); }
.seg button.on { background: var(--bg); color: var(--fg); box-shadow: 0 1px 2px rgba(0,0,0,.12), 0 0 0 1px var(--line); font-weight: 500; }
.seg button:disabled { opacity: .45; cursor: default; }
.checkbox { display: inline-flex; align-items: center; gap: 6px; cursor: pointer; user-select: none; font-size: 12px; color: var(--muted-fg); flex-wrap: wrap; }
.checkbox input, .menu-item input { margin: 0; accent-color: var(--primary); }
.kbd { font-family: var(--mono); font-size: 10.5px; border: 1px solid var(--line-strong); border-bottom-width: 2px; border-radius: 4px; padding: 0 4px; color: var(--muted-fg); background: var(--bg); }
.btn-kbd { margin-left: 2px; font-family: var(--mono); font-size: 10.5px; font-weight: 450; opacity: .72; letter-spacing: .02em; }
.badge-who-wrap { display: inline-flex; min-width: 0; white-space: pre; font-weight: 450; opacity: .92; }
.badge-who { max-width: 130px; overflow: hidden; text-overflow: ellipsis; }
.top-status { display: inline-flex; align-items: center; gap: 4px; flex: none; }
.rail-row.rail-status { flex-wrap: wrap; gap: 4px 6px; padding-top: 3px; padding-bottom: 3px; }
.badge.status-unresolved { gap: 3px; padding: 0 6px; font-variant-numeric: tabular-nums; }
.badge.review-also { padding: 0 6px; }
.count { display: inline-block; min-width: 18px; padding: 0 5px; border-radius: 999px; background: var(--surface-3); color: var(--muted-fg); font-size: 11px; line-height: 16px; text-align: center; font-weight: 500; }
.count.on-primary { background: rgba(255,255,255,.22); color: inherit; }

/* ---------------- badges & tones ---------------- */
.badge {
  display: inline-flex; align-items: center; gap: 4px; height: 20px; padding: 0 7px;
  border-radius: 999px; font-size: 11.5px; font-weight: 500; white-space: nowrap;
  border: 1px solid var(--line-strong); color: var(--muted-fg); background: var(--surface);
}
.badge.big { height: 24px; padding: 0 10px; font-size: 12px; }
.badge.state-open, .badge.state-merged, .badge.state-closed, .badge.state-draft { border: 0; color: #fff; }
.badge.state-open { background: var(--green); }
.badge.state-merged { background: var(--purple); }
.badge.state-closed { background: var(--red); }
.badge.state-draft { background: color-mix(in srgb, var(--muted-fg) 85%, var(--bg)); }
.state-icon { display: inline-flex; align-items: center; flex: none; }
.state-icon.state-open, .tl-dot.state-open { color: var(--green); }
.state-icon.state-merged, .tl-dot.state-merged { color: var(--purple); }
.state-icon.state-closed, .tl-dot.state-closed { color: var(--red); }
.state-icon.state-draft { color: var(--muted-fg); }
.tone-success { color: var(--green); }
.tone-failure { color: var(--red); }
.tone-pending { color: var(--yellow); }
.tone-muted, .tone-none, .tone-neutral { color: var(--muted-fg); }
.badge.tone-success, .note.tone-success { border-color: color-mix(in srgb, var(--green) 30%, transparent); background: color-mix(in srgb, var(--green) 9%, transparent); }
.badge.tone-failure, .note.tone-failure { border-color: color-mix(in srgb, var(--red) 30%, transparent); background: color-mix(in srgb, var(--red) 9%, transparent); }
.badge.tone-pending, .note.tone-pending { border-color: color-mix(in srgb, var(--yellow) 30%, transparent); background: color-mix(in srgb, var(--yellow) 9%, transparent); }
.c-green, .c-add { color: var(--green); }
.c-red, .c-del { color: var(--red); }
.c-purple { color: var(--purple); }
.c-yellow { color: var(--yellow); }
.adds { color: var(--green); font-family: var(--mono); font-size: 11.5px; }
.dels { color: var(--red); font-family: var(--mono); font-size: 11.5px; }
.stat { display: inline-flex; gap: 6px; font-family: var(--mono); font-size: 11.5px; flex: none; white-space: nowrap; }
.badge.stat-badge { gap: 5px; }
.badge.stat-badge .stat { font-size: inherit; }
/* lines by kind of file: the implementation lines, a dotted underline when there is more, and
   the hover card with every category (Linear-style) */
.dstat { align-items: baseline; border-radius: 4px; }
.dstat[tabindex] { cursor: default; }
.dstat[tabindex]:focus-visible { outline: 2px solid var(--ring); outline-offset: 2px; }
.dstat.partial > .c-add, .dstat.partial > .c-del { text-decoration: underline dotted; text-decoration-color: color-mix(in srgb, currentColor 55%, transparent); text-decoration-thickness: 1px; text-underline-offset: 3px; }
.dstat-tag { align-self: center; font-family: var(--sans); font-size: 10.5px; line-height: 16px; padding: 0 5px; border-radius: 4px; color: var(--muted-fg); background: var(--surface-2); }
.dsc {
  position: fixed; z-index: 1000; min-width: 250px; max-width: calc(100vw - 16px); padding: 9px 11px 8px;
  background-color: var(--pop-base); background-image: linear-gradient(var(--pop), var(--pop)); color: var(--pop-fg);
  border: 1px solid var(--line-strong); border-radius: 9px; box-shadow: var(--shadow);
  font-size: 12px; line-height: 1.35; pointer-events: none; animation: pop-in .1s ease-out; text-align: left;
}
.dsc-title { font-size: 11px; font-weight: 500; color: var(--muted-fg); margin: 0 0 5px; }
.dsc-grid { display: grid; grid-template-columns: minmax(0, 1fr) auto auto auto; column-gap: 14px; row-gap: 3px; align-items: baseline; }
.dsc-row { display: contents; }
.dsc-name { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.dsc-files { color: var(--muted-fg); font-size: 11.5px; text-align: right; white-space: nowrap; }
.dsc-add, .dsc-del { font-family: var(--mono); font-size: 11.5px; text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
.dsc-sep { grid-column: 1 / -1; height: 1px; background: var(--line); margin: 3px 0 2px; }
.dsc-total .dsc-name { font-weight: 560; }
.dsc-total .dsc-files { color: var(--pop-fg); }
.dsc-foot { margin-top: 7px; padding-top: 6px; border-top: 1px solid var(--line); font-size: 11px; color: var(--muted-fg); max-width: 300px; }
/* the Diff's filter by kind of file */
.cat-filter { display: inline-flex; align-items: center; gap: 2px; padding: 2px; border-radius: 7px; background: var(--surface-2); flex: none; }
.cat-filter button { height: 22px; padding: 0 8px; border: 0; border-radius: 5px; background: transparent; color: var(--muted-fg); font-size: 11.5px; cursor: pointer; display: inline-flex; align-items: center; gap: 5px; white-space: nowrap; }
.cat-filter button:hover { color: var(--fg); }
.cat-filter button.on { background: var(--bg); color: var(--fg); box-shadow: 0 1px 2px rgba(15, 23, 42, 0.08); }
.cat-filter button:focus-visible { outline: 2px solid var(--ring); outline-offset: -1px; }
.cat-filter .count { font-size: 10.5px; color: var(--muted-fg); }
.filter-empty { display: flex; flex-direction: column; align-items: center; gap: 10px; }
/* the overview rail: a category row opens the Diff filtered; its chevron shows the files */
.rail-cat { display: flex; align-items: center; gap: 2px; border-radius: 6px; }
.rail-cat:hover { background: var(--surface-2); }
.rail-cat .rail-row:hover { background: transparent; }
.rail-cat .rail-fold { width: 22px; height: 28px; padding: 0; justify-content: center; flex: none; }
.rail-cat .rail-row.clickable:not(.rail-fold) { flex: 1; padding-left: 2px; }
/* the Batch Hub's sum of the PRs shown */
.bh-sum { display: inline-flex; align-items: center; gap: 6px; font-size: 11.5px; color: var(--muted-fg); flex: none; }
.prv.compact .bh-sum > span:first-child { display: none; }
.avatar {
  display: inline-flex; align-items: center; justify-content: center; flex: none;
  border-radius: 50%; color: #fff; font-weight: 600; letter-spacing: -0.02em;
  background: hsl(var(--av-h) 42% 50%);
}
.avatar.team { width: 18px; height: 18px; background: var(--surface-3); color: var(--muted-fg); }
.diffbar { display: inline-flex; gap: 1px; }
.diffbar i { width: 7px; height: 7px; border-radius: 1px; background: var(--line-strong); display: inline-block; }
.diffbar i.a { background: var(--green); }
.diffbar i.d { background: var(--red); }
.branch { font-family: var(--mono); font-size: 11px; background: var(--surface-2); border-radius: 5px; padding: 1px 6px; color: var(--fg); max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; display: inline-block; vertical-align: bottom; }
.branch-btn { display: inline-flex; align-items: center; gap: 4px; padding: 0 5px; border: 1px solid transparent; cursor: pointer; font-family: var(--mono); font-size: 11px; line-height: inherit; min-width: 0; text-align: left; transition: border-color .12s, background .12s; }
.branch-btn .branch-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.branch-btn .branch-copy { display: inline-flex; flex: none; color: var(--muted-fg); opacity: .55; transition: opacity .12s, color .12s; }
.branch-btn:hover { background: var(--surface-3); border-color: var(--line-strong); }
.branch-btn:hover .branch-copy, .branch-btn:focus-visible .branch-copy { opacity: 1; color: var(--fg); }
.branch-btn:focus-visible { outline: none; border-color: var(--muted-fg); }
.branch-btn.copied .branch-copy { opacity: 1; color: var(--green); }
/* Where a merge goes: head → base, the target pill stronger so develop / main / a stacked branch reads at a glance. */
.branch-flow { display: inline-flex; align-items: center; gap: 5px; min-width: 0; max-width: 100%; line-height: 18px; }
.branch-flow .branch { min-width: 36px; border: 1px solid transparent; line-height: 16px; }
.branch-flow .bf-head { flex: 0 1 auto; color: var(--muted-fg); border-color: var(--line); }
.branch-flow .bf-base { flex: none; max-width: 50%; color: var(--fg); font-weight: 600; background: color-mix(in srgb, var(--primary) 11%, var(--bg)); border-color: color-mix(in srgb, var(--primary) 30%, transparent); }
.branch-flow .bf-arrow { flex: none; color: var(--muted-fg); font-size: 12px; }
.merge-flow { display: flex; min-width: 0; margin: 0 0 8px; }
.sha { font-family: var(--mono); font-size: 11px; color: var(--muted-fg); background: var(--surface-2); border-radius: 5px; padding: 1px 6px; border: 0; cursor: pointer; flex: none; }
button.sha:hover { color: var(--fg); background: var(--surface-3); }
.label-chip { display: inline-flex; align-items: center; height: 20px; padding: 0 8px; border: 1px solid var(--line-strong); border-radius: 999px; font-size: 11.5px; color: var(--muted-fg); }

/* file-type icons (inline SVG; color per kind, light and dark tints) */
.ficon { display: inline-flex; align-items: center; justify-content: center; flex: none; width: 16px; height: 16px; color: var(--fi, var(--muted-fg)); }
.ficon svg { display: block; width: 100%; height: 100%; overflow: visible; }
.ficon text { font-family: var(--sans); fill: #fff; }
.ficon .ink { fill: #fff; }
.fk-js text { fill: #1f2328; }
.fk-vue .ink { fill: #2c3e50; }
.fk-py .a { fill: var(--fi-py-a); } .fk-py .b { fill: var(--fi-py-b); } .fk-py .eye { fill: var(--bg); }
.fk-ts { --fi: var(--fi-ts); } .fk-js { --fi: var(--fi-js); } .fk-tsx { --fi: var(--fi-tsx); } .fk-jsx { --fi: var(--fi-jsx); } .fk-json { --fi: var(--fi-json); } .fk-yaml { --fi: var(--fi-yaml); } .fk-md { --fi: var(--fi-md); } .fk-mdx { --fi: var(--fi-mdx); } .fk-css { --fi: var(--fi-css); } .fk-scss { --fi: var(--fi-scss); } .fk-html { --fi: var(--fi-html); } .fk-xml { --fi: var(--fi-xml); } .fk-sql { --fi: var(--fi-sql); } .fk-sh { --fi: var(--fi-sh); } .fk-go { --fi: var(--fi-go); } .fk-rs { --fi: var(--fi-rs); } .fk-rb { --fi: var(--fi-rb); } .fk-java { --fi: var(--fi-java); } .fk-kt { --fi: var(--fi-kt); } .fk-swift { --fi: var(--fi-swift); } .fk-php { --fi: var(--fi-php); } .fk-c { --fi: var(--fi-c); } .fk-cpp { --fi: var(--fi-cpp); } .fk-cs { --fi: var(--fi-cs); } .fk-vue { --fi: var(--fi-vue); } .fk-svelte { --fi: var(--fi-svelte); } .fk-docker { --fi: var(--fi-docker); } .fk-config { --fi: var(--fi-config); } .fk-env { --fi: var(--fi-env); } .fk-lock { --fi: var(--fi-lock); } .fk-image { --fi: var(--fi-image); } .fk-git { --fi: var(--fi-git); } .fk-node { --fi: var(--fi-node); } .fk-api { --fi: var(--fi-api); } .fk-text { --fi: var(--fi-text); } .fk-file { --fi: var(--fi-file); }

/* ---------------- toasts & states ---------------- */
.toasts { position: fixed; right: 12px; bottom: 12px; display: flex; flex-direction: column; gap: 8px; z-index: 1000; max-width: min(420px, calc(100vw - 24px)); }
.toast { display: flex; align-items: center; gap: 8px; padding: 8px 8px 8px 12px; border-radius: 9px; background: var(--pop); color: var(--pop-fg); border: 1px solid var(--line-strong); box-shadow: var(--shadow); font-size: 12.5px; animation: pop-in .14s ease-out; }
.toast-text { flex: 1; min-width: 0; }
.toast-count { flex: none; padding: 1px 6px; border-radius: 999px; background: var(--line-strong); font-size: 11px; font-variant-numeric: tabular-nums; }
.toast-count[hidden] { display: none; }
.toast-success .icon:first-child { color: var(--green); }
.toast-error .icon:first-child { color: var(--red); }
/* Floating surfaces slide in but never fade: a first frame (or a screenshot) is never see-through. */
@keyframes pop-in { from { transform: translateY(4px); } to { transform: none; } }
@media (prefers-reduced-motion: reduce) { .pop, .ap-pop, .mode-pop, .mention-menu, .toast { animation: none !important; } }
.empty { padding: 32px 16px; text-align: center; color: var(--muted-fg); }
.empty .icon { color: var(--muted-fg); margin-bottom: 6px; }
.error-box { margin: 12px; padding: 10px 12px; border: 1px solid color-mix(in srgb, var(--red) 35%, transparent); background: color-mix(in srgb, var(--red) 7%, var(--bg)); border-radius: 8px; color: var(--fg); white-space: pre-wrap; word-break: break-word; }
.spinner { width: 14px; height: 14px; border-radius: 50%; border: 2px solid var(--line-strong); border-top-color: var(--primary); animation: spin .8s linear infinite; display: inline-block; flex: none; }
.spinner.sm { width: 11px; height: 11px; border-width: 1.5px; }
@keyframes spin { to { transform: rotate(360deg); } }
.skeleton { height: 12px; border-radius: 4px; background: linear-gradient(90deg, var(--surface-2), var(--surface-3), var(--surface-2)); background-size: 200% 100%; animation: shimmer 1.2s infinite; margin: 6px 0; }
@keyframes shimmer { from { background-position: 200% 0; } to { background-position: -200% 0; } }
.activity { font-size: 11.5px; color: var(--muted-fg); display: flex; align-items: center; gap: 6px; }

/* ---------------- PR list (panel) ---------------- */
.app { height: 100vh; display: flex; flex-direction: column; min-height: 0; }
.list-head { padding: 10px 10px 8px; border-bottom: 1px solid var(--line); display: flex; flex-direction: column; gap: 8px; flex: none; background: var(--bg); }
.list-title { font-weight: 600; font-size: 13px; display: flex; align-items: center; gap: 6px; }
.field { position: relative; display: flex; flex: 1 1 auto; min-width: 0; }
.field > .icon { position: absolute; left: 9px; top: 50%; transform: translateY(-50%); color: var(--muted-fg); pointer-events: none; }
.field > .input { padding-left: 28px; }
.open-bar { display: flex; align-items: center; gap: 6px; min-width: 0; }
.open-bar .input { height: 32px; border-color: color-mix(in srgb, var(--primary) 28%, var(--line-strong)); }
.open-bar .btn { height: 32px; padding: 0 12px; }
.open-bar .icon-btn { width: 32px; height: 32px; border-color: var(--line-strong); background: var(--surface); color: var(--fg); }
.open-bar .icon-btn:hover:not(:disabled) { background: var(--surface-3); }
.list-filters { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; min-width: 0; }
.list-filters .field { flex: 1 1 240px; }
.list-title-text { white-space: nowrap; flex: none; }
.list-title .follow, .list-title .follow .ellipsis { min-width: 0; white-space: nowrap; }
.list-foot { white-space: nowrap; }
.account { font-size: 11.5px; color: var(--muted-fg); display: inline-flex; align-items: center; gap: 3px; min-width: 0; max-width: 45%; flex: none; white-space: nowrap; }
.account:empty { display: none; }
.account-select { appearance: none; field-sizing: content; min-width: 0; height: 24px; padding: 0 18px 0 5px; border: 1px solid transparent; border-radius: 6px; background: transparent; color: inherit; font: inherit; text-overflow: ellipsis; cursor: pointer; }
.account-select + * { margin-left: -18px; pointer-events: none; opacity: 0; flex: none; }
.account:hover .account-select + *, .account-select:focus-visible + * { opacity: 1; }
.account-select:hover, .account-select:focus-visible { border-color: var(--line-strong); background: var(--bg); color: var(--fg); }
.follow { font-size: 11px; color: var(--muted-fg); display: inline-flex; align-items: center; gap: 3px; }
.follow.on { color: var(--primary); }
.follow-short { display: none; }
@media (max-width: 300px) { .follow-long { display: none; } .follow-short { display: inline; } }
.list-body { flex: 1; overflow: auto; min-height: 0; }
.pr-row { display: flex; gap: 9px; padding: 9px 10px; border-bottom: 1px solid var(--line); cursor: pointer; position: relative; }
.pr-row:hover { background: var(--surface); }
.pr-row.active { background: color-mix(in srgb, var(--primary) 9%, transparent); }
.pr-row .state-icon { margin-top: 2px; }
.pr-title { font-weight: 500; line-height: 1.35; word-break: break-word; }
.pr-meta { margin-top: 3px; color: var(--muted-fg); font-size: 11.5px; display: flex; flex-wrap: wrap; gap: 4px 8px; align-items: center; }
.pr-badges { margin-top: 5px; display: flex; flex-wrap: wrap; gap: 4px; align-items: center; }
.pr-actions { position: absolute; right: 6px; top: 6px; display: none; gap: 2px; background: var(--pop); border: 1px solid var(--line-strong); border-radius: 8px; padding: 1px; box-shadow: var(--shadow); }
.pr-row:hover .pr-actions, .pr-row:focus-within .pr-actions { display: flex; }
.list-foot { flex: none; border-top: 1px solid var(--line); padding: 6px 10px; display: flex; align-items: center; gap: 8px; font-size: 11.5px; color: var(--muted-fg); }

/* ---------------- PR view: header ---------------- */
.prv { height: 100vh; display: flex; flex-direction: column; min-height: 0; }
.prv-top { flex: none; height: 44px; display: flex; align-items: center; gap: 8px; padding: 0 12px 0 14px; border-bottom: 1px solid var(--line); min-width: 0; }
.top-title { font-weight: 560; font-size: 13.5px; min-width: 0; flex: 0 1 auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; letter-spacing: -0.005em; }
.top-ref { font-size: 11.5px; color: var(--muted-fg); white-space: nowrap; flex: none; }
.prv-nav { flex: none; min-height: 44px; display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; padding: 7px 12px 7px 14px; border-bottom: 1px solid var(--line); min-width: 0; }
.pill-tabs { display: inline-flex; background: var(--surface-2); border-radius: 8px; padding: 2px; gap: 2px; flex: none; }
.pill-tab { height: 26px; padding: 0 12px; border: 0; border-radius: 6px; background: transparent; color: var(--muted-fg); cursor: pointer; font-weight: 500; font-size: 12.5px; display: inline-flex; align-items: center; gap: 6px; }
.pill-tab:hover { color: var(--fg); }
.pill-tab.on { background: var(--bg); color: var(--fg); box-shadow: 0 1px 2px rgba(0,0,0,.12), 0 0 0 1px var(--line); }
.split-btn { display: inline-flex; }
.split-btn > .btn:first-child { border-top-right-radius: 0; border-bottom-right-radius: 0; }
.split-btn > .btn.caret { border-top-left-radius: 0; border-bottom-left-radius: 0; padding: 0 6px; border-left: 1px solid rgba(255,255,255,.22); }
.merged-pill { background: color-mix(in srgb, var(--purple) 12%, transparent); color: var(--purple); border-color: color-mix(in srgb, var(--purple) 30%, transparent); cursor: default; }
.closed-pill { background: color-mix(in srgb, var(--red) 10%, transparent); color: var(--red); border-color: color-mix(in srgb, var(--red) 28%, transparent); cursor: default; }
.agent-btn.on { background: color-mix(in srgb, var(--purple) 13%, var(--bg)); color: var(--purple); border-color: color-mix(in srgb, var(--purple) 35%, transparent); }
.agent-btn.on:hover:not(:disabled) { background: color-mix(in srgb, var(--purple) 18%, var(--bg)); }

/* popovers & menus */
.pop-anchor { position: relative; display: inline-flex; }
.pop {
  position: absolute; top: calc(100% + 6px); right: 0; z-index: 60; width: min(420px, calc(100vw - 24px));
  background-color: var(--pop-base); background-image: linear-gradient(var(--pop), var(--pop)); color: var(--pop-fg); border: 1px solid var(--line-strong); border-radius: 10px;
  box-shadow: var(--shadow); padding: 14px; animation: pop-in .12s ease-out; text-align: left; font-weight: 400;
}
.pop h4 { margin: 0 0 6px; font-size: 13.5px; font-weight: 600; }
.menu { padding: 4px; width: 300px; }
.commits-menu { left: 0; right: auto; width: min(420px, calc(100vw - 24px)); max-height: 380px; overflow: auto; }
.options-menu { width: 230px; }
.menu-item { display: flex; align-items: center; gap: 8px; width: 100%; min-height: 30px; padding: 6px 8px; border: 0; background: transparent; border-radius: 6px; text-align: left; cursor: pointer; font-size: 12.5px; color: var(--pop-fg); }
.menu-item:hover { background: var(--surface-2); }
.menu-item.on { font-weight: 500; }
.menu-check { width: 14px; flex: none; color: var(--primary); display: inline-flex; }
.menu-sep { height: 1px; background: var(--line); margin: 4px 2px; }
.field-label { display: block; font-size: 11.5px; color: var(--muted-fg); margin: 10px 0 4px; font-weight: 500; }
.note { display: flex; gap: 6px; align-items: center; font-size: 12px; padding: 6px 9px; border-radius: 7px; margin-top: 8px; border: 1px solid transparent; }
.merge-pop .textarea { min-height: 72px; }
.merge-pop .merge-del { display: flex; flex-wrap: nowrap; align-items: flex-start; margin-top: 10px; line-height: 1.6; }
.merge-pop .merge-del > span { min-width: 0; }
.merge-pop .merge-del input { margin-top: 4px; flex: none; }
.review-pop { width: min(460px, calc(100vw - 24px)); }
.radios { display: flex; flex-direction: column; gap: 2px; margin-top: 10px; }
.radio { display: flex; gap: 10px; align-items: flex-start; padding: 7px 9px; cursor: pointer; border-radius: 8px; border: 1px solid transparent; }
.radio:hover { background: var(--surface); }
.radio.on { background: var(--surface); border-color: var(--line-strong); }
.radio.disabled { opacity: .5; cursor: default; }
.radio input { margin: 3px 0 0; accent-color: var(--primary); }
.radio > .icon { margin-top: 2px; color: var(--muted-fg); }
.radio.on > .icon { color: var(--fg); }
.radio-title { font-weight: 500; }
.radio .desc { font-size: 11.5px; color: var(--muted-fg); }
.pending-list { max-height: 180px; overflow: auto; border: 1px solid var(--line); border-radius: 8px; }
.pending-item { display: flex; gap: 8px; align-items: center; padding: 6px 8px; font-size: 12px; }
.pending-item + .pending-item { border-top: 1px solid var(--line); }

/* ---------------- PR view: body ---------------- */
.prv-body { flex: 1; display: flex; min-height: 0; position: relative; }
.prv-main { flex: 1; min-width: 0; overflow: auto; position: relative; }
.prv-main.diff-mode { overflow: hidden; }
.prv-resizer { width: 5px; margin-left: -2px; flex: none; cursor: col-resize; position: relative; z-index: 5; border-left: 1px solid var(--line); }
.prv-resizer:hover, .prv-resizer.drag { border-left-color: var(--primary); box-shadow: inset 2px 0 0 color-mix(in srgb, var(--primary) 40%, transparent); }
.prv-chat { flex: none; display: flex; flex-direction: column; min-height: 0; min-width: 300px; background: var(--surface); color: var(--card-fg); }
.prv.compact .prv-chat { position: absolute; right: 0; top: 0; bottom: 0; z-index: 40; width: min(440px, 100%); min-width: 0; border-left: 1px solid var(--line-strong); box-shadow: var(--shadow); animation: slide-in .16s ease-out; }
@keyframes slide-in { from { transform: translateX(16px); opacity: 0; } to { transform: none; opacity: 1; } }

/* ---------------- Overview ---------------- */
.ov { display: grid; grid-template-columns: minmax(0, 1fr) 290px; min-height: 100%; }
.ov.rail-collapsed { grid-template-columns: minmax(0, 1fr) 40px; }
.ov.rail-collapsed .rail-inner { display: none; }
.prv.compact .ov { grid-template-columns: minmax(0, 1fr); }
.prv.compact .ov-rail { border-left: 0; border-top: 1px solid var(--line); }
.prv.compact .rail-toggle { display: none; }
.ov-empty { padding: 20px; }
.ov-main { width: 100%; max-width: 880px; margin: 0 auto; padding: 30px 40px 80px; min-width: 0; }
.prv.compact .ov-main { padding: 18px 16px 50px; }
.ov-title { font-size: 22px; font-weight: 560; line-height: 1.3; letter-spacing: -0.015em; margin: 0 0 10px; word-break: break-word; }
.ov-num { color: var(--muted-fg); font-weight: 400; }
.ov-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; font-size: 12.5px; color: var(--fg); }
.ov-meta .sep { color: var(--muted-fg); }
.labels { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 10px; }
.ov-section { margin-top: 30px; }
.ov-head + .ov-section { margin-top: 22px; padding-top: 22px; border-top: 1px solid var(--line); }
.ov-body { font-size: 13.5px; }
.ov-h { font-size: 13px; font-weight: 560; margin: 0 0 10px; display: flex; align-items: center; gap: 8px; letter-spacing: -0.005em; }
.commit-list { border: 1px solid var(--line); border-radius: 9px; overflow: hidden; }
.commit-row + .commit-row { border-top: 1px solid var(--line); }
.commit-row:hover { background: var(--surface); }
.commit-line { display: flex; align-items: center; gap: 8px; padding: 7px 10px; font-size: 12.5px; min-width: 0; }
.commit-title { background: none; border: 0; padding: 0; color: var(--fg); cursor: pointer; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; flex: 0 1 auto; text-align: left; }
.commit-title:hover { color: var(--primary); }
.commit-author { max-width: 140px; flex: 0 1 auto; min-width: 0; }
.commit-date { white-space: nowrap; flex: none; }
.ov-main { container-type: inline-size; }
@container (max-width: 520px) { .commit-author { display: none; } }
.commit-body { margin: 0; padding: 0 12px 10px 32px; font: 11.5px/1.55 var(--mono); color: var(--muted-fg); white-space: pre-wrap; word-break: break-word; }
.timeline { display: flex; flex-direction: column; gap: 14px; position: relative; }
.tl-event { display: flex; align-items: center; gap: 8px; color: var(--fg); font-size: 12.5px; flex-wrap: wrap; }
.tl-event > span:not(.tl-dot):not(.muted):not(.branch) { color: var(--muted-fg); }
.tl-dot { width: 22px; height: 22px; border-radius: 50%; display: inline-flex; align-items: center; justify-content: center; background: var(--surface-2); flex: none; color: var(--muted-fg); }
.tl-dot.c-green { color: var(--green); } .tl-dot.c-red { color: var(--red); }
.tl-card { border: 1px solid var(--line); border-radius: 9px; background: var(--surface); }
.tl-card.indent { margin: 8px 0 0 30px; padding: 10px 12px; }
.tl-threads { border: 1px solid var(--line); border-radius: 9px; padding: 6px 8px; margin-bottom: 16px; }
.tl-threads-head { display: flex; align-items: center; gap: 8px; font-size: 12px; padding: 2px 2px 6px; }
.tl-threads-head b { font-weight: 560; }
.thread-link { display: flex; gap: 8px; align-items: center; width: 100%; padding: 5px 4px; border: 0; background: transparent; border-radius: 6px; cursor: pointer; font-size: 12.5px; text-align: left; }
.thread-link:hover { background: var(--surface-2); }
.ov-composer { margin-top: 18px; border: 1px solid var(--line-strong); border-radius: 10px; padding: 8px; background: var(--bg); }
.ov-composer:focus-within { border-color: color-mix(in srgb, var(--ring) 60%, var(--line-strong)); box-shadow: 0 0 0 3px color-mix(in srgb, var(--ring) 12%, transparent); }
.ov-composer .textarea { border: 0; box-shadow: none; padding: 4px; background: transparent; min-height: 56px; resize: none; }
.ov-composer .preview { min-height: 56px; padding: 4px; }

.ov-rail { border-left: 1px solid var(--line); position: relative; min-width: 0; }
.rail-inner { position: sticky; top: 0; padding: 20px 16px 30px; }
.rail-toggle { position: absolute; top: 10px; right: 8px; z-index: 2; }
.ov.rail-collapsed .rail-toggle { right: 8px; }
.rail-section { margin-bottom: 20px; }
.rail-h { display: flex; align-items: center; gap: 8px; font-size: 11.5px; font-weight: 500; color: var(--muted-fg); margin: 0 0 6px 6px; }
.rail-row { display: flex; align-items: center; gap: 8px; min-height: 28px; font-size: 12.5px; padding: 0 6px; border-radius: 6px; width: 100%; border: 0; background: transparent; text-align: left; color: var(--fg); min-width: 0; }
.rail-row.clickable { cursor: pointer; }
.rail-row.clickable:hover { background: var(--surface-2); }
.reviewer-state { display: inline-flex; align-items: center; gap: 4px; font-size: 11.5px; flex: none; }
.rail-checks { padding: 2px 0 6px 26px; }
.check-list { display: flex; flex-direction: column; }
.check-item { display: flex; align-items: center; gap: 8px; padding: 3px 2px; font-size: 12px; min-width: 0; }
.check-item .name { flex: 1; min-width: 0; }
.check-item.failed { cursor: pointer; border-radius: 6px; padding: 3px 4px; margin: 0 -2px; }
.check-item.failed:hover, .check-item.failed.open { background: var(--surface-2); }
.check-item.failed:focus-visible { outline: 2px solid var(--primary); outline-offset: -2px; }
.check-log-ic { display: inline-flex; color: var(--muted-fg); }
.check-item.failed:hover .check-log-ic { color: var(--fg); }
.check-entry { display: flex; flex-direction: column; }
.check-log { margin: 4px 0 8px; border: 1px solid var(--line); border-radius: 8px; background: var(--bg); overflow: hidden; }
.check-log-head { display: flex; align-items: center; gap: 6px; padding: 6px 8px; border-bottom: 1px solid var(--line); background: var(--surface); min-width: 0; }
.check-log-body { margin: 0; padding: 8px 10px; max-height: 320px; overflow: auto; font-size: 11px; line-height: 1.5; white-space: pre; tab-size: 4; color: var(--fg); }
.check-log-note { display: flex; align-items: center; gap: 6px; padding: 8px 10px; font-size: 12px; }
.checks-pop { width: min(520px, calc(100vw - 24px)); max-height: min(70vh, 560px); overflow: auto; }
.checks-pop h4 { display: flex; align-items: center; gap: 6px; }
.checks-anchor .badge { font: inherit; font-size: 11.5px; }
/* Ready for review / Convert to draft under the Status badges. */
.rail-row.rail-draft { padding-top: 2px; padding-bottom: 4px; }
.rail-draft .draft-btn { gap: 5px; }
.rail-files { padding: 0 0 4px 18px; }
.rail-file { display: flex; align-items: center; gap: 7px; width: 100%; height: 26px; padding: 0 6px; border: 0; background: transparent; border-radius: 6px; cursor: pointer; font-size: 12px; text-align: left; color: var(--fg); min-width: 0; }
.rail-file:hover { background: var(--surface-2); }

/* ---------------- Diff tab ---------------- */
.diff-view { display: flex; flex-direction: column; height: 100%; min-height: 0; }
.diff-toolbar { flex: none; min-height: 40px; display: flex; flex-wrap: wrap; align-items: center; gap: 4px 6px; padding: 7px 12px; border-bottom: 1px solid var(--line); min-width: 0; }
.tb-btn { height: 26px; padding: 0 8px; border: 1px solid transparent; border-radius: 6px; background: transparent; color: var(--muted-fg); display: inline-flex; gap: 6px; align-items: center; font-size: 12.5px; cursor: pointer; white-space: nowrap; min-width: 0; }
.tb-btn:hover { background: var(--surface-2); color: var(--fg); }
.tb-btn.on { color: var(--fg); background: var(--surface-2); }
.tb-progress { display: inline-flex; align-items: center; gap: 6px; margin-left: 4px; }
.progress { height: 4px; width: 64px; background: var(--surface-3); border-radius: 3px; overflow: hidden; display: inline-block; }
.progress > i { display: block; height: 100%; background: var(--green); border-radius: 3px; transition: width .2s; }
/* Narrow panels keep the count ("1/4") and drop the bar, so the toolbar fits on one line at 520px. */
@media (max-width: 560px) { .tb-progress .progress { display: none; } }
.tb-group { display: inline-flex; align-items: center; gap: 1px; margin-right: 4px; }
.tb-label { display: inline-flex; align-items: center; gap: 5px; font-size: 12px; color: var(--muted-fg); padding: 0 4px; white-space: nowrap; }
.diff-body { flex: 1; display: flex; min-height: 0; }
.files-tree { width: 260px; flex: none; border-right: 1px solid var(--line); overflow: auto; padding: 8px 6px; }
.tree-card { border: 1px solid var(--line); border-radius: 9px; max-height: 240px; overflow: auto; padding: 4px; margin-bottom: 12px; }
.tree { display: flex; flex-direction: column; gap: 1px; }
.tree-item { display: flex; align-items: center; gap: 6px; width: 100%; height: 26px; padding: 0 8px; border: 0; background: transparent; border-radius: 6px; cursor: pointer; font-size: 12.5px; white-space: nowrap; color: var(--fg); text-align: left; flex: none; }
.tree-item:hover { background: var(--surface-2); }
.tree-item.dir { color: var(--muted-fg); }
.tree-item.sel { background: color-mix(in srgb, var(--primary) 12%, transparent); }
.tree-item .nm { overflow: hidden; text-overflow: ellipsis; flex: 1; min-width: 0; }
.tree-item.viewed .nm { color: var(--muted-fg); }
.tree-item.st-deleted .nm { text-decoration: line-through; text-decoration-color: color-mix(in srgb, var(--red) 60%, transparent); }
.tree-badge { display: inline-flex; align-items: center; gap: 2px; font-size: 10.5px; color: var(--yellow); }
.tree-stat { display: inline-flex; gap: 4px; font: 10.5px var(--mono); }
.files-col { flex: 1; min-width: 0; overflow: auto; padding: 0 16px 80px; }
.files-col::before { content: ''; display: block; height: 14px; }
.prv.compact .files-col { padding: 10px 8px 60px; }
.commit-banner { display: flex; align-items: center; gap: 8px; padding: 8px 12px; border: 1px solid color-mix(in srgb, var(--primary) 30%, transparent); background: color-mix(in srgb, var(--primary) 6%, var(--bg)); border-radius: 9px; margin-bottom: 12px; font-size: 12.5px; flex-wrap: wrap; }
.file { border: 1px solid var(--line); border-radius: 10px; margin-bottom: 12px; background: var(--bg); overflow: clip; scroll-margin-top: 8px; box-shadow: var(--shadow-xs); transition: border-color .15s; }
.file:hover { border-color: var(--line-strong); }
.file.orphan { padding: 10px; }
.file-head { position: sticky; top: 0; z-index: 3; display: flex; align-items: center; gap: 8px; min-height: 40px; padding: 4px 8px 4px 6px; background: var(--surface); border-bottom: 1px solid var(--line); min-width: 0; }
.file.collapsed .file-head { border-bottom: 0; }
.file-path { font-size: 12.5px; min-width: 0; display: flex; align-items: baseline; gap: 6px; white-space: nowrap; cursor: pointer; flex: 0 1 auto; overflow: hidden; }
.file-path .dir { color: var(--muted-fg); font-size: 12px; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.file-path b { font-weight: 600; flex: none; max-width: 100%; overflow: hidden; text-overflow: ellipsis; }
.file-path .old { color: var(--muted-fg); text-decoration: line-through; text-decoration-color: color-mix(in srgb, var(--muted-fg) 50%, transparent); }
.fstatus { font-size: 11px; flex: none; }
.ask-file { flex: none; }
.files-col { container-type: inline-size; }
@container (max-width: 640px) { .ask-file .lbl { display: none; } .file-head .reviewed { padding: 0 6px; } }
.reviewed { display: inline-flex; align-items: center; gap: 6px; height: 24px; padding: 0 8px; border: 1px solid var(--line-strong); border-radius: 6px; font-size: 12px; color: var(--muted-fg); cursor: pointer; user-select: none; flex: none; background: var(--bg); }
.reviewed:hover { color: var(--fg); }
.reviewed input { margin: 0; accent-color: var(--green); }
.reviewed.on { color: var(--green); border-color: color-mix(in srgb, var(--green) 35%, transparent); background: color-mix(in srgb, var(--green) 8%, var(--bg)); }
.file-note { padding: 16px; color: var(--muted-fg); text-align: center; font-size: 12.5px; }
.outdated { padding: 10px; border-bottom: 1px solid var(--line); background: var(--surface); display: flex; flex-direction: column; gap: 8px; }
.outdated-title { font-size: 11.5px; color: var(--muted-fg); display: flex; align-items: center; gap: 6px; }

/* ---------------- diff table ---------------- */
.diff-wrap { overflow-x: auto; }
table.diff { width: 100%; border-collapse: collapse; font-family: var(--mono); font-size: 12px; line-height: 20px; table-layout: fixed; tab-size: 4; }
table.diff.nowrap { table-layout: auto; width: max-content; min-width: 100%; }
table.diff col.c-num { width: 48px; }
table.diff td { padding: 0; vertical-align: top; }
table.diff td.num { text-align: right; padding: 0 10px 0 6px; color: color-mix(in srgb, var(--muted-fg) 80%, transparent); user-select: none; font-size: 11px; white-space: nowrap; cursor: pointer; }
table.diff td.num.empty { cursor: default; }
table.diff td.code { white-space: pre-wrap; overflow-wrap: anywhere; word-break: break-word; padding: 0 30px 0 24px; position: relative; color: var(--fg); }
table.diff.nowrap td.code { white-space: pre; overflow-wrap: normal; word-break: normal; }
table.diff td.code.add { background-color: var(--add-bg); }
table.diff td.code.del { background-color: var(--del-bg); }
table.diff td.num.add { background-color: var(--add-num); box-shadow: inset 2px 0 0 var(--green); color: color-mix(in srgb, var(--green) 70%, var(--fg)); }
table.diff td.num.del { background-color: var(--del-num); box-shadow: inset 2px 0 0 var(--red); color: color-mix(in srgb, var(--red) 70%, var(--fg)); }
table.diff.unified td.num + td.num { box-shadow: none; }
table.diff td.empty { background: repeating-linear-gradient(-45deg, transparent 0 5px, color-mix(in srgb, var(--fg) 4%, transparent) 5px 6px), var(--surface); }
table.diff tr.revealed td.code, table.diff tr.revealed td.num { background: color-mix(in srgb, var(--fg) 1.5%, var(--bg)); }
table.diff td.code .ch { border-radius: 0; }
table.diff td.code.add .ch { background: var(--add-word); }
table.diff td.code.del .ch { background: var(--del-word); }
table.diff .ch-s { border-top-left-radius: 3px !important; border-bottom-left-radius: 3px !important; }
table.diff .ch-e { border-top-right-radius: 3px !important; border-bottom-right-radius: 3px !important; }
table.diff .eol { color: var(--red); margin-left: 4px; opacity: .7; font-size: 10px; }
table.diff td.code:hover { background-image: linear-gradient(color-mix(in srgb, var(--fg) 3%, transparent), color-mix(in srgb, var(--fg) 3%, transparent)); }
/* selected lines: the whole row is tinted (gutter and code; one half in split view), with an
   accent bar on the gutter and a hairline on the block's first and last rows */
table.diff td.sel, table.diff td.sel:hover { background-image: linear-gradient(var(--sel), var(--sel)); }
table.diff td.num.sel { color: var(--fg); font-weight: 600; box-shadow: inset 3px 0 0 var(--sel-bar); }
table.diff.unified td.num.sel + td.num.sel { box-shadow: none; }
table.diff td.sel.sel-first, table.diff td.sel.sel-last { background-image: linear-gradient(var(--sel-edge), var(--sel-edge)), linear-gradient(var(--sel), var(--sel)); background-size: 100% 1px, 100% 100%; background-repeat: no-repeat; background-position: 0 0, 0 0; }
table.diff td.sel.sel-last { background-position: 0 100%, 0 0; }
table.diff td.sel.sel-first.sel-last { background-image: linear-gradient(var(--sel-edge), var(--sel-edge)), linear-gradient(var(--sel-edge), var(--sel-edge)), linear-gradient(var(--sel), var(--sel)); background-size: 100% 1px, 100% 1px, 100% 100%; background-position: 0 0, 0 100%, 0 0; }
.lb { position: absolute; top: 1px; width: 18px; height: 18px; border-radius: 5px; border: 0; padding: 0; display: none; align-items: center; justify-content: center; cursor: pointer; z-index: 2; }
.lb.plus { left: 3px; background: var(--primary); color: var(--primary-fg); box-shadow: 0 1px 3px rgba(0,0,0,.25); }
.lb.ask { right: 6px; background: var(--surface-3); color: var(--purple); }
.lb.ask:hover { background: var(--purple); color: #fff; }
td.code:hover > .lb { display: inline-flex; }
.lb.plus:hover { transform: scale(1.1); }
table.diff tr.gap td { background: var(--hunk-bg); height: 30px; vertical-align: middle; border-top: 1px solid var(--line); border-bottom: 1px solid var(--line); }
table.diff tr.gap:first-child td { border-top: 0; }
.gap-gutter { padding: 0 !important; }
.gap-btn { width: 100%; height: 30px; border: 0; background: transparent; color: var(--muted-fg); cursor: pointer; display: flex; align-items: center; justify-content: center; }
.gap-btn:hover { color: var(--primary); background: color-mix(in srgb, var(--primary) 10%, transparent); }
.gap-inner { display: flex; align-items: center; gap: 12px; padding: 0 10px 0 14px; font-family: var(--sans); font-size: 12px; color: var(--muted-fg); min-width: 0; }
.gap-ctx { font-family: var(--mono); font-size: 11.5px; flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.gap-count { display: inline-flex; align-items: center; gap: 5px; border: 0; background: transparent; color: var(--muted-fg); font-size: 11.5px; white-space: nowrap; padding: 0; }
button.gap-count { cursor: pointer; }
button.gap-count:hover { color: var(--fg); }
/* Linear-style expand bars: ↑ / ↓ Expand 20 lines, or ↕ Expand N lines for a small gap. */
.gap-bars { display: inline-flex; align-items: center; gap: 4px; flex: none; }
.gap-expand { display: inline-flex; align-items: center; gap: 5px; height: 22px; padding: 0 8px; border: 1px solid transparent; border-radius: 6px; background: transparent; color: var(--muted-fg); font: inherit; font-size: 11.5px; white-space: nowrap; cursor: pointer; }
.gap-expand:hover:not(:disabled) { color: var(--primary); background: color-mix(in srgb, var(--primary) 10%, transparent); border-color: color-mix(in srgb, var(--primary) 25%, transparent); }
.gap-expand:disabled { opacity: .6; cursor: default; }
table.diff tr.revealed td.code, table.diff tr.revealed td.num { background: color-mix(in srgb, var(--hunk-bg) 35%, transparent); }
.gap-actions { opacity: 0; transition: opacity .12s; }
tr.gap:hover .gap-actions { opacity: 1; }
table.diff tr.extra td { padding: 10px 14px; background: var(--surface); font-family: var(--sans); font-size: 13px; line-height: 1.5; white-space: normal; border-top: 1px solid var(--line); border-bottom: 1px solid var(--line); }
.extra-inner { max-width: 880px; display: flex; flex-direction: column; gap: 8px; }

/* syntax */
.t-kw { color: var(--t-kw); }
.t-str { color: var(--t-str); }
.t-num { color: var(--t-num); }
.t-com { color: var(--t-com); font-style: italic; }
.t-type { color: var(--t-type); }
.t-fn { color: var(--t-fn); }
.t-prop { color: var(--t-prop); }
.t-tag { color: var(--t-tag); }
.t-attr { color: var(--t-attr); }
.t-op { color: var(--t-op); }
.t-lit { color: var(--t-lit); }
.t-var { color: var(--t-var); }
.t-meta { color: var(--t-meta); }
.t-head { color: var(--t-fn); font-weight: 600; }
.t-link { color: var(--t-prop); text-decoration: underline; text-decoration-color: color-mix(in srgb, var(--t-prop) 40%, transparent); }
.t-bold { font-weight: 700; }
.t-em { font-style: italic; }
.t-ins { color: var(--green); }
.t-del { color: var(--red); }

/* threads & inline forms */
.thread { border: 1px solid var(--line-strong); border-radius: 9px; background: var(--bg); overflow: hidden; transition: box-shadow .2s; }
.thread.flash, .flash { box-shadow: 0 0 0 2px var(--ring); }
.thread-head { display: flex; align-items: center; gap: 8px; padding: 6px 10px; font-size: 12px; color: var(--muted-fg); border-bottom: 1px solid var(--line); cursor: pointer; min-width: 0; }
.thread-head .pill { display: inline-flex; align-items: center; gap: 3px; height: 18px; padding: 0 6px; border-radius: 999px; font-size: 11px; border: 1px solid currentColor; flex: none; }
.thread.folded .thread-head { border-bottom: 0; }
.thread.folded .thread-body { display: none; }
.thread.resolved { opacity: .92; }
.comment { display: flex; gap: 10px; padding: 10px 12px; }
.comment + .comment { border-top: 1px solid var(--line); }
.comment-main { flex: 1; min-width: 0; }
.comment-meta { font-size: 12px; color: var(--muted-fg); margin-bottom: 3px; display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
.comment-meta b { color: var(--fg); font-weight: 560; }
/* Edit and Delete on your own comments: quiet until the comment is hovered. */
.comment-own { display: inline-flex; align-items: center; gap: 4px; }
.comment-own .icon-btn { opacity: 0; transition: opacity .12s; }
.comment:hover .comment-own .icon-btn, .comment-own .icon-btn:focus-visible, .comment-own .btn { opacity: 1; }
.icon-btn.danger-hover:hover { color: var(--red); }
.comment-edit { margin-top: 4px; }
.comment-edit .textarea { min-height: 64px; }
.reply-box { padding: 8px 12px; border-top: 1px solid var(--line); }
.reply-fake { width: 100%; text-align: left; height: 30px; border: 1px solid var(--line-strong); border-radius: 7px; background: var(--bg); color: var(--muted-fg); padding: 0 9px; cursor: text; }
.pending { border: 1px dashed color-mix(in srgb, var(--sel-bar) 55%, var(--line-strong)); border-radius: 9px; background: var(--pending-bg); padding: 8px 10px; }
.pending-head { display: flex; align-items: center; gap: 8px; }
.pending .pill { display: inline-flex; align-items: center; height: 18px; padding: 0 7px; border-radius: 999px; font-size: 11px; background: color-mix(in srgb, var(--yellow) 14%, transparent); }
.pending .comment { padding: 6px 0 0; }
.iform { border: 1px solid color-mix(in srgb, var(--ring) 55%, var(--line-strong)); border-radius: 9px; background: var(--bg); padding: 8px; display: flex; flex-direction: column; gap: 6px; box-shadow: 0 0 0 3px color-mix(in srgb, var(--ring) 10%, transparent); }
.iform-head { font-size: 12px; color: var(--muted-fg); display: flex; align-items: center; gap: 4px; flex-wrap: wrap; }
.iform-head b { color: var(--fg); font-weight: 500; }
.iform .textarea { font-family: var(--sans); }
.composer { display: flex; flex-direction: column; gap: 8px; }
.composer-foot { display: flex; align-items: center; gap: 6px; justify-content: flex-end; flex-wrap: wrap; }

/* markdown */
.md { word-wrap: break-word; overflow-wrap: anywhere; line-height: 1.6; }
.md > :first-child { margin-top: 0; }
.md > :last-child { margin-bottom: 0; }
.md p, .md ul, .md ol, .md pre, .md blockquote, .md .md-table-wrap, .md details { margin: 0 0 10px; }
.md h1, .md h2, .md h3, .md h4, .md h5, .md h6 { margin: 20px 0 8px; line-height: 1.3; font-weight: 600; letter-spacing: -0.01em; }
.md h1 { font-size: 1.4em; }
.md h2 { font-size: 1.2em; }
.md h3 { font-size: 1.06em; }
.md h4, .md h5, .md h6 { font-size: 1em; }
.md ul, .md ol { padding-left: 22px; }
.md li + li { margin-top: 3px; }
.md li::marker { color: var(--muted-fg); }
.md code { font-family: var(--mono); font-size: 0.86em; background: var(--surface-2); padding: 1px 5px; border-radius: 4px; }
.md pre { background: var(--surface); border: 1px solid var(--line); padding: 11px 14px; border-radius: 9px; overflow: auto; }
.md pre code { background: none; padding: 0; font-size: 12px; line-height: 1.6; white-space: pre; }
.md blockquote { margin-left: 0; padding: 0 12px; border-left: 2px solid var(--line-strong); color: var(--muted-fg); }
.md hr { border: 0; border-top: 1px solid var(--line); margin: 16px 0; }
.md table { border-collapse: collapse; font-size: 12.5px; }
.md th, .md td { border: 1px solid var(--line); padding: 5px 10px; }
.md th { background: var(--surface); font-weight: 560; }
.md .md-table-wrap { overflow-x: auto; }
.md .md-align-center { text-align: center; } .md .md-align-right { text-align: right; }
.md details { border: 1px solid var(--line); border-radius: 8px; padding: 5px 10px; }
.md summary { cursor: pointer; color: var(--muted-fg); }
.md .md-img { display: inline-flex; align-items: center; gap: 4px; font-size: 12px; padding: 0 6px; border-radius: 4px; background: var(--surface-2); color: var(--muted-fg); }
.md .md-img-live { display: inline-block; padding: 0; background: none; max-width: 100%; vertical-align: middle; line-height: 0; }
.md .md-img-live .md-img-ph { display: inline-flex; align-items: center; gap: 7px; line-height: 1.4; font-size: 12px; color: var(--muted-fg); min-width: 180px; max-width: 100%; min-height: 64px; padding: 10px 12px; border: 1px dashed var(--line-strong); border-radius: 10px; background: var(--surface); }
.md .md-img-live.loading .md-img-ph { background: linear-gradient(90deg, var(--surface), var(--surface-2), var(--surface)); background-size: 200% 100%; animation: shimmer 1.2s infinite; }
.md .md-img-live.failed .md-img-ph, .md .md-img-live.big .md-img-ph { min-height: 0; border-style: solid; flex-wrap: wrap; }
.md .md-img-spin { width: 12px; height: 12px; border-radius: 50%; border: 1.5px solid var(--line-strong); border-top-color: var(--primary); animation: spin .8s linear infinite; flex: none; }
.md .md-img-alt { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 320px; }
.md .md-img-note { color: var(--muted-fg); opacity: .85; }
.md .md-img-open { all: unset; cursor: pointer; display: inline-flex; align-items: center; gap: 4px; color: var(--fg); font-weight: 500; }
.md .md-img-open:hover { text-decoration: underline; }
.md .md-img-el { display: block; max-width: 100%; height: auto; border-radius: 8px; border: 1px solid var(--line); cursor: zoom-in; background: var(--surface); }
.md a.md-link .md-img-el { cursor: zoom-in; }
.md td .md-img-el, .md th .md-img-el { max-height: 420px; object-fit: contain; }
.lightbox { position: fixed; inset: 0; z-index: 1000; display: flex; flex-direction: column; background: color-mix(in srgb, #0b0d12 82%, transparent); backdrop-filter: blur(3px); animation: pop-in .14s ease-out; }
:root[data-theme="light"] .lightbox { background: color-mix(in srgb, #f6f7f9 90%, transparent); }
.lb-bar { flex: none; display: flex; align-items: center; gap: 10px; padding: 10px 14px; color: #e8eaee; font-size: 12.5px; }
:root[data-theme="light"] .lb-bar { color: var(--fg); }
.lb-bar .icon-btn { color: inherit; }
.lb-title { font-weight: 560; max-width: 60%; }
.lb-meta { font-family: var(--mono); font-size: 11.5px; opacity: .7; }
.lb-stage { position: relative; flex: 1; min-height: 0; display: flex; align-items: center; justify-content: center; padding: 8px 24px 28px; cursor: zoom-out; }
.lightbox.gallery .lb-stage { padding: 8px 68px 12px; }
.lb-view { flex: 1; min-width: 0; height: 100%; display: flex; align-items: center; justify-content: center; }
.lb-count { font-family: var(--mono); font-size: 11.5px; padding: 1px 8px; border-radius: 999px; background: rgba(255, 255, 255, .1); flex: none; font-variant-numeric: tabular-nums; }
.lb-count:empty { display: none; }
:root[data-theme="light"] .lb-count { background: var(--surface-3); }
.lb-open:empty { display: none; }
/* the gallery: ‹ / › beside the picture, a strip of thumbnails under it */
.lb-nav { position: absolute; top: 50%; z-index: 1; transform: translateY(-50%); width: 40px; height: 40px; border: 0; border-radius: 50%; display: flex; align-items: center; justify-content: center; cursor: pointer; color: #e8eaee; background: rgba(255, 255, 255, .1); transition: background .12s; }
.lb-nav:hover { background: rgba(255, 255, 255, .2); }
.lb-nav:focus-visible, .lb-thumb:focus-visible { outline: 2px solid var(--primary); outline-offset: 2px; }
.lb-nav.prev { left: 14px; }
.lb-nav.next { right: 14px; }
:root[data-theme="light"] .lb-nav { color: var(--fg); background: color-mix(in srgb, var(--fg) 8%, transparent); }
:root[data-theme="light"] .lb-nav:hover { background: color-mix(in srgb, var(--fg) 15%, transparent); }
.lb-msg { display: flex; align-items: center; gap: 8px; padding: 14px 18px; border-radius: 10px; font-size: 13px; color: #e8eaee; background: rgba(255, 255, 255, .07); cursor: default; }
:root[data-theme="light"] .lb-msg { color: var(--fg); background: var(--surface-2); }
.lb-thumbs { flex: none; display: flex; gap: 6px; padding: 6px 16px 16px; overflow-x: auto; justify-content: safe center; scrollbar-width: thin; }
.lb-thumb { flex: none; width: 56px; height: 42px; padding: 0; border: 2px solid transparent; border-radius: 7px; overflow: hidden; display: flex; align-items: center; justify-content: center; cursor: pointer; opacity: .55; color: #9aa0a8; background: rgba(255, 255, 255, .07); transition: opacity .12s, border-color .12s; }
.lb-thumb img { width: 100%; height: 100%; object-fit: cover; display: block; }
.lb-thumb:hover { opacity: .9; }
.lb-thumb.on { opacity: 1; border-color: var(--primary); }
:root[data-theme="light"] .lb-thumb { background: var(--surface-2); color: var(--muted-fg); }
.lb-img { max-width: 100%; max-height: 100%; object-fit: contain; border-radius: 8px; box-shadow: 0 12px 48px rgba(0, 0, 0, .45); cursor: default; background-color: #fff; background-image: linear-gradient(45deg, #e9ebef 25%, transparent 25%, transparent 75%, #e9ebef 75%), linear-gradient(45deg, #e9ebef 25%, transparent 25%, transparent 75%, #e9ebef 75%); background-size: 16px 16px; background-position: 0 0, 8px 8px; }
.imgd { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 1px; background: var(--line); border-bottom: 1px solid var(--line); }
.imgd.single { grid-template-columns: minmax(0, 1fr); }
.imgd-pane { background: var(--bg); display: flex; flex-direction: column; min-width: 0; }
.imgd-head { display: flex; align-items: center; gap: 8px; padding: 7px 12px; font-size: 11.5px; border-bottom: 1px solid var(--line); }
.imgd-label { font-weight: 600; letter-spacing: .01em; }
.imgd-pane.del .imgd-label { color: var(--red); }
.imgd-pane.add .imgd-label { color: var(--green); }
.imgd-meta { margin-left: auto; font-family: var(--mono); font-size: 11px; color: var(--muted-fg); }
.imgd-stage { min-height: 140px; max-height: 420px; display: flex; align-items: center; justify-content: center; padding: 16px; background-color: var(--surface); background-image: linear-gradient(45deg, var(--surface-2) 25%, transparent 25%, transparent 75%, var(--surface-2) 75%), linear-gradient(45deg, var(--surface-2) 25%, transparent 25%, transparent 75%, var(--surface-2) 75%); background-size: 16px 16px; background-position: 0 0, 8px 8px; }
.imgd-img { max-width: 100%; max-height: 388px; object-fit: contain; border-radius: 6px; cursor: zoom-in; box-shadow: 0 1px 3px rgba(15, 23, 42, .12); }
.imgd-loading, .imgd-msg { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; justify-content: center; font-size: 12px; color: var(--muted-fg); background: var(--bg); padding: 6px 10px; border-radius: 8px; }
@media (max-width: 560px) { .imgd { grid-template-columns: minmax(0, 1fr); } }
.md .md-mention { font-weight: 560; color: var(--fg); }
.md a.md-link { cursor: pointer; text-decoration: none; }
.md a.md-link:hover { text-decoration: underline; }
.md .md-suggestion { border: 1px solid var(--line-strong); border-radius: 9px; overflow: hidden; margin: 6px 0 10px; }
.md .md-suggestion-head { font-size: 11.5px; padding: 5px 10px; background: var(--surface); color: var(--muted-fg); border-bottom: 1px solid var(--line); font-weight: 500; }
.md .sg { font-family: var(--mono); font-size: 12px; line-height: 20px; }
.md .sg-line { display: flex; white-space: pre-wrap; word-break: break-word; }
.md .sg-del { background: var(--del-bg); }
.md .sg-add { background: var(--add-bg); }
.md .sg-mk { width: 22px; flex: none; text-align: center; user-select: none; }
.md .sg-del .sg-mk { color: var(--red); }
.md .sg-add .sg-mk { color: var(--green); }
.md .sg-code { flex: 1; min-width: 0; padding-right: 10px; }
.md .sg-empty { padding: 4px 10px; color: var(--muted-fg); font-family: var(--sans); font-style: italic; }

/* ---------------- agent chat ---------------- */
.chat { display: flex; flex-direction: column; height: 100%; min-height: 0; }
.chat[hidden], .defv[hidden], .pane-tabs[hidden] { display: none !important; }
.pane-tabs { flex: none; height: 36px; display: flex; align-items: flex-end; gap: 2px; padding: 0 6px 0 8px; border-bottom: 1px solid var(--line); background: var(--surface-2); }
.pane-tab { all: unset; box-sizing: border-box; height: 29px; display: inline-flex; align-items: center; gap: 6px; padding: 0 11px; max-width: 190px; font-size: 12px; color: var(--muted-fg); border: 1px solid transparent; border-bottom: 0; border-radius: 7px 7px 0 0; cursor: pointer; margin-bottom: -1px; }
.pane-tab:hover { color: var(--fg); }
.pane-tab.on { color: var(--fg); background: var(--surface); border-color: var(--line); font-weight: 560; }
.pane-tab .mono { font-size: 11.5px; }
.pane-tab-x { margin: 0 0 4px auto; flex: none; }
/* definition tabs: closable, scroll sideways when there are many */
.pane-tabs > .pane-tab { flex: none; }
.pane-tabs-defs { display: flex; align-items: flex-end; gap: 2px; min-width: 0; flex: 0 1 auto; overflow-x: auto; overflow-y: hidden; scrollbar-width: none; margin-bottom: -1px; padding-bottom: 1px; }
.pane-tabs-defs::-webkit-scrollbar { display: none; }
/* tabs shrink (with an ellipsis) before the strip scrolls */
.pane-tab.def { flex: 0 1 auto; min-width: 74px; max-width: 170px; padding: 0 4px 0 9px; gap: 5px; margin-bottom: -1px; }
.pane-tab.def .mono { min-width: 0; }
.pane-tab.def .spinner.sm { width: 11px; height: 11px; flex: none; }
.pane-tab.def:focus-visible { outline: 2px solid var(--ring); outline-offset: -2px; }
.pane-tab-close { all: unset; box-sizing: border-box; width: 16px; height: 16px; flex: none; display: inline-flex; align-items: center; justify-content: center; border-radius: 4px; color: var(--muted-fg); opacity: 0; cursor: pointer; transition: opacity .1s, background-color .1s; }
.pane-tab.def:hover .pane-tab-close, .pane-tab.def.on .pane-tab-close, .pane-tab-close:focus-visible { opacity: 1; }
.pane-tab-close:hover { background: var(--surface-3); color: var(--fg); }
.menu-hint { display: flex; align-items: flex-start; gap: 7px; padding: 6px 10px 5px; font-size: 11.5px; line-height: 1.4; color: var(--muted-fg); max-width: 240px; }
.menu-hint .icon { margin-top: 2px; flex: none; }
.defv { display: flex; flex-direction: column; height: 100%; min-height: 0; outline: none; }
.defv-head { flex: none; height: 42px; display: flex; align-items: center; gap: 8px; padding: 0 8px 0 8px; border-bottom: 1px solid var(--line); color: var(--muted-fg); }
.defv-nav { display: inline-flex; gap: 1px; margin-right: 2px; flex: none; }
.defv-nav .icon-btn:disabled { opacity: .35; cursor: default; }
.defv-sym { font-weight: 600; font-size: 13px; color: var(--fg); min-width: 0; }
.defv-kind { flex: none; font-size: 10.5px; font-weight: 560; letter-spacing: .02em; padding: 1px 7px; border-radius: 999px; color: var(--purple); background: color-mix(in srgb, var(--purple) 12%, transparent); }
.defv-kind.sm { font-size: 10px; padding: 0 6px; }
.defv-kind.usage { color: var(--muted-fg); background: var(--surface-3); }
.defv-body { flex: 1; min-height: 0; overflow: auto; padding: 12px 14px 16px; display: flex; flex-direction: column; gap: 10px; }
.defv-status { display: flex; align-items: center; gap: 8px; font-size: 12.5px; color: var(--muted-fg); }
.defv-list { border: 1px solid var(--line); border-radius: 9px; overflow: hidden; background: var(--bg); flex: none; }
.defv-list-head { display: flex; align-items: center; justify-content: space-between; font-size: 11px; color: var(--muted-fg); padding: 5px 10px; border-bottom: 1px solid var(--line); background: var(--surface); }
.defv-row { all: unset; box-sizing: border-box; width: 100%; display: flex; align-items: center; gap: 7px; padding: 5px 10px; font-size: 12px; cursor: pointer; }
.defv-row + .defv-row { border-top: 1px solid var(--line); }
.defv-row:hover { background: var(--surface); }
.defv-row.on { background: color-mix(in srgb, var(--primary) 10%, var(--bg)); }
.defv-row-path { flex: 1; min-width: 0; font-family: var(--mono); font-size: 11.5px; }
.defv-row-dir, .defv-row-line { color: var(--muted-fg); }
.defv-file { display: flex; align-items: center; gap: 7px; font-size: 12px; min-width: 0; }
.defv-path { font-family: var(--mono); font-size: 12px; font-weight: 500; min-width: 0; }
.defv-line { font-family: var(--mono); font-size: 12px; color: var(--muted-fg); flex: none; margin-left: -7px; }
.defv-code { font-family: var(--mono); font-size: 12px; line-height: 20px; background: var(--bg); border: 1px solid var(--line); border-radius: 9px; padding: 6px 0; overflow: auto; flex: none; }
/* code with Expand ↑ / ↓ and Full file, as Linear's diff separators */
.defv-codebox { border: 1px solid var(--line); border-radius: 9px; overflow: hidden; background: var(--bg); flex: none; }
.defv-codebox .defv-code { border: 0; border-radius: 0; }
.defv-expand-bar { display: flex; align-items: center; gap: 6px; padding: 2px 6px; background: var(--hunk-bg); color: var(--muted-fg); }
.defv-expand-bar.top { border-bottom: 1px solid var(--line); }
.defv-expand-bar.bottom { border-top: 1px solid var(--line); }
.defv-expand { all: unset; box-sizing: border-box; display: inline-flex; align-items: center; gap: 5px; height: 22px; padding: 0 7px; border-radius: 5px; font-size: 11.5px; color: var(--muted-fg); cursor: pointer; white-space: nowrap; }
.defv-expand:hover:not(:disabled) { background: var(--surface-3); color: var(--fg); }
.defv-expand:disabled { opacity: .5; cursor: default; }
.defv-expand:focus-visible { outline: 2px solid var(--ring); outline-offset: -2px; }
.defv-file-note { display: flex; align-items: center; gap: 6px; padding: 5px 10px; font-size: 11.5px; color: var(--muted-fg); border-top: 1px solid var(--line); }
.defv-file-note.err { color: var(--red); }
.defv-ln { display: flex; }
.defv-ln.hit { background: color-mix(in srgb, var(--primary) 13%, transparent); box-shadow: inset 2px 0 0 var(--primary); }
.defv-n { width: 40px; flex: none; text-align: right; padding-right: 12px; color: var(--muted-fg); opacity: .7; user-select: none; }
.defv-ln.hit .defv-n { opacity: 1; color: var(--fg); }
.defv-c { flex: 1; min-width: 0; padding-right: 14px; white-space: pre-wrap; overflow-wrap: anywhere; }
.defv-actions { display: flex; gap: 8px; flex-wrap: wrap; }
.defv-source { margin-top: -2px; }
.defv-empty { text-align: center; padding: 28px 12px; color: var(--muted-fg); display: flex; flex-direction: column; align-items: center; gap: 6px; }
.defv-empty-title { font-size: 13.5px; font-weight: 560; color: var(--fg); }
::highlight(prr-def) { text-decoration: underline; text-decoration-thickness: 1.5px; text-underline-offset: 2px; color: var(--t-fn); }
.file-body.def-armed .tx, .defv-code.def-armed .defv-c { cursor: pointer; }
.chat-head { flex: none; height: 42px; display: flex; align-items: center; gap: 6px; padding: 0 8px 0 14px; border-bottom: 1px solid var(--line); }
.chat-title { font-weight: 600; font-size: 13px; letter-spacing: -0.005em; display: inline-flex; align-items: center; gap: 8px; }
.chat-empty-ico { width: 48px; height: 48px; border-radius: 50%; margin: 0 auto; display: flex; align-items: center; justify-content: center; background: var(--surface-2); color: var(--muted-fg); }
.chat-list { flex: 1; overflow: auto; padding: 16px 14px; display: flex; flex-direction: column; gap: 16px; min-height: 0; }
.chat-list-wrap { position: relative; flex: 1; min-height: 0; display: flex; flex-direction: column; }
.chat-list-wrap > .chat-list { flex: 1; }
.chat-jump {
  position: absolute; right: 12px; bottom: 10px; z-index: 5; width: 28px; height: 28px; border-radius: 999px; display: inline-flex; align-items: center; justify-content: center;
  border: 1px solid var(--line-strong); background-color: var(--pop-base); background-image: linear-gradient(var(--pop), var(--pop)); color: var(--fg); box-shadow: var(--shadow); cursor: pointer; animation: pop-in .12s ease-out;
}
.chat-jump:hover { border-color: var(--muted-fg); }
.chat-jump[hidden] { display: none; }
.chat-empty { text-align: center; padding: 36px 12px; color: var(--muted-fg); }
.chat-empty-title { font-size: 14px; font-weight: 560; color: var(--fg); margin: 12px 0 4px; }
.msg { display: flex; flex-direction: column; gap: 4px; max-width: 100%; }
.msg.user { align-items: flex-end; }
.msg.user .bubble { background: var(--surface-3); border-radius: 12px 12px 4px 12px; padding: 7px 11px; max-width: 92%; white-space: pre-wrap; word-break: break-word; }
.msg.assistant .bubble { width: 100%; }
/* What the agent did (tools), live while it works and folded on each answer. */
.steps { align-self: stretch; margin: 0 0 6px; font-size: 11.5px; color: var(--muted-fg); }
.steps-sum { display: flex; align-items: center; gap: 6px; list-style: none; cursor: pointer; padding: 3px 6px; border-radius: 6px; min-width: 0; user-select: none; }
.steps-sum::-webkit-details-marker { display: none; }
.steps-sum:hover { background: var(--surface-2); color: var(--fg); }
.steps-chev { transition: transform .12s; flex: none; }
.steps[open] .steps-chev { transform: rotate(90deg); }
.steps-last { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; opacity: .8; }
.steps[open] .steps-last { display: none; }
/* Rows never shrink: a clipped (overflow: hidden) flex item's min height is 0, so a capped column
   squeezed 30 rows into slivers. The list scrolls on its own instead, and never hands the wheel to the chat. */
.steps-list { margin: 2px 0 0 11px; padding: 4px 8px 4px 30px; max-height: 240px; overflow-x: hidden; overflow-y: auto; overscroll-behavior: contain; border-left: 2px solid var(--line); display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.steps-list li { flex: none; min-width: 0; min-height: 18px; line-height: 18px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-family: var(--mono); font-size: 11px; }
.steps-list li.now { color: var(--fg); }
.steps-list li.steps-more { list-style: none; font-family: inherit; font-style: italic; margin-left: -14px; }
.msg-ctx { display: flex; flex-wrap: wrap; gap: 4px; justify-content: flex-end; max-width: 92%; }
.msg-actions { display: flex; gap: 6px; align-items: center; opacity: .8; transition: opacity .12s; min-width: 0; }
.msg:hover .msg-actions { opacity: 1; }
.msg.error .bubble { color: var(--red); }
.cursor::after { content: "▍"; animation: blink 1s steps(2) infinite; color: var(--purple); margin-left: 1px; }
@keyframes blink { 50% { opacity: 0; } }
.chips { display: flex; flex-wrap: wrap; gap: 6px; }
.chip { border: 1px solid var(--line-strong); background: var(--bg); color: var(--fg); border-radius: 999px; height: 28px; padding: 0 9px; font-size: 12px; cursor: pointer; display: inline-flex; align-items: center; gap: 4px; transition: background-color .12s, border-color .12s; }
.chip:hover:not(:disabled) { border-color: color-mix(in srgb, var(--fg) 20%, var(--bg)); }
.chip:hover:not(:disabled) { background: var(--surface-2); }
.chip:disabled { opacity: .5; cursor: default; }
.chat-foot { flex: none; padding: 8px 10px 10px; display: flex; flex-direction: column; gap: 8px; position: relative; z-index: 20; }
.chat-box { position: relative; border: 1px solid var(--line-strong); border-radius: 12px; background: var(--bg); padding: 6px; box-shadow: var(--shadow-xs); }
.chat-textarea { width: 100%; border: 0; outline: 0; background: transparent; resize: none; min-height: 22px; max-height: 220px; line-height: 1.5; padding: 3px 6px; display: block; color: var(--fg); }
.chat-textarea::placeholder { color: color-mix(in srgb, var(--muted-fg) 80%, transparent); }
.chat-box-foot { display: flex; align-items: center; gap: 2px; margin-top: 6px; min-width: 0; }
/* Send, or Stop + Queue while an answer runs: always one row of 28px squares, never wrapped. */
.send-slot { display: flex; flex-wrap: nowrap; align-items: center; gap: 4px; flex-shrink: 0; }
.send-btn { width: 28px; height: 28px; padding: 0; border-radius: 50%; justify-content: center; flex: none; }
.stop-btn { color: var(--red); }
/* A narrow composer gives its room to the model name: the mode button keeps only its icon. */
.chat-box-foot { container-type: inline-size; }
@container (max-width: 360px) { .mode-btn .mode-t { display: none; } .mode-btn { padding: 0 4px 0 6px; } }
.stop-btn:hover:not(:disabled) { background: color-mix(in srgb, var(--red) 10%, transparent); border-color: color-mix(in srgb, var(--red) 35%, var(--line-strong)); }
.ctx-chips { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; padding: 1px 0 7px; }
.ctx-chip { display: inline-flex; align-items: center; gap: 5px; height: 22px; padding: 0 3px 0 5px; border: 1px solid var(--line-strong); border-radius: 6px; background: var(--surface); font-size: 11.5px; max-width: 240px; min-width: 0; color: var(--fg); }
.ctx-chip.lines { border-color: color-mix(in srgb, var(--purple) 40%, var(--line-strong)); background: color-mix(in srgb, var(--purple) 7%, var(--bg)); }
.ctx-chip.static { padding-right: 6px; font-family: var(--mono); font-size: 10.5px; }
.ctx-x { width: 16px; height: 16px; border: 0; border-radius: 4px; background: transparent; color: var(--muted-fg); display: inline-flex; align-items: center; justify-content: center; cursor: pointer; padding: 0; flex: none; }
.ctx-x:hover { background: var(--surface-3); color: var(--fg); }
.ctx-chip.image { height: 30px; padding-left: 3px; }
.ctx-thumb { width: 24px; height: 24px; padding: 0; border: 0; border-radius: 4px; overflow: hidden; background: var(--surface-3); color: var(--muted-fg); display: inline-flex; align-items: center; justify-content: center; cursor: zoom-in; flex: none; }
.ctx-thumb img, .msg-thumb img { width: 100%; height: 100%; object-fit: cover; display: block; }
.msg-uploads { display: flex; flex-wrap: wrap; gap: 6px; justify-content: flex-end; max-width: 92%; }
.msg-thumb { width: 72px; height: 72px; padding: 0; border: 1px solid var(--line-strong); border-radius: 8px; overflow: hidden; background: var(--surface); cursor: zoom-in; transition: border-color .12s; }
.msg-thumb:hover { border-color: var(--muted-fg); }
/* Files dragged over the chat: a dashed drop zone over it. */
.chat { position: relative; }
.chat.dropping::after { content: attr(data-drop); position: absolute; inset: 6px; z-index: 40; display: flex; align-items: center; justify-content: center; border: 1.5px dashed var(--purple); border-radius: 12px; background: color-mix(in srgb, var(--bg) 82%, transparent); color: var(--fg); font-size: 13px; font-weight: 520; pointer-events: none; }
.mention-menu { position: absolute; left: 0; right: 0; bottom: calc(100% + 6px); z-index: 30; background-color: var(--pop-base); background-image: linear-gradient(var(--pop), var(--pop)); color: var(--pop-fg); border: 1px solid var(--line-strong); border-radius: 10px; box-shadow: var(--shadow); max-height: 300px; overflow: auto; padding: 4px; animation: pop-in .1s ease-out; }
.mention-head { display: flex; align-items: center; gap: 5px; font-size: 11px; color: var(--muted-fg); padding: 4px 8px 6px; }
.mention-empty { padding: 8px; font-size: 12px; color: var(--muted-fg); }
.mention-item { display: flex; align-items: center; gap: 8px; width: 100%; height: 30px; padding: 0 8px; border: 0; background: transparent; border-radius: 6px; text-align: left; cursor: pointer; font-size: 12.5px; color: var(--pop-fg); min-width: 0; }
.mention-item.active { background: var(--surface-2); }
.mention-name { font-weight: 500; white-space: nowrap; flex: none; max-width: 55%; overflow: hidden; text-overflow: ellipsis; }
.mention-dir { color: var(--muted-fg); font-size: 11.5px; flex: 1; min-width: 0; }
/* soft hovers everywhere lists live */
.tree-item, .menu-item, .mention-item { transition: background-color .1s, color .1s; }
.ctx-chip { transition: border-color .12s, background-color .12s; }

/* ---------------- agent picker (one trigger + Orca-style popover) ---------------- */
.agent-picker { display: flex; align-items: center; min-width: 0; flex: 0 1 auto; }
.ap-trigger { display: inline-flex; align-items: center; gap: 4px; height: 24px; padding: 0 6px; border: 0; border-radius: 6px; background: transparent; color: var(--fg); font-size: 12px; font-weight: 500; cursor: pointer; white-space: nowrap; min-width: 0; max-width: 260px; transition: background-color .12s, border-color .12s, color .12s; }
.ap-trigger:hover:not(:disabled), .ap-trigger.open { background: var(--surface-2); }
.ap-trigger:disabled { opacity: .55; cursor: default; }
.ap-trigger:focus-visible { outline: 2px solid var(--ring); outline-offset: 1px; }
.ap-trigger.warn { color: var(--yellow); }
.ap-t-model { overflow: hidden; text-overflow: ellipsis; min-width: min(4.5em, 100%); }
.ap-t-model.dim { color: var(--muted-fg); font-weight: 450; }
.ap-t-effort { color: var(--muted-fg); font-weight: 450; flex: none; }
.ap-t-chev { color: var(--muted-fg); flex: none; }

/* Messages queued while the agent answers: a compact tray right above the input. */
.queue-tray { display: flex; flex-direction: column; gap: 1px; padding: 4px; border: 1px solid var(--line-strong); border-radius: 10px; background: var(--surface); }
.queue-tray[hidden] { display: none; }
.queue-head { display: flex; align-items: center; gap: 6px; padding: 1px 2px 3px 6px; color: var(--muted-fg); font-size: 11.5px; }
.queue-title { font-weight: 550; color: var(--fg); }
.queue-held { padding: 0 6px; border-radius: 999px; background: var(--surface-3); font-size: 10.5px; line-height: 16px; }
.queue-go { height: 22px; padding: 0 8px; gap: 5px; font-size: 11.5px; }
.queue-row { display: flex; align-items: center; gap: 6px; min-height: 26px; padding: 0 2px 0 6px; border-radius: 6px; font-size: 12px; }
.queue-row:hover { background: var(--surface-2); }
.queue-n { flex: none; width: 14px; text-align: center; font-size: 10.5px; color: var(--muted-fg); font-variant-numeric: tabular-nums; }
.queue-text { flex: 1; min-width: 0; color: var(--fg); }
.queue-att { flex: none; display: inline-flex; align-items: center; gap: 2px; font-size: 10.5px; color: var(--muted-fg); }
.queue-row .icon-btn { opacity: .6; }
.queue-row:hover .icon-btn, .queue-row .icon-btn:focus-visible { opacity: 1; }

/* Read-only / Allow edits: a quiet trigger while read-only, a warm tint once the agent may change
   things. Its menu opens upward above the chat box (like the agent picker): opaque, compact. */
.mode-picker { position: relative; flex: none; display: flex; align-items: center; }
.mode-btn { display: inline-flex; align-items: center; gap: 4px; height: 24px; padding: 0 6px; border: 1px solid transparent; border-radius: 6px; background: transparent; color: var(--muted-fg); font-size: 12px; font-weight: 500; cursor: pointer; white-space: nowrap; flex: none; transition: background-color .12s, border-color .12s, color .12s; }
.mode-btn:hover, .mode-btn.open { background: var(--surface-2); color: var(--fg); }
.mode-btn:focus-visible { outline: 2px solid var(--ring); outline-offset: 1px; }
.mode-btn.edit { color: var(--yellow); background: color-mix(in srgb, var(--yellow) 11%, transparent); border-color: color-mix(in srgb, var(--yellow) 30%, transparent); }
.mode-btn.edit:hover, .mode-btn.edit.open { background: color-mix(in srgb, var(--yellow) 18%, transparent); color: var(--yellow); }
.mode-chev { opacity: .8; }
.mode-pop { position: absolute; left: 0; bottom: calc(100% + 6px); z-index: 1000; isolation: isolate; opacity: 1; width: 272px; max-width: calc(100vw - 16px); display: flex; flex-direction: column; gap: 1px; padding: 4px; background-color: var(--pop-base); background-image: linear-gradient(var(--pop), var(--pop)); color: var(--pop-fg); border: 1px solid var(--line-strong); border-radius: 10px; box-shadow: var(--shadow); white-space: normal; animation: pop-in .12s ease-out; }
.mode-pop[hidden] { display: none; }
.chat-foot:has(.mode-pop:not([hidden])) .chips.quick { visibility: hidden; }
.mode-row { display: flex; align-items: flex-start; gap: 9px; padding: 7px 8px; border-radius: 7px; cursor: pointer; user-select: none; transition: background-color .08s; }
.mode-row.active { background: var(--ap-hover); }
.mode-row-ico { flex: none; display: inline-flex; margin-top: 1px; color: var(--muted-fg); }
.mode-row.edit .mode-row-ico { color: var(--yellow); }
.mode-row-text { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.mode-row-title { font-size: 12.5px; font-weight: 550; line-height: 16px; }
.mode-row-sub { font-size: 11.5px; line-height: 15px; color: var(--muted-fg); }
.mode-row-check { width: 16px; flex: none; display: inline-flex; justify-content: center; margin-top: 1px; color: var(--fg); }
.mode-note { padding: 5px 8px 3px; margin-top: 2px; border-top: 1px solid var(--line); font-size: 11px; color: var(--muted-fg); }
.msg-mode { display: inline-flex; align-items: center; color: var(--yellow); margin-left: -1px; }

/* The picker sits above the input box (and the quick chips over it): its own stacking layer,
   an opaque background and no fade, so nothing from the chat ever shows through or on top. */
.ap-pop { position: absolute; left: 0; bottom: calc(100% + 6px); z-index: 1000; isolation: isolate; opacity: 1; width: min(416px, 100%); max-height: var(--ap-max, 400px); display: flex; flex-direction: column; background-color: var(--pop-base); background-image: linear-gradient(var(--pop), var(--pop)); color: var(--pop-fg); border: 1px solid var(--line-strong); border-radius: 12px; box-shadow: var(--shadow); overflow: hidden; animation: pop-in .12s ease-out; }
.ap-pop[hidden] { display: none; }
/* the quick chips sit right behind the open picker: hide them (keeping their room) so no edge peeks out */
.chat-foot:has(.ap-pop:not([hidden])) .chips.quick { visibility: hidden; }
.ap-search { display: flex; align-items: center; gap: 8px; height: 38px; padding: 0 11px; border-bottom: 1px solid var(--line); flex: none; }
.ap-search-ico { color: var(--muted-fg); }
.ap-search-input { flex: 1; min-width: 0; border: 0; outline: 0; background: transparent; color: var(--fg); font-size: 13px; padding: 0; }
.ap-search-input::placeholder { color: color-mix(in srgb, var(--muted-fg) 85%, transparent); }
.ap-body { display: flex; min-height: 0; flex: 1 1 auto; }
.ap-rail { flex: none; width: 40px; display: flex; flex-direction: column; align-items: center; gap: 4px; padding: 5px 0; overflow-y: auto; }
.ap-rail-btn { width: 30px; height: 30px; flex: none; display: inline-flex; align-items: center; justify-content: center; border: 0; border-radius: 8px; background: transparent; color: var(--muted-fg); cursor: pointer; transition: background-color .12s; }
.ap-rail-btn:hover { background: color-mix(in srgb, var(--pop-fg) 4%, var(--pop)); }
.ap-rail-btn.on { background: var(--ap-on); }
.ap-rail-btn.subtle { margin-top: auto; opacity: .7; }
.ap-rail-btn:focus-visible { outline: 2px solid var(--ring); outline-offset: -1px; }
.ap-list { flex: 1 1 auto; min-width: 0; max-height: 216px; overflow-y: auto; display: flex; flex-direction: column; border-left: 1px solid var(--line); }
/* capped scrolling column: notes and rows keep their height and the list scrolls */
.ap-list > * { flex: none; }
.ap-row { display: flex; align-items: center; gap: 8px; min-height: 36px; padding: 0 10px; font-size: 13px; color: var(--pop-fg); cursor: pointer; flex: none; user-select: none; }
.ap-row.active { background: var(--ap-hover); }
.ap-row.default .ap-row-label { color: var(--muted-fg); }
.ap-row.default.current .ap-row-label { color: var(--pop-fg); }
.ap-row.custom { color: var(--muted-fg); }
.ap-row.custom.active { color: var(--fg); }
.ap-row-ico { color: var(--muted-fg); flex: none; }
.ap-row-label { flex: 1; min-width: 0; }
.ap-row-agent { flex: none; font-size: 11.5px; color: var(--muted-fg); font-weight: 400; }
.ap-row-check { width: 14px; flex: none; display: inline-flex; justify-content: center; color: var(--muted-fg); }
.ap-custom-input { flex: 1; min-width: 0; height: 26px; border: 1px solid var(--line-strong); border-radius: 6px; background: var(--bg); color: var(--fg); padding: 0 8px; font-size: 12.5px; outline: 0; }
.ap-custom-input:focus { border-color: color-mix(in srgb, var(--ring) 60%, var(--line-strong)); }
.ap-custom-input.bad { border-color: var(--red); }
.ap-note, .ap-empty { display: flex; align-items: center; gap: 6px; padding: 8px 10px; font-size: 12px; color: var(--muted-fg); flex: none; }
.ap-note.warn { color: var(--yellow); }
.ap-foot { display: flex; align-items: center; gap: 10px; height: 38px; padding: 0 11px 0 7px; border-top: 1px solid var(--line); flex: none; }
.ap-foot.off { color: var(--muted-fg); }
.ap-eff-label { flex: none; min-width: 46px; height: 24px; padding: 0 4px; border: 0; border-radius: 6px; background: transparent; color: var(--fg); font-size: 12px; font-weight: 500; text-align: left; cursor: pointer; }
.ap-eff-label:hover { background: var(--ap-hover); }
.ap-eff-label.auto { color: var(--muted-fg); }
.ap-foot.off .ap-eff-label { color: var(--muted-fg); cursor: default; }
.ap-eff-none { font-size: 11.5px; color: var(--muted-fg); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ap-slider { flex: 1; min-width: 90px; height: 28px; display: flex; align-items: center; cursor: pointer; touch-action: none; outline: none; }
.ap-track { position: relative; flex: 1; height: 16px; border-radius: 8px; background: var(--ap-track); transition: background-color .12s; }
.ap-slider:hover .ap-track { background: color-mix(in srgb, var(--primary) 28%, var(--pop)); }
.ap-slider:focus-visible .ap-track { box-shadow: 0 0 0 2px color-mix(in srgb, var(--ring) 50%, transparent); }
.ap-fill { position: absolute; left: 0; top: 0; bottom: 0; border-radius: 8px; background: var(--primary); transition: width .12s; }
.ap-inner { position: absolute; left: 11px; right: 11px; top: 0; bottom: 0; }
.ap-dot { position: absolute; top: 50%; width: 4px; height: 4px; margin: -2px 0 0 -2px; border-radius: 50%; background: color-mix(in srgb, var(--primary) 45%, transparent); pointer-events: none; }
.ap-dot.passed { background: color-mix(in srgb, var(--primary-fg) 70%, transparent); }
.ap-thumb { position: absolute; top: 50%; width: 22px; height: 22px; margin: -11px 0 0 -11px; border-radius: 50%; background: var(--primary-fg); box-shadow: 0 0 0 1px color-mix(in srgb, var(--primary) 40%, transparent), var(--shadow-xs); transition: left .12s; pointer-events: none; }
/* Nothing set: no thumb and no fill, like Orca's. */
.ap-slider.auto .ap-thumb, .ap-slider.auto .ap-fill { visibility: hidden; }

/* agent logos (sizes and colors come with each mark, agentIcons.ts) */
.ag-glyph { display: inline-flex; align-items: center; justify-content: center; flex: none; color: var(--fg); }
.ag-glyph > * { display: block; width: 100%; height: 100%; }
.ag-glyph img { border-radius: 2px; }

/* who answered, and where another agent took over */
.msg-by { display: inline-flex; align-items: center; gap: 5px; font-size: 11px; color: var(--muted-fg); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; flex: 0 1 auto; }
.msg-by + .msg-time::before, .msg-by + .xs + .msg-time::before { content: "·"; margin-right: 6px; }
.msg-actions.running { opacity: 1; gap: 10px; }
.msg-time { white-space: nowrap; flex: none; }
.chat { container-type: inline-size; container-name: chat; }
@container chat (max-width: 480px) { .msg-actions .btn-label { display: none; } }
.agent-switch { display: flex; align-items: center; gap: 10px; font-size: 11px; color: var(--muted-fg); margin: 2px 0 -4px; }
.agent-switch::before, .agent-switch::after { content: ""; flex: 1; height: 1px; background: var(--line); }
.agent-switch-label { display: inline-flex; align-items: center; gap: 5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 85%; }

/* ---------------- hand off to agent (Orca's form dialog) ---------------- */
.ho { position: fixed; inset: 0; margin: auto; width: 460px; max-width: calc(100% - 2rem); height: fit-content; max-height: calc(100% - 2rem); overflow: auto; padding: 20px; border: 1px solid var(--line-strong); border-radius: 10px; background: var(--bg); color: var(--fg); box-shadow: 0 20px 60px rgba(0, 0, 0, .28); animation: pop-in .12s ease-out; }
.ho::backdrop { background: rgba(0, 0, 0, .5); }
.ho-title { font-size: 15px; font-weight: 600; line-height: 20px; }
.ho-meta { margin-top: 2px; font-size: 12px; color: var(--muted-fg); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ho-body { display: flex; flex-direction: column; gap: 14px; margin-top: 14px; }
.ho-field { position: relative; display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.ho-field > label, .ho-label { font-size: 13px; font-weight: 500; }
.ho-hint, .ho-note { font-size: 12px; line-height: 16px; color: var(--muted-fg); }
.ho-note { display: flex; gap: 6px; overflow-wrap: anywhere; }
.ho-note svg { flex: none; margin-top: 1.5px; }
.ho-note.ok svg { color: var(--green); }
.ho-note.warn, .ho-note.warn svg { color: var(--yellow); }
.ho-select { display: flex; align-items: center; gap: 8px; width: 100%; height: 32px; padding: 0 9px 0 10px; border: 1px solid var(--line-strong); border-radius: 6px; background: var(--bg); color: var(--fg); font: inherit; font-size: 13px; text-align: left; cursor: pointer; }
.ho-select:hover, .ho-select[aria-expanded="true"] { background: var(--surface-2); }
.ho-select:focus-visible { outline: 2px solid var(--ring); outline-offset: 1px; }
.ho-select > svg { flex: none; }
.ho-select-text { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ho-chev { color: var(--muted-fg); }
.ho-ws { color: var(--muted-fg); }
.ho-ws.ok { color: var(--green); }
.ho-ws.warn { color: var(--yellow); }
.ho-field[hidden], .ho-note[hidden], .ho-hint[hidden], .ho-review[hidden] { display: none; }
.ho-agents { max-height: 196px; overflow: auto; padding: 4px; border: 1px solid var(--line-strong); border-radius: 6px; }
.ho-agent { position: relative; display: flex; align-items: center; gap: 8px; padding: 6px 8px; border-radius: 7px; cursor: pointer; }
.ho-agent:hover { background: color-mix(in srgb, var(--surface-3) 45%, transparent); }
.ho-agent:has(input:checked) { background: var(--surface-3); }
.ho-agent > .ho-tick { margin-left: auto; visibility: hidden; }
.ho-agent:has(input:checked) > .ho-tick, .ho-agent[aria-selected="true"] > .ho-tick { visibility: visible; }
.ho-agent:has(input:focus-visible) { outline: 2px solid var(--ring); outline-offset: -1px; }
.ho-agent.off { cursor: default; background: none; opacity: .55; }
.ho-agent > input { position: absolute; opacity: 0; pointer-events: none; }
.ho-agent > svg, .ho-agent > .ag-glyph { flex: none; }
.ho-dot { width: 6px; height: 6px; border-radius: 50%; flex: none; }
.ho-dot.idle { background: var(--green); }
.ho-dot.working { background: var(--yellow); }
.ho-dot.waiting { background: var(--red); }
.ho-agent-text { display: flex; flex-direction: column; min-width: 0; }
.ho-agent-name { font-size: 12px; font-weight: 500; line-height: 16px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ho-agent-detail { font-size: 11px; line-height: 15px; color: var(--muted-fg); overflow-wrap: anywhere; }
.ho-agents-none { padding: 6px 8px; }
/* The list of a field: the rows above on the picker's opaque popover, in the top layer. */
.ho-menu { position: fixed; inset: auto; margin: 0; max-height: 300px; background-color: var(--pop-base); background-image: linear-gradient(var(--pop), var(--pop)); color: var(--pop-fg); border-radius: 10px; box-shadow: var(--shadow); }
.ho-menu > .ho-agent { min-height: 32px; user-select: none; }
.ho-menu > .ho-agent:hover { background: none; }
.ho-menu > .ho-agent.active { background: var(--ap-hover); }
.ho-review summary { display: flex; align-items: center; gap: 6px; font-size: 12px; font-weight: 500; cursor: pointer; list-style: none; }
.ho-review summary::-webkit-details-marker { display: none; }
.ho-review[open] summary svg { transform: rotate(90deg); }
.ho-text { max-height: 180px; margin: 6px 0 0; overflow: auto; padding: 8px 10px; border: 1px solid var(--line); border-radius: 6px; background: var(--muted); font-family: var(--mono); font-size: 11px; line-height: 16px; white-space: pre-wrap; overflow-wrap: anywhere; }
.ho-error .btn { display: flex; margin-top: 6px; }
.ho-context { display: flex; flex-direction: column; border: 1px solid var(--line-strong); border-radius: 6px; font-size: 12.5px; }
.ho-check { display: flex; align-items: center; gap: 8px; min-height: 32px; padding: 0 10px; min-width: 0; white-space: nowrap; }
.ho-check + .ho-check { border-top: 1px solid var(--line); }
label.ho-check { cursor: pointer; }
.ho-check > svg, .ho-check > input { width: 13px; height: 13px; margin: 0; flex: none; }
.ho-check > svg { color: var(--muted-fg); }
.ho-check > input { accent-color: var(--primary); }
.ho-detail { min-width: 0; overflow: hidden; text-overflow: ellipsis; font-size: 12px; color: var(--muted-fg); }
.ho-none { display: flex; flex-direction: column; gap: 4px; font-size: 12.5px; line-height: 18px; color: var(--muted-fg); overflow-wrap: anywhere; }
.ho-none b { font-size: 13px; font-weight: 500; color: var(--fg); }
.ho-error { font-size: 12px; color: var(--red); overflow-wrap: anywhere; }
.ho-error:empty { display: none; }
.ho-end { position: sticky; bottom: -20px; display: flex; flex-direction: column; gap: 10px; margin: -4px 0 -20px; padding: 10px 0 20px; background: var(--bg); }
.ho-foot { display: flex; justify-content: flex-end; gap: 8px; }
/* Where should it open? */
.where-list { max-height: min(320px, 50vh); }
.where-list > .ho-agent.active { background: var(--surface-3); }

/* ---------------- Batch Hub ---------------- */
.bh-root, .bh-pr { height: 100vh; }
.bh-top { gap: 10px; }
.bh-mark { display: inline-flex; align-items: center; justify-content: center; width: 22px; height: 22px; border-radius: 6px; background: color-mix(in srgb, var(--primary) 14%, var(--bg)); color: var(--primary); flex: none; }
button.bh-title { border: 0; background: transparent; padding: 2px 6px; margin-left: -6px; border-radius: 6px; cursor: text; text-align: left; color: var(--fg); }
button.bh-title:hover { background: var(--surface-2); }
.bh-title-input { height: 26px; width: min(360px, 40vw); font-weight: 560; }
.bh-title-slot { display: flex; align-items: center; min-width: 0; flex: 0 1 auto; }
.bh-status, .bh-top-actions, .bh-tabs { display: flex; align-items: center; gap: 8px; flex: none; }
.bh-top-actions { gap: 6px; }
.bh-counters { display: flex; align-items: center; gap: 5px; flex: none; }
.bh-counters .badge b { font-weight: 650; color: var(--fg); margin-left: 1px; }
.badge.state-open-soft { color: var(--green); border-color: color-mix(in srgb, var(--green) 30%, transparent); background: color-mix(in srgb, var(--green) 8%, transparent); }
.badge.state-merged-soft { color: var(--purple); border-color: color-mix(in srgb, var(--purple) 30%, transparent); background: color-mix(in srgb, var(--purple) 8%, transparent); }
.bh-nav { gap: 8px 10px; }
.bh-repos { display: flex; flex-wrap: wrap; gap: 4px; min-width: 0; }
.bh-search { flex: 0 1 260px; }
.bh-search .input { height: 28px; }
.repo-chip { --rc: hsl(var(--rh, 220) 55% 42%); display: inline-block; vertical-align: middle; text-align: left; line-height: 18px; height: 20px; padding: 0 7px; border-radius: 5px; font-family: var(--mono); font-size: 11px; font-weight: 500; white-space: nowrap; flex: none; max-width: 160px; overflow: hidden; text-overflow: ellipsis; color: var(--rc); background: color-mix(in srgb, var(--rc) 11%, var(--bg)); border: 1px solid color-mix(in srgb, var(--rc) 22%, transparent); }
:root[data-theme="dark"] .repo-chip { --rc: hsl(var(--rh, 220) 70% 70%); }
button.repo-chip { cursor: pointer; }
button.repo-chip:hover { border-color: color-mix(in srgb, var(--rc) 45%, transparent); }
button.repo-chip.on { background: var(--rc); color: var(--bg); border-color: transparent; }
/* The hub's chat never covers the list (the PR view's compact overlay doesn't apply here): beside it
   from 720px, where the list keeps its room; narrower, list on top and chat below, each with its own
   scroll and a height it never goes under (the body scrolls when both don't fit). */
.prv.bh .bh-main { min-width: 0; }
.prv.bh.compact .prv-chat { position: static; z-index: auto; min-width: 300px; border-left: 0; box-shadow: none; animation: none; }
.prv.bh.stacked .prv-body { flex-direction: column; overflow-y: auto; }
.prv.bh.stacked .bh-main { flex: 1 1 45%; min-height: 200px; }
.prv.bh.stacked .prv-chat { flex: 1 1 55%; width: auto; min-width: 0; min-height: 300px; border-top: 1px solid var(--line-strong); }
.prv.bh.stacked .bh-wrap { padding-bottom: 20px; }
.bh-wrap { max-width: 1180px; margin: 0 auto; padding: 14px 18px 60px; display: flex; flex-direction: column; gap: 12px; }
.bh-add .input { height: 34px; }
.bh-list { border: 1px solid var(--line); border-radius: 10px; overflow: hidden; background: var(--bg); container-type: inline-size; }
.bh-row { display: flex; align-items: center; gap: 10px; padding: 9px 12px; min-height: 52px; border-bottom: 1px solid var(--line); position: relative; cursor: pointer; transition: background-color .1s; }
.bh-row:last-child { border-bottom: 0; }
.bh-row:hover, .bh-row:focus-visible { background: var(--surface); outline: none; }
.bh-row.loading, .bh-row.error { cursor: default; }
.bh-row.error { background: color-mix(in srgb, var(--red) 4%, var(--bg)); }
.bh-num { font-size: 11.5px; color: var(--muted-fg); flex: none; width: 42px; }
/* A block box (not flex) so a long name ends in an ellipsis on the right, never clipped on both sides. */
.bh-row > .repo-chip { width: 96px; display: block; text-align: left; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bh-row.error .bh-title-text { font-weight: 450; }
.bh-text { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.bh-text .skeleton { margin: 3px 0; }
.bh-title-text { font-weight: 520; }
.bh-meta { display: flex; align-items: center; gap: 5px; font-size: 11.5px; color: var(--muted-fg); min-width: 0; white-space: nowrap; overflow: hidden; }
.bh-meta .avatar { font-size: 8px; }
.bh-author { min-width: 0; flex: 0 1 auto; }
.bh-when { flex: none; }
.bh-meta-stat { display: none; align-items: center; gap: 5px; flex: none; }
.bh-meta-stat .stat { font-size: 11px; }
.bh-end { position: relative; display: flex; align-items: center; flex: none; }
.bh-badges { display: flex; align-items: center; gap: 4px; flex: none; }
.bh-sk-dot { width: 15px; height: 15px; border-radius: 50%; margin: 0; flex: none; }
/* Row actions float on hover, so they take no width from the title: just left of the stat
   (which stays reachable, with its card), or over the title's end when the stat is in the meta line. */
.bh-end > .bh-actions { right: calc(100% + 4px); }
.bh-actions { display: flex; gap: 1px; flex: none; opacity: 0; pointer-events: none; transition: opacity .1s; position: absolute; right: 8px; top: 50%; transform: translateY(-50%); padding: 2px 2px 2px 18px; background: linear-gradient(to right, transparent, var(--surface) 16px); }
.bh-row:hover .bh-actions, .bh-row:focus-within .bh-actions { opacity: 1; pointer-events: auto; }
.bh-row.error .bh-actions, .bh-row.loading .bh-actions { position: static; transform: none; padding: 0; background: none; opacity: 1; pointer-events: auto; }
.bh-row.loading .bh-actions { opacity: 0; pointer-events: none; }
.bh-row.loading:hover .bh-actions, .bh-row.loading:focus-within .bh-actions { opacity: 1; pointer-events: auto; }
.bh-remove:hover { color: var(--red); }
/* A narrow list moves the stat from the end of the row to the meta line (never dropped), and the
   hover buttons sit on the title line so they cover neither; then the state badge goes (the row icon
   shows it). */
.prv.compact .bh-end > .stat { display: none; }
.prv.compact .bh-meta-stat { display: inline-flex; }
.prv.compact .bh-end { position: static; }
.prv.compact .bh-end > .bh-actions { right: 8px; top: 3px; transform: none; }
.prv.compact .bh-row:is(:hover, :focus-within) .bh-badges { visibility: hidden; }
@container (max-width: 860px) {
  .bh-end > .stat { display: none; }
  .bh-meta-stat { display: inline-flex; }
  .bh-end { position: static; }
  .bh-end > .bh-actions { right: 8px; top: 3px; transform: none; }
  .bh-row:not(.error):not(.loading):is(:hover, :focus-within) .bh-badges { visibility: hidden; }
}
@container (max-width: 760px) { .bh-state { display: none; } }
/* Narrow hub: the badges keep their icon, colour and who; the words go to the tooltip. */
@container (max-width: 640px) { .bh-row .badge-who { max-width: 72px; } }
@container (max-width: 560px) { .bh-row .review-badge:has(.badge-who-wrap) .badge-label, .bh-row .review-badge .badge-dot, .bh-row .status-conflicts .badge-label { display: none; } }
.bh-hint { display: flex; align-items: center; justify-content: center; gap: 8px; padding: 14px; border: 1px dashed var(--line); border-radius: 10px; color: var(--muted-fg); font-size: 12px; text-align: left; background: none; cursor: text; }
.bh-hint:hover { color: var(--fg); border-color: var(--muted-fg); }
.bh-hint[hidden] { display: none; }
.crumb { color: var(--fg); border: 1px solid var(--line); background: var(--surface); font-weight: 520; }
.crumb:hover { border-color: var(--muted-fg); }
/* "+ Add PR": the header button and its popover */
.add-pr-btn.on { background: var(--surface-2); color: var(--fg); }
.add-pr-group { margin-left: -2px; }
/* Batch merge: the header's split button, a row's Merge and the merge dialog */
.bh-merge-all .pop { width: 300px; }
.bh-merge { color: var(--merge); border-color: color-mix(in srgb, var(--merge) 35%, transparent); background: color-mix(in srgb, var(--merge) 9%, var(--bg)); margin-right: 3px; }
.bh-merge:hover:not(:disabled) { background: color-mix(in srgb, var(--merge) 16%, var(--bg)); }
.bm { position: fixed; inset: 0; margin: auto; width: 860px; max-width: calc(100% - 2rem); height: fit-content; max-height: calc(100% - 2rem); padding: 0; border: 1px solid var(--line-strong); border-radius: 12px; background: var(--bg); color: var(--fg); box-shadow: 0 20px 60px rgba(0, 0, 0, .28); animation: pop-in .12s ease-out; overflow: hidden; }
.bm[open] { display: flex; flex-direction: column; }
.bm.bm-single { width: 500px; }
.bm::backdrop { background: rgba(0, 0, 0, .5); }
.bm-head { display: flex; align-items: flex-start; gap: 10px; padding: 16px 18px 10px; flex: none; }
.bm-head-text { min-width: 0; }
.bm-title { font-size: 15px; font-weight: 600; line-height: 20px; }
.bm-meta { display: flex; align-items: center; gap: 6px; margin-top: 3px; font-size: 12px; color: var(--muted-fg); min-width: 0; }
.bm-controls { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 18px; padding: 0 18px 12px; border-bottom: 1px solid var(--line); flex: none; }
.bm-single .bm-controls { flex-direction: column; align-items: flex-start; gap: 10px; border-bottom: 0; padding-bottom: 6px; }
.bm-field { display: flex; align-items: center; gap: 8px; }
.bm-label { font-size: 12px; color: var(--muted-fg); font-weight: 500; }
.bm-del { color: var(--fg); }
.bm-list { flex: 1 1 auto; min-height: 0; overflow: auto; }
.bm-one { padding: 0 18px; flex: 1 1 auto; min-height: 0; overflow: auto; }
.bm-row { border-bottom: 1px solid var(--line); padding: 8px 18px; transition: background-color .12s; }
.bm-row:last-child { border-bottom: 0; }
.bm-one .bm-row { border: 0; padding: 0; background: none; }
.bm-row.on { background: color-mix(in srgb, var(--merge) 4%, var(--bg)); }
.bm-row.merging, .bm-row.waiting { background: var(--surface); }
.bm-draft-note { margin-top: 5px; padding: 3px 8px; font-size: 11.5px; width: fit-content; }
.bm-row:not(.on) .bm-draft-note { display: none; }
.bm-one .bm-row .bm-draft-note { display: flex; flex-basis: 100%; width: auto; margin-top: 4px; }
.bm-row.merged { background: color-mix(in srgb, var(--purple) 6%, var(--bg)); }
.bm-row.error { background: color-mix(in srgb, var(--red) 5%, var(--bg)); }
.bm-row-head { display: flex; align-items: center; gap: 8px; min-width: 0; min-height: 22px; }
.bm-one .bm-row-head { flex-wrap: wrap; gap: 6px; margin-top: 2px; }
.bm-check { margin: 0; accent-color: var(--merge); flex: none; width: 14px; height: 14px; cursor: pointer; }
.bm-state { display: inline-flex; width: 16px; justify-content: center; flex: none; }
.bm-row-head > .repo-chip { max-width: 110px; }
.bm-row-head > .bh-num { width: auto; }
/* A batch row is two lines: tick, state, repo, #, title and badges; then (under the repo) head → base and the row's controls. */
.bm-row-title { flex: 1 1 auto; min-width: 80px; font-weight: 520; font-size: 12.5px; }
.bm-badges { display: flex; align-items: center; justify-content: flex-end; gap: 4px; flex: none; max-width: 55%; min-width: 0; }
.bm-badges > * { flex: none; }
.bm-badges > .bm-status { flex: 0 1 auto; }
.bm-row-sub { margin: 4px 0 0 46px; min-width: 0; }
.bm-row-line { display: flex; align-items: center; gap: 12px; min-width: 0; }
.bm-row-line > .branch-flow { flex: 0 1 auto; }
.bm-flow { display: flex; min-width: 0; margin-top: 7px; }
.bm-status { display: inline-flex; align-items: center; gap: 4px; font-size: 11.5px; font-weight: 500; min-width: 0; max-width: 100%; }
.bm-row-controls { display: flex; align-items: center; gap: 6px; flex: none; margin-left: auto; }
.bm-method { width: auto; max-width: 170px; height: 24px; font-size: 11.5px; }
.bm-row-del { font-size: 11.5px; white-space: nowrap; flex-wrap: nowrap; }
.bm-editor { margin: 6px 0 4px 46px; }
.bm-one .bm-editor { margin: 4px 0 0; }
.bm-editor .field-label:first-child { margin-top: 4px; }
.bm-editor-hint { margin-top: 4px; }
.bm-foot { display: flex; align-items: center; gap: 8px; padding: 12px 18px; border-top: 1px solid var(--line); background: var(--surface); flex: none; }
.bm-single .bm-foot { border-top: 0; background: none; padding-top: 14px; }
.bm-tally { display: flex; flex-direction: column; gap: 2px; font-size: 12px; min-width: 0; }
.bm-tally b { font-weight: 560; }
.link-btn { border: 0; background: none; padding: 0; color: var(--primary); cursor: pointer; font-size: inherit; }
.link-btn:hover:not(:disabled) { text-decoration: underline; }
.link-btn:disabled { opacity: .5; cursor: default; }
@media (max-width: 760px) { .bm-just-label, .bm-row-del span { display: none; } }
.add-pr-group .add-pr-btn { color: var(--muted-fg); }
.add-pr-group .add-pr-btn:hover, .add-pr-group .add-pr-btn.on { color: var(--fg); }
.add-pr-pop { width: min(400px, calc(100vw - 24px)); }
/* Rename tab: the pencil beside a tab's title and its popover */
.rename-tab { flex: none; }
.rename-tab-btn { color: var(--muted-fg); opacity: .7; }
.rename-tab-btn:hover, .rename-tab-btn:focus-visible, .rename-tab-btn.on { opacity: 1; color: var(--fg); }
.rename-tab-pop { width: min(340px, calc(100vw - 24px)); left: 0; right: auto; }
.rename-tab-field { width: 100%; display: flex; align-items: center; gap: 6px; }
.rename-tab-field .input { flex: 1; min-width: 0; }
.rename-tab-ext { flex: none; font-size: 11px; color: var(--muted-fg); }
.rename-tab-note { margin: 6px 2px 0; font-size: 11px; }
.rename-tab-wait { display: flex; align-items: center; gap: 8px; }
.add-pr-pop.left { left: 0; right: auto; }
.add-pr-body { line-height: 1.45; margin-bottom: 10px; }
.add-pr-field { width: 100%; }
.add-pr-field .input { width: 100%; }
.add-pr-found { display: block; margin: 6px 2px 0; min-height: 16px; }
.add-pr-actions { display: flex; align-items: center; gap: 8px; margin-top: 10px; }
/* The Batch PR Switcher: ‹  2 / 8 · repo#412 ▾  › beside "← All PRs (N)" */
.batch-switch { display: inline-flex; align-items: center; gap: 1px; padding: 1px; border: 1px solid var(--line); border-radius: 8px; background: var(--surface); flex: none; min-width: 0; }
.batch-switch:hover { border-color: color-mix(in srgb, var(--muted-fg) 55%, var(--line)); }
.batch-switch .bsw-step { width: 22px; height: 22px; color: var(--muted-fg); }
.batch-switch .bsw-step:hover:not(:disabled) { color: var(--fg); background: var(--surface-2); }
.batch-switch .bsw-step:disabled { opacity: .3; }
.bsw-anchor { min-width: 0; }
.bsw-main { gap: 5px; height: 22px; padding: 0 6px; border: 0; font-weight: 520; color: var(--fg); max-width: 280px; min-width: 0; }
.bsw-main:hover, .bsw-main.on { background: var(--surface-2); }
.bsw-count { font-variant-numeric: tabular-nums; white-space: nowrap; }
.bsw-ref { max-width: 170px; color: var(--muted-fg); }
.bsw-main:hover .bsw-ref, .bsw-main.on .bsw-ref { color: var(--fg); }
.bsw-caret { color: var(--muted-fg); flex: none; transition: transform .12s ease; }
.bsw-main.on .bsw-caret { transform: rotate(180deg); }
.bsw-pop { left: -24px; right: auto; width: min(480px, calc(100vw - 24px)); padding: 6px; }
.bsw-field { width: 100%; margin-bottom: 6px; }
.bsw-field .input { width: 100%; }
.bsw-list { max-height: min(360px, 60vh); overflow: auto; overscroll-behavior: contain; display: flex; flex-direction: column; gap: 1px; outline: none; border-radius: 6px; }
.bsw-list > * { flex: none; }
.bsw-row { display: grid; grid-template-columns: 16px auto auto minmax(0, 1fr) auto 14px; align-items: center; gap: 8px; min-height: 30px; padding: 4px 8px; border-radius: 6px; cursor: pointer; font-size: 12.5px; color: var(--pop-fg); }
.bsw-row.active { background: color-mix(in srgb, var(--pop-fg) 8%, transparent); }
.bsw-row .state-icon { display: inline-flex; }
.bsw-row .repo-chip { max-width: 120px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bsw-num { color: var(--muted-fg); font-size: 11.5px; }
.bsw-row.current .bsw-num { color: var(--fg); }
.bsw-row.current .bsw-title { font-weight: 600; }
.bsw-row.error .bsw-title { color: var(--red); }
.bsw-title { min-width: 0; }
.bsw-sk { display: block; width: min(220px, 80%); height: 10px; }
.bsw-signals { display: inline-flex; align-items: center; gap: 5px; }
.bsw-sig { display: inline-flex; }
.bsw-check { display: inline-flex; color: var(--blue); }
.bsw-wait { margin: 0 auto; }
.bsw-empty { padding: 10px 8px; }
`

export function injectStyles(): void {
  if (document.getElementById('pr-review-styles')) return
  const style = document.createElement('style')
  style.id = 'pr-review-styles'
  style.textContent = CSS
  document.head.appendChild(style)
}
