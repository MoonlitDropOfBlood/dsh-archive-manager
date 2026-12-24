#!/usr/bin/env node
/**
 * Smoke-run the client half's apply() with stubbed DSH services:
 *   - $mount + all three style tags install/teardown,
 *   - exactly three slot injects register (footer.action, and the two 0.1.7
 *     archive row lists),
 *   - invoking each inject callback performs its ctx.slots.register() with
 *     the expected name/id/order and a real component reference (catches any
 *     undefined identifier or apply-order bug in the modern-mode path).
 *   - the settings-shell registrations are covered too: right after apply()
 *     nothing settings-related is requested yet (that IS the legacy path —
 *     pre-0.1.7 builds never declare the sidebar slots, so the settings page
 *     is never asked for), and the two settings slots are requested exactly
 *     once, only after a 0.1.7 sidebar slot fires. Driving them registers the
 *     `settings.section` page (id "archive-manager", label 「归档管理」,
 *     order 35) and its `settings.section.icon` navigation icon.
 * React rendering itself is out of scope — no DOM/React here.
 */
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

let failures = 0;
const ok = (label) => console.log(`  ok    ${label}`);
const fail = (label, error) => {
  failures += 1;
  console.error(`  FAIL  ${label}\n        ${error instanceof Error ? error.message : error}`);
};
const expect = (cond, label) => (cond ? ok(label) : fail(label, new Error("assertion failed")));

// --- browser stubs ---------------------------------------------------------
const styleTags = [];
let entry;
globalThis.window = {
  __ModuleLoader__: {
    load: (e) => {
      entry = e;
    },
  },
};
globalThis.document = {
  createElement: () => {
    const tag = { textContent: "", removed: false, remove() { this.removed = true; } };
    return tag;
  },
  head: {
    appendChild(tag) {
      styleTags.push(tag);
    },
  },
  addEventListener() {},
  removeEventListener() {},
};

await import(pathToFileURL(path.join(here, "client.js")).href);
if (!entry || typeof entry.factory !== "function") {
  fail("capture client module entry", new Error("__ModuleLoader__.load never fired"));
  process.exit(1);
}

const fakeReact = {
  useSyncExternalStore: () => {
    throw new Error("useSyncExternalStore must not run during the apply smoke test");
  },
};
const capturedRequire = (spec) => {
  if (spec === "react") return fakeReact;
  throw new Error(`unexpected require("${spec}")`);
};

const clientExports = entry.factory(capturedRequire);

// The client connection hands every Remote result back inside its own RPC
// envelope `{ ok, value }`, so the plugin's own `{ ok, value|error }` result
// is nested one level down. These are the real wire shapes (verified against
// a live DSH 0.2.2 gateway); every component-level result check depends on the
// helper peeling them correctly.
const unwrapRemoteResult = clientExports.__test && clientExports.__test.unwrapRemoteResult;
if (typeof unwrapRemoteResult !== "function") {
  fail("client exports the envelope unwrapping helper", new Error("clientExports.__test.unwrapRemoteResult is missing"));
} else {
  const ghost = { ok: true, value: { ghostIds: ["session-a"] } };
  expect(
    JSON.stringify(unwrapRemoteResult({ ok: true, value: ghost })) === JSON.stringify(ghost),
    "unwrap: single transport envelope collapses to the business result"
  );
  expect(
    JSON.stringify(unwrapRemoteResult({ ok: true, value: { ok: true, value: ghost.value } })) === JSON.stringify(ghost),
    "unwrap: double envelope (client transport over the Host result) collapses fully"
  );
  expect(
    JSON.stringify(unwrapRemoteResult({ ok: true, value: { fileRemoved: true, live: false } })) ===
      JSON.stringify({ ok: true, value: { fileRemoved: true, live: false } }),
    "unwrap: a bare transport payload without a business envelope is untouched"
  );
  expect(
    JSON.stringify(unwrapRemoteResult({ ok: true, value: { ok: false, error: { code: "agent-running" } } })) ===
      JSON.stringify({ ok: false, error: { code: "agent-running" } }),
    "unwrap: a business failure reaches the caller as ok:false"
  );
  const gatewayError = { ok: false, error: { code: "gateway/internal" } };
  expect(
    JSON.stringify(unwrapRemoteResult(gatewayError)) === JSON.stringify(gatewayError),
    "unwrap: a gateway-level failure is returned untouched"
  );
  expect(unwrapRemoteResult(null) === null && unwrapRemoteResult(undefined) === undefined, "unwrap: nullish results pass through");
}

// The delete path now unlists the row from the shell's Session catalog. These
// helpers are pure/feature-detected so this smoke test can drive them without
// React or a live client.
const ghostRowCss = clientExports.__test && clientExports.__test.ghostRowCss;
const forgetDeletedSession = clientExports.__test && clientExports.__test.forgetDeletedSession;
const dropGhostsFromCatalog = clientExports.__test && clientExports.__test.dropGhostsFromCatalog;
if (typeof ghostRowCss !== "function" || typeof forgetDeletedSession !== "function" || typeof dropGhostsFromCatalog !== "function") {
  fail("client exports the ghost-row helpers", new Error("ghostRowCss/forgetDeletedSession/dropGhostsFromCatalog missing"));
} else {
  expect(ghostRowCss([]) === "", "ghostRowCss: no ghosts -> no rule");
  expect(
    ghostRowCss(["session-a", "session-b"]) ===
      '[data-row-key="session:session-a"],[data-row-key="session:session-b"]{display:none!important;}',
    "ghostRowCss: one display-none rule for every ghost id"
  );
  expect(
    ghostRowCss(['a"b']) === '[data-row-key="session:a\\"b"]{display:none!important;}',
    "ghostRowCss: quotes in a session id are CSS-escaped"
  );

  const events = [];
  const sessions = {
    async refresh() { events.push("refresh"); },
    handleSessionRemoved(id) { events.push("remove:" + id); },
  };
  try {
    const removed = await forgetDeletedSession(sessions, "session-a");
    expect(
      removed === true && events.join(" > ") === "refresh > remove:session-a",
      "forgetDeletedSession: refresh settles before the catalog removal"
    );
  } catch (error) {
    fail("forgetDeletedSession: refresh settles before the catalog removal", error);
  }
  expect(
    await forgetDeletedSession({}, "session-a") === false,
    "forgetDeletedSession: build without the handler returns false"
  );
  expect(
    await forgetDeletedSession(undefined, "session-a") === false,
    "forgetDeletedSession: no sessions service returns false"
  );

  const removedIds = [];
  const catalog = {
    list: { getSnapshot: () => ({ byId: { "session-a": {}, "session-b": {} } }) },
    handleSessionRemoved(id) { removedIds.push(id); },
  };
  const dropped = dropGhostsFromCatalog(catalog, ["session-a", "session-missing"]);
  expect(
    dropped === 1 && removedIds.join(",") === "session-a",
    "dropGhostsFromCatalog: only catalogued ids are removed"
  );
  expect(
    dropGhostsFromCatalog({}, ["session-a"]) === 0,
    "dropGhostsFromCatalog: build without the handler removes nothing"
  );
}

// --- fake ctx --------------------------------------------------------------
const injects = [];
const registrations = [];
const disposers = [];
const remoteCalls = { state: 0 };

const fakeRemote = {
  // Real wire shape: the connection's `{ ok, value }` envelope wraps the
  // plugin's own `{ ok, value }` business result.
  async state() {
    remoteCalls.state += 1;
    return { ok: true, value: { ok: true, value: { ghostIds: [] } } };
  },
  async restore() {
    return { ok: true, value: { ok: true, value: { restored: true } } };
  },
  async delete() {
    return { ok: true, value: { ok: true, value: { fileRemoved: true, live: false } } };
  },
};

const ctx = {
  effect(fn) {
    const cleanup = fn();
    if (typeof cleanup === "function") disposers.push(cleanup);
    return () => {};
  },
  get(name) {
    if (name === "remote.archiveManager") return fakeRemote;
    if (name === "sessions") return undefined;
    throw new Error(`unexpected ctx.get("${name}")`);
  },
  slots: {
    inject(slotName, callback) {
      injects.push({ slotName, callback });
    },
    register(options, component) {
      if (typeof component !== "function") throw new Error(`register("${options.name}"): component is not a function`);
      registrations.push({ options, component });
      return () => {};
    },
  },
};
ctx.remote = { async $mount() { return async () => {}; } };

// --- run -------------------------------------------------------------------
try {
  await clientExports.apply(ctx);
  ok("apply() completes");
} catch (error) {
  fail("apply() completes", error);
  process.exit(1);
}

expect(styleTags.length === 3, "three style tags installed (common + legacy + ghost rows)");
expect(disposers.length === 3, "all three style tags have teardown effects");
expect(styleTags[2] !== undefined && styleTags[2].textContent === "", "ghost-row CSS starts empty");

const names = injects.map((i) => i.slotName).sort();
expect(
  JSON.stringify(names) ===
    JSON.stringify([
      "sidebar.footer.action",
      "sidebar.workspaces.session.menu.item",
      "sidebar.workspaces.session.row.action",
    ].sort()),
  `three slot injects registered (got ${JSON.stringify(names)})`
);

// --- legacy path: the settings page must not be requested up front ---------
// Before any sidebar slot callback fires, the plugin must not have asked for
// the settings slots at all: on pre-0.1.7 runtimes those callbacks never run,
// so the settings page is never requested and the legacy footer button stays.
expect(
  !names.includes("settings.section"),
  "no settings.section inject right after apply() (legacy path is untouched)"
);
expect(
  !names.includes("settings.section.icon"),
  "no settings.section.icon inject right after apply() (legacy path is untouched)"
);

// --- drive the inject callbacks (as the declaring slot would) --------------
const driveInject = (slotName) => {
  const entry = injects.find((i) => i.slotName === slotName);
  if (!entry) throw new Error(`no inject registered for slot "${slotName}"`);
  const dispose = entry.callback();
  if (typeof dispose !== "function") throw new Error("inject callback must return its registration disposer");
  ok(`inject fires for ${slotName} and registers one entry`);
  return entry;
};

const countInject = (slotName) => injects.filter((i) => i.slotName === slotName).length;

// The first declared 0.1.7 sidebar slot flips the version switch and asks
// for the two settings slots — exactly once, no matter how many sidebar
// slots fire afterwards.
try {
  driveInject("sidebar.workspaces.session.menu.item");
} catch (error) {
  fail("inject fires for sidebar.workspaces.session.menu.item", error);
}
expect(
  injects.length === 5,
  `the 0.1.7 sidebar slot adds the two settings injects (got ${injects.length} injects: ${JSON.stringify(injects.map((i) => i.slotName))})`
);
expect(countInject("settings.section") === 1, "settings.section requested exactly once");
expect(countInject("settings.section.icon") === 1, "settings.section.icon requested exactly once");

try {
  driveInject("sidebar.workspaces.session.row.action");
} catch (error) {
  fail("inject fires for sidebar.workspaces.session.row.action", error);
}
expect(
  injects.length === 5,
  `the second 0.1.7 sidebar slot does not re-request the settings slots (got ${injects.length} injects)`
);
expect(countInject("settings.section") === 1, "settings.section still requested only once after the second sidebar slot");
expect(countInject("settings.section.icon") === 1, "settings.section.icon still requested only once after the second sidebar slot");

try {
  driveInject("sidebar.footer.action");
} catch (error) {
  fail("inject fires for sidebar.footer.action", error);
}
try {
  driveInject("settings.section");
} catch (error) {
  fail("inject fires for settings.section", error);
}
try {
  driveInject("settings.section.icon");
} catch (error) {
  fail("inject fires for settings.section.icon", error);
}

const bySlot = new Map(registrations.map((r) => [r.options.name, r]));
const menu = bySlot.get("sidebar.workspaces.session.menu.item");
const row = bySlot.get("sidebar.workspaces.session.row.action");
const foot = bySlot.get("sidebar.footer.action");
const section = bySlot.get("settings.section");
const sectionIcon = bySlot.get("settings.section.icon");

expect(menu && menu.options.id === "dsh-archive-manager.delete" && menu.options.order === 450, "menu entry id/order (delete after shipped rows)");
expect(row && row.options.id === "dsh-archive-manager.delete" && row.options.order === 300, "row entry id/order (delete after archive/pin)");
expect(foot && foot.options.id === "archive-manager", "footer entry still registered for the confirm dialog");

// --- the settings-shell registrations (modern mode only) ------------------
expect(registrations.length === 5, `five slot registrations in total (got ${registrations.length})`);
expect(section && section.options.id === "archive-manager", "settings section id");
expect(section && section.options.order === 35, "settings section order (35)");
expect(
  section && typeof section.options.label === "function" && section.options.label() === "归档管理",
  "settings section label is a thunk returning 「归档管理」"
);
expect(section && typeof section.component === "function", "settings section renders a real component");
expect(sectionIcon && sectionIcon.options.id === "archive-manager", "settings section icon uses the same id as the page");
expect(sectionIcon && typeof sectionIcon.component === "function", "settings section icon renders a real component");

// The legacy style tag must be cleared once modern mode is marked.
const legacyTag = styleTags[1];
expect(legacyTag !== undefined && legacyTag.textContent === "", "markModern clears the footer-column CSS");

console.log(`\n${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
process.exit(failures === 0 ? 0 : 1);
