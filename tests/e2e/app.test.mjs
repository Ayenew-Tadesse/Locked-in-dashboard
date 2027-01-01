// End-to-end tests in a real browser, against demo mode (?demo=1, in-memory
// data) so they need no database. Run: npm run test:e2e
// Needs Playwright with Chromium (npm i -g playwright && npx playwright install chromium).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";

// Previews sit behind the original password screen. Tests unlock it the way
// a remembered device does (the stored fingerprint of the password).
const ACCESS_HASH = /var ACCESS_HASH = "([0-9a-f]*)";/.exec(readFileSync(new URL("../../index.html", import.meta.url), "utf8"))[1];
async function unlockedPage(opts) {
  const page = await browser.newPage(opts);
  await page.addInitScript((h) => { try { sessionStorage.setItem("lockedin_unlock", h); } catch { /* ignore */ } }, ACCESS_HASH);
  return page;
}

async function loadPlaywright() {
  try { return await import("playwright"); } catch {
    const globalRoot = execSync("npm root -g").toString().trim();
    return createRequire(globalRoot + "/")("playwright");
  }
}

const PORT = 5000 + Math.floor(Math.random() * 900);
const BASE = `http://localhost:${PORT}/`;
let server, browser, pw;

before(async () => {
  pw = await loadPlaywright();
  server = spawn(process.execPath, ["scripts/serve.mjs"], { env: { ...process.env, PORT: String(PORT) }, stdio: "ignore" });
  await new Promise((r) => setTimeout(r, 600));
  browser = await pw.chromium.launch();
});
after(async () => { await browser?.close(); server?.kill(); });

// `at`: a pretend date and time, for things that depend on the calendar.
async function open(hash = "", viewport = { width: 1280, height: 900 }, at = null) {
  const page = await unlockedPage({ viewport });
  if (at) await page.clock.setFixedTime(new Date(at));
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await page.goto(BASE + "?demo=1" + (hash ? "#/" + hash : ""));
  // Pages from the ☰ menu open full screen (no tab row).
  await page.waitForSelector(/^(profile|projects|apps|portfolio|resume|settings)\b/.test(hash) ? "#li-back" : "#li-nav .li-nav-link");
  page.errors = errors;
  return page;
}
const today = () => { const d = new Date(); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); };
// A ☰ item: the ☰ is top left on phones and tablets, at the right of the tab row on laptops and desktops.
async function menuItem(page, sel) {
  const btn = (await page.locator("#li-menu-btn").isVisible()) ? "#li-menu-btn" : (await page.locator("#li-menu-btn-desk").isVisible()) ? "#li-menu-btn-desk" : null;
  if (btn) await page.click(btn);
  // Computers: the sidebar has these links; the same menu still opens when asked.
  else await page.evaluate(async () => (await import(new URL("app/ui/menu.js", location.href).href)).openMenu());
  await page.waitForSelector("#li-menu:not([hidden])");
  return page.locator(`#li-menu ${sel}`);
}
// On weekdays the demo's two sample colleagues each have a task in progress today.
const colleaguesToday = () => ([0, 6].includes(new Date().getDay()) ? 0 : 2);
function shift(key, n) { const d = new Date(key + "T12:00:00"); d.setDate(d.getDate() + n); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); }
// Completing a task asks for a Learning log; tests that don't need it skip it.
async function skipLearningLog(page) {
  await page.waitForSelector("#li-modal .li-learning, #li-modal textarea[name=learning_changed]");
  await page.locator("#li-modal .li-form-actions [data-close]").click();
  await page.waitForSelector("#li-modal", { state: "detached" });
}
// Visible rows only: the Overview's Tasks card stays in the page (hidden) on other tabs.
const row = (page, title) => page.locator(".li-task:visible", { has: page.locator(".li-task-title", { hasText: title }) });
// The same, inside the current page only (on laptops the Tasks card beside it can list the same task).
const viewRow = (page, title) => page.locator("#li-view .li-task:visible", { has: page.locator(".li-task-title", { hasText: title }) });

test("create a task with every field, then edit it", async () => {
  const page = await open("today");
  await page.click(".li-view-head [data-new-task]");
  const f = page.locator("#li-modal form");
  await f.locator("[name=title]").fill("E2E: write launch post");
  await f.locator("[name=description]").fill("For the blog");
  await f.locator("[name=due_date]").fill(shift(today(), 3));
  await f.locator("[name=priority]").selectOption("high");
  await f.locator("[name=category]").fill("Writing");
  await f.locator("[name=milestone_id]").selectOption({ label: "Launch personal portfolio" });
  await f.locator("[name=estimated_minutes]").fill("60");
  await f.locator("[name=actual_minutes]").fill("25");
  await f.locator("[name=completion_percentage]").fill("40");
  await f.locator("[name=notes]").fill("Draft first");
  await f.locator("button[type=submit]").click();
  const r = row(page, "E2E: write launch post");
  await r.waitFor();
  const meta = await r.locator(".li-task-meta").innerText();
  assert.match(meta, /IN PROGRESS/i, "40% moves the status to In Progress");
  assert.match(meta, /HIGH/i);
  assert.match(meta, /Writing/);
  assert.match(meta, /Launch personal portfolio/);
  assert.match(meta, /25m \/ 1h/);
  assert.match(meta, /40%/);
  assert.match(await r.locator(".li-task-notes").innerText(), /Draft first/);

  await r.locator(".li-task-title").click();
  await page.click('#li-modal [data-detail="edit"]');
  await page.locator("#li-modal [name=title]").fill("E2E: publish launch post");
  await page.locator("#li-modal [name=priority]").selectOption("urgent");
  await page.locator("#li-modal button[type=submit]").click();
  await row(page, "E2E: publish launch post").waitFor();
  assert.match(await row(page, "E2E: publish launch post").innerText(), /URGENT/i);
  assert.equal(await row(page, "E2E: write launch post").count(), 0);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("complete, reopen and change status; scores and the original checklist update", async () => {
  const page = await open("today");
  const scoreBefore = await page.locator(".li-tile", { hasText: "Daily score" }).locator(".li-tile-value").innerText();
  const r = viewRow(page, "Test keyboard handling on iOS");
  await r.locator("[data-act=toggle]").click();
  await skipLearningLog(page);
  await page.waitForFunction(() => document.querySelector('.li-task.st-completed .li-task-title')?.textContent);
  assert.match(await viewRow(page, "Test keyboard handling on iOS").getAttribute("class"), /st-completed/);
  const scoreAfter = await page.locator(".li-tile", { hasText: "Daily score" }).locator(".li-tile-value").innerText();
  assert.ok(parseInt(scoreAfter) > parseInt(scoreBefore), `score rose (${scoreBefore} -> ${scoreAfter})`);
  // The Overview's Tasks card reflects it too: 3 of the team's 5 today
  // (7 on weekdays, when the sample colleagues are working too).
  // (Switch tabs in-page: reloading would reset the demo data.)
  await page.click('#li-nav a[href="#/"]');
  await page.waitForSelector("#li-tasks-card:not([hidden]) .today-progress");
  assert.equal(await page.locator("#li-tasks-card .today-progress").innerText(), `3/${5 + colleaguesToday()}`);
  await page.click('#li-nav a[href="#/today"]');
  await viewRow(page, "Test keyboard handling on iOS").waitFor();

  await viewRow(page, "Test keyboard handling on iOS").locator("select[data-act=status]").selectOption("in_progress");
  await page.waitForFunction(() => [...document.querySelectorAll(".li-task.st-in_progress .li-task-title")].some((e) => e.textContent.includes("keyboard")));
  await viewRow(page, "Test keyboard handling on iOS").locator("select[data-act=status]").selectOption("not_started");
  await page.waitForFunction(() => [...document.querySelectorAll(".li-task.st-not_started .li-task-title")].some((e) => e.textContent.includes("keyboard")));
  await page.close();
});

test("a task with a past deadline becomes overdue automatically, and can be moved to today", async () => {
  const page = await open("today", { width: 820, height: 900 }); // the Tasks tab (computers reach Tasks from the Overview)
  await page.click(".li-view-head [data-new-task]");
  await page.locator("#li-modal [name=title]").fill("E2E: late thing");
  await page.locator("#li-modal [name=date]").fill(shift(today(), -3));
  await page.locator("#li-modal [name=due_date]").fill(shift(today(), -1));
  await page.locator("#li-modal button[type=submit]").click();
  const r = row(page, "E2E: late thing");
  await r.waitFor();
  assert.match(await r.getAttribute("class"), /st-overdue/);
  assert.match(await r.innerText(), /OVERDUE/i);
  assert.match(await r.innerText(), /yesterday/);
  await page.click('#li-nav [data-view=tasks]');
  await page.click('.li-status-tabs a:has-text("Overdue")');
  await page.waitForFunction(() => location.hash === "#/tasks?status=overdue");
  await page.waitForSelector('.li-status-tabs a[href="#/tasks?status=overdue"].on');
  assert.equal(await row(page, "E2E: late thing").count(), 1, "shows under Overdue");
  assert.ok((await page.locator("#li-view .li-task:not(.st-overdue)").count()) === 0, "shows only overdue tasks");
  await page.click('.li-status-tabs a[href="#/tasks"]');
  await page.waitForSelector('.li-status-tabs a[href="#/tasks"].on');
  assert.ok((await page.locator("#li-view .li-task:not(.st-overdue)").count()) > 0, "All lists every task");
  await page.close();
});

test("delete a task", async () => {
  const page = await open("today");
  await row(page, "Stand-up notes").locator("[data-act=delete]").click();
  await page.locator("#li-modal button[type=submit]").click();
  await page.waitForFunction(() => ![...document.querySelectorAll(".li-task-title")].some((e) => e.textContent === "Stand-up notes"));
  await page.close();
});

test("milestones: create, link tasks, automatic completion", async () => {
  const page = await open("milestones");
  await page.click("#li-add-ms");
  await page.locator("#li-modal [name=title]").fill("E2E milestone");
  await page.locator("#li-modal [name=deadline]").fill(shift(today(), 30));
  await page.locator("#li-modal button[type=submit]").click();
  await page.waitForSelector(".li-ms-progress.big");
  assert.match(await page.locator(".li-dl").innerText(), /0 total/);
  for (const t of ["E2E ms task A", "E2E ms task B"]) {
    await page.click(".li-card-head [data-new-task]");
    await page.locator("#li-modal [name=title]").fill(t);
    await page.locator("#li-modal button[type=submit]").click();
    await row(page, t).waitFor();
  }
  assert.match(await page.locator(".li-dl").innerText(), /2 total · 0 completed · 2 remaining/);
  await row(page, "E2E ms task A").locator("[data-act=toggle]").click();
  await skipLearningLog(page);
  await page.waitForFunction(() => document.querySelector(".li-ms-progress.big > b").textContent === "50%");
  await row(page, "E2E ms task B").locator("[data-act=toggle]").click();
  await skipLearningLog(page);
  await page.waitForFunction(() => document.querySelector(".li-ms-progress.big > b").textContent === "100%");
  assert.match(await page.locator(".li-dl").innerText(), /Completed/);
  await page.goto(BASE + "?demo=1#/milestones?show=done");
  await page.waitForSelector(".li-ms-card");
  assert.match(await page.locator(".li-ms-grid").innerText(), /E2E milestone/);
  await page.close();
});

test("calendar: click a date, see its tasks, add one", async () => {
  const page = await open("calendar");
  const day = shift(today(), 1);
  await page.click(`.li-cal [data-day="${day}"]`);
  await page.waitForFunction((d) => document.querySelector(`.li-cal [data-day="${d}"]`)?.classList.contains("selected"), day);
  assert.match(await page.locator("#li-cal-day").innerText(), /Portfolio: add contact form/);
  await page.locator("#cal-quick input[name=title]").fill("E2E calendar task");
  await page.locator("#cal-quick button[type=submit]").click();
  await row(page, "E2E calendar task").waitFor();
  assert.match(await page.locator(`.li-cal [data-day="${day}"]`).innerText(), /E2E calendar task/);
  await page.close();
});

test("week navigation and weekly numbers", async () => {
  const page = await open("week");
  const title = await page.locator(".li-h2").innerText();
  await page.click('a[aria-label="Previous week"]');
  await page.waitForFunction((t) => document.querySelector(".li-h2").textContent !== t, title);
  assert.ok((await page.locator(".li-bc-col").count()) === 7);
  assert.match(await page.locator(".li-view").innerText(), /best day/i);
  await page.click('a[aria-label="Next week"]');
  await page.waitForFunction((t) => document.querySelector(".li-h2").textContent === t, title);
  await page.close();
});

test("quarter view: switch quarters, add a goal with progress", async () => {
  const page = await open("quarter");
  await page.click("#li-add-goal");
  await page.locator("#li-modal [name=title]").fill("E2E goal");
  await page.locator("#li-modal [name=target]").fill("10");
  await page.locator("#li-modal [name=current_progress]").fill("8");
  await page.locator("#li-modal button[type=submit]").click();
  await page.waitForFunction(() => document.querySelector(".li-goals").textContent.includes("E2E goal"));
  const goal = page.locator(".li-goals li", { hasText: "E2E goal" });
  assert.match(await goal.innerText(), /80%/);
  assert.match(await goal.innerText(), /████████░░/);
  await page.click('.li-nav-btns a:text("Q1")');
  await page.waitForFunction(() => document.querySelector(".li-h2").textContent.startsWith("Q1"));
  await page.close();
});

test("Tasks: a tab on phones and tablets; every task, no filters", async () => {
  const page = await open("", { width: 820, height: 900 });
  const tabs = (await page.locator("#li-nav .li-nav-scroll .li-nav-link").allInnerTexts()).map((t) => t.replace(/\s*\d+\+?$/, "").trim());
  assert.deepEqual(tabs.slice(0, 4).map((t) => t.trim()), ["Overview", "Today", "Tasks", "Calendar"]);
  await page.click('#li-nav [data-view=tasks]');
  await page.waitForFunction(() => location.hash === "#/tasks");
  await page.waitForSelector("#li-task-results .li-task");
  assert.equal(await page.locator("#li-filters, .li-search, #li-view select[name=priority]").count(), 0, "no filters");
  assert.match(await page.textContent("#li-view .li-h2"), /^\d+ tasks?$/);
  // One button per status, each with its count; each shows only that status.
  const statusTabs = page.locator(".li-status-tabs a");
  assert.deepEqual((await statusTabs.allInnerTexts()).map((t) => t.replace(/\s*\d+$/, "").trim()), ["All", "Available", "Ongoing", "Completed", "Overdue", "Assigned by me"]);
  const statusOf = { Available: "st-not_started", Ongoing: "st-in_progress", Completed: "st-completed", Overdue: "st-overdue" };
  for (const [label, cls] of Object.entries(statusOf)) {
    const btn = statusTabs.filter({ hasText: label });
    const count = Number((await btn.innerText()).match(/(\d+)$/)[1]);
    await btn.click();
    await page.waitForFunction((l) => document.querySelector(".li-status-tabs .on")?.textContent.startsWith(l), label);
    const rows = page.locator("#li-task-results .li-task");
    assert.equal(await rows.count(), count, `${label}: count matches`);
    for (const c of await rows.evaluateAll((els) => els.map((e) => e.className))) assert.ok(c.includes(cls), `${label}: only ${cls}`);
  }
  // The Overview's Overdue tile opens the Overdue button.
  await page.goto(BASE + "?demo=1");
  await page.click('.li-tile[data-href="#/tasks?status=overdue"]');
  await page.waitForSelector('.li-status-tabs .on:has-text("Overdue")');
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("settings: Delete all tasks asks you to type DELETE, then removes yours and keeps your team's", async () => {
  const page = await open("settings");
  const counts = () => page.evaluate(async () => { const { state } = await import(new URL("app/state.js", location.href).href);
    return { mine: state.tasks.length, team: state.teamTasks.length, milestones: state.milestones.length }; });
  const before = await counts();
  assert.ok(before.mine > 0 && before.team > 0);
  await page.click("#li-delete-tasks");
  assert.equal(await page.innerText("#li-modal-title"), `Delete all ${before.mine} tasks?`);
  const [file] = await Promise.all([page.waitForEvent("download"), page.click("#li-delete-backup")]);
  assert.equal(JSON.parse(readFileSync(await file.path(), "utf8")).tasks.length, before.mine, "the backup has every task");
  await page.click("#li-modal button[type=submit]");
  assert.match(await page.innerText("#li-modal .li-form-error"), /Type DELETE/);
  assert.deepEqual(await counts(), before, "nothing deleted without the word");
  await page.fill("#li-modal [name=confirm]", "delete");
  await page.click("#li-modal button[type=submit]");
  await page.waitForSelector("#li-modal", { state: "detached" });
  assert.deepEqual(await counts(), { ...before, mine: 0 });
  assert.ok(await page.locator("#li-delete-tasks").isDisabled());
  // Still gone after loading everything again.
  await page.evaluate(async () => (await import(new URL("app/state.js", location.href).href)).reload());
  assert.deepEqual(await counts(), { ...before, mine: 0 });
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("Delete all tasks: colleagues don't get the button", async () => {
  const page = await dbPage({ signedIn: true, role: "member", assigned: true });
  await page.waitForSelector("#li-nav .li-nav-link");
  await page.evaluate(() => { document.querySelector("#li-modal")?.remove(); location.hash = "#/settings"; });
  await page.waitForSelector("#li-export");
  assert.equal(await page.locator("#li-delete-tasks").count(), 0);
  await page.close();
});

test("settings: the scoring formula is visible and editable; API tokens are shown once", async () => {
  const page = await open("settings");
  assert.match(await page.locator(".li-formula").innerText(), /task completion ×40/);
  await page.fill('[name="weights.completion"]', "55");
  await page.click("#li-scoring-form button[type=submit]");
  await page.waitForFunction(() => document.querySelector(".li-formula").textContent.includes("×55"));
  await page.click("#li-new-token");
  await page.locator("#li-modal button[type=submit]").click();
  const token = await page.locator("#li-token-value").inputValue();
  assert.match(token, /^lki_[A-Za-z0-9_-]{40,}$/);
  await page.locator("#li-modal [data-close]").first().click();
  await page.waitForSelector(".li-tokens");
  const list = await page.locator(".li-tokens").innerText();
  assert.ok(list.includes(token.slice(0, 10)) && !list.includes(token), "only the prefix is listed");
  await page.close();
});

test("assign one task to several people; the owner keeps, edits, extends, revokes and deletes it", async () => {
  const page = await open("tasks");
  await page.click(".li-view-head [data-new-task]");
  await page.locator("#li-modal [name=title]").fill("E2E: shared release notes");
  // Tick Ana and Ben, untick yourself.
  const box = (name) => page.locator("#li-modal .li-assignees label", { hasText: name }).locator("input");
  await box("Me").uncheck();
  await box("Ana").check();
  await box("Ben").check();
  await page.locator("#li-modal button[type=submit]").click();
  await page.waitForSelector(".li-toast, #li-toast", { state: "attached" }).catch(() => {});
  // Assigned by me keeps it, one line per person.
  await page.click('.li-status-tabs a:has-text("Assigned by me")');
  const card = page.locator(".li-assignment", { hasText: "E2E: shared release notes" });
  await card.waitFor();
  assert.deepEqual(await card.locator(".li-asg-name").allInnerTexts(), ["Ana (sample)", "Ben (sample)"]);
  assert.match(await card.innerText(), /0\/2 done/);
  // Edit once: every copy changes.
  await card.locator("[data-edit-assignment]").click();
  await page.locator("#li-modal [name=due_date]").fill(shift(today(), 3));
  await page.locator("#li-modal [name=title]").fill("E2E: release notes v2");
  await page.locator("#li-modal button[type=submit]").click();
  const card2 = page.locator(".li-assignment", { hasText: "E2E: release notes v2" });
  await card2.waitFor();
  assert.equal(await page.locator(".li-assignment", { hasText: "E2E: shared release notes" }).count(), 0);
  // Add a person (you).
  await card2.locator("[data-add-person]").click();
  await page.locator("#li-modal .li-assignees label", { hasText: "Me" }).locator("input").check();
  await page.locator("#li-modal button[type=submit]").click();
  await page.waitForFunction(() => [...document.querySelectorAll(".li-assignment")].some((c) => c.textContent.includes("v2") && c.querySelectorAll(".li-asg-name").length === 3));
  assert.equal(await card2.locator("[data-add-person]").count(), 0, "everyone has it: no one left to add");
  // Revoke it from Ben.
  await card2.locator(".li-asg-people li", { hasText: "Ben" }).locator("[data-revoke]").click();
  await page.locator("#li-modal button[type=submit]").click();
  await page.waitForFunction(() => [...document.querySelectorAll(".li-assignment")].some((c) => c.textContent.includes("v2") && c.querySelectorAll(".li-asg-name").length === 2));
  assert.deepEqual(await card2.locator(".li-asg-name").allInnerTexts(), ["Ana (sample)", "You"]);
  // Your copy is on your own list too.
  // Delete it for everyone.
  await card2.locator("[data-delete-assignment]").click();
  await page.locator("#li-modal button[type=submit]").click();
  await page.waitForFunction(() => ![...document.querySelectorAll(".li-assignment")].some((c) => c.textContent.includes("v2")));
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("a dot on Tasks counts your unfinished tasks (red when some are overdue); the Team card shows each person's", async () => {
  const page = await open("", { width: 820, height: 900 });
  const dot = page.locator("#li-nav [data-view=tasks] .li-nav-dot");
  const unfinished = Number(await dot.innerText());
  assert.ok(unfinished > 0 && await dot.isVisible());
  assert.match(await dot.getAttribute("class"), /late/, "the demo has overdue tasks: red");
  // Finishing one lowers the count.
  await page.click("#li-nav [data-view=today]");
  await viewRow(page, "Test keyboard handling on iOS").locator("[data-act=toggle]").click();
  await skipLearningLog(page);
  await page.waitForFunction((n) => document.querySelector("#li-nav [data-view=tasks] .li-nav-dot").textContent === String(n - 1), unfinished);
  // Team card: Ben has an unfinished task.
  await page.click('#li-nav a[href="#/"]');
  const ben = page.locator("#li-team-card .li-tm-row", { hasText: "Ben" });
  assert.ok(Number(await ben.locator(".li-nav-dot").innerText()) >= 1);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("computers: everything in the sidebar (no ☰); tablets: the ☰ at the right of the tab row; phones: the ☰ on the left", async () => {
  const page = await open("", { width: 1280, height: 800 });
  assert.ok(await page.locator("#li-menu-btn").isHidden(), "the top-left ☰ is hidden on a wide screen");
  const desk = page.locator("#li-menu-btn-desk");
  assert.ok(await desk.isHidden(), "no ☰ on a computer: its links are in the sidebar");
  const side = await page.locator("#li-nav").boundingBox();
  assert.ok(side.x < 40 && side.width < 300 && side.height > 600, "a sidebar on the left");
  assert.equal(await page.locator("#li-nav .li-side-logo").innerText(), "Locked In");
  const vis = (sel) => page.locator(`#li-nav ${sel}`).evaluateAll((els) => els.filter((e) => e.offsetParent).map((e) => e.innerText.replace(/\s*\d+\+?$/, "").trim()));
  assert.deepEqual(await vis(".li-nav-scroll .li-nav-link"), ["Overview", "Today", "Calendar", "Milestones", "Analytics", "Team"]);
  assert.deepEqual(await vis("#li-side-projects .li-nav-link"), ["Projects", "Portfolio", "Case studies", "Resume", "View apps", "Projects"]);
  assert.deepEqual(await vis("#li-side-foot .li-nav-link"), ["Profile", "Daily report", "Settings", "Log out"]);
  // Projects folds away (remembered); Case studies opens its list.
  await page.click('[data-side-toggle="projects"]');
  assert.ok(await page.locator("#li-side-projects-list").isHidden());
  await page.click('[data-side-toggle="projects"]');
  await page.click('[data-side-toggle="cases"]');
  assert.ok(await page.locator("#li-side-cases .li-side-case--new").isVisible(), "+ New case study");
  // The projects list: All projects, then each project; one opens the Projects page at its row.
  await page.click('[data-side-toggle="plist"]');
  assert.deepEqual(await page.locator("#li-side-plist .li-side-case").allInnerTexts(), ["All projects", "Guxo Flights", "Guxo", "Gexi"]);
  await page.click('#li-side-plist [data-side-project]:has-text("Gexi")');
  await page.waitForSelector('[data-project].li-flash');
  assert.match(await page.locator('[data-project].li-flash').innerText(), /Gexi/);
  await page.click('[data-side-toggle="plist"]');
  // A page from the sidebar keeps the sidebar, with that page highlighted.
  await page.click('#li-side-foot a[href="#/settings"]');
  await page.waitForSelector(".li-formula");
  assert.ok(await page.locator("#li-nav").isVisible(), "the sidebar stays on Settings");
  assert.equal(await page.locator('#li-side-foot [data-side="settings"]').getAttribute("aria-current"), "page");
  await page.click('#li-side-projects a[href="#/portfolio"]');
  await page.waitForSelector("#li-back");
  assert.ok(await page.locator("#li-nav").isVisible(), "and on Portfolio");
  // Tablets (and phones in desktop view) too.
  await page.setViewportSize({ width: 820, height: 800 });
  await page.evaluate(() => { location.hash = "#/"; });
  await page.waitForSelector("#li-menu-btn-desk", { state: "visible" });
  assert.ok(await page.locator("#li-menu-btn").isHidden(), "no top-left ☰ on a tablet");
  const t = await page.locator("#li-nav .li-nav-scroll").boundingBox(), tb = await desk.boundingBox();
  assert.ok(Math.abs((t.y + t.height / 2) - (tb.y + tb.height / 2)) < 12 && tb.x + tb.width > 820 - 80, "tablet: on the right of the tabs");
  await page.setViewportSize({ width: 390, height: 800 });
  await page.waitForSelector("#li-menu-btn", { state: "visible" });
  assert.ok(await desk.isHidden(), "phones use the top-left ☰");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("View apps: each app on a phone with its name and description; Try the app on live ones", async () => {
  const page = await open("apps", { width: 1280, height: 860 });
  await page.waitForSelector(".li-apps");
  assert.equal(await page.textContent("#li-page-title"), "View apps");
  const apps = page.locator(".li-app");
  assert.deepEqual(await apps.locator(".li-app-title").allInnerTexts(), ["Guxo Flights", "Guxo", "Gexi"]);
  assert.equal(await apps.locator(".pf-mini-phone").count(), 3, "a phone for each");
  assert.match(await apps.nth(0).locator(".li-app-desc").innerText(), /Flight booking/);
  const box = await apps.nth(0).locator(".pf-mini-phone").boundingBox(), label = await apps.nth(0).locator(".li-app-label").boundingBox();
  assert.ok(label.y >= box.y + box.height, "the name and description are under the phone");
  assert.equal(await apps.nth(0).locator("a[data-try]").count(), 1, "a live app can be tried");
  assert.equal(await apps.nth(2).locator("a[data-try]").count(), 0, "no live link, nothing to try");
  await apps.nth(0).locator("a[data-try]").click();
  await page.waitForSelector(".pf-phone-overlay");
  await page.keyboard.press("Escape");
  // The sidebar has it highlighted; phones get it from the ☰ too.
  assert.equal(await page.locator('#li-side-projects [data-side="apps"]').getAttribute("aria-current"), "page");
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390, "fits a phone");
  assert.equal(await (await menuItem(page, 'a[href="#/apps"]')).count(), 1);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("light / dark switch: easy to see in both themes", async () => {
  const page = await open("", { width: 1280, height: 800 });
  const contrast = () => page.evaluate(() => {
    const lum = (c) => { const [r, g, b] = c.match(/\d+(\.\d+)?/g).slice(0, 3).map((v) => { v = v / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
    const a = lum(getComputedStyle(document.querySelector(".li-switch")).backgroundColor), b = lum(getComputedStyle(document.body).backgroundColor);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  });
  for (let i = 0; i < 2; i++) {
    assert.ok(await contrast() >= 1.3, `the switch's track stands out from the page (${await page.evaluate(() => document.documentElement.dataset.theme)})`);
    await page.click(".li-switch");
  }
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("work pages end with their own content: no Overview cards underneath (the Overview keeps them)", async () => {
  for (const width of [1280, 390]) {
    const page = await open("", { width, height: 800 });
    assert.ok(await page.locator(".dash-grid").isVisible(), `the Overview shows its cards at ${width}px`);
    for (const v of ["today", "tasks", "calendar", "week", "quarter", "milestones", "analytics", "team"]) {
      await page.evaluate((h) => { location.hash = "#/" + h; }, v);
      await page.waitForSelector("#li-view:not([hidden])");
      assert.ok(await page.locator(".dash-grid").isHidden(), `${v} at ${width}px: no Objective / Activity underneath`);
    }
    await page.click('#li-nav a[href="#/"]');
    await page.waitForSelector(".dash-grid", { state: "visible" });
    assert.deepEqual(page.errors, []);
    await page.close();
  }
});

test("messages: a chat button (bottom right) with the unread count; team and one-to-one chats; send and delete; phone and computer", async () => {
  const page = await open("", { width: 390, height: 844 });
  await page.evaluate(() => document.querySelector("#li-modal")?.remove());
  assert.equal(await page.locator('#li-nav [data-view="messages"]').count(), 0, "no Messages tab: it's the chat button");
  const fab = page.locator("#li-chat-fab");
  const box = await fab.boundingBox();
  assert.ok(box.x + box.width > 390 - 30 && box.y + box.height > 844 - 30, "bottom right");
  assert.equal(await fab.locator(".li-nav-dot").innerText(), "3", "2 team messages + 1 direct message unread");
  assert.equal(await fab.getAttribute("aria-label"), "Messages, 3 unread");
  // Phone: full screen, the conversation list first.
  await fab.click();
  const panel = page.locator("#li-chat-panel");
  await panel.locator(".li-msgs-list .li-msgs-convo").first().waitFor();
  const p = await panel.boundingBox();
  assert.ok(p.x === 0 && p.y === 0 && p.width === 390 && p.height === 844, "phones: full screen");
  assert.deepEqual(await panel.locator(".li-msgs-convo .li-msgs-who b").allInnerTexts(), ["Team", "Ana (sample)", "Ben (sample)"]);
  assert.equal(await panel.locator('.li-msgs-convo[data-convo="sample-ben"] .li-nav-dot').innerText(), "1", "Ben's direct message is unread");
  assert.ok(await panel.locator(".li-msgs-thread").isHidden(), "the list first");
  // Open the team chat, with Back.
  await panel.locator('.li-msgs-convo[data-convo="group"]').click();
  await panel.locator(".li-msgs-thread").waitFor();
  assert.ok(await panel.locator(".li-msgs-list").isHidden());
  assert.match(await panel.locator(".li-chat-log").innerText(), /Ana \(sample\)[\s\S]*Picking up the trips list[\s\S]*Ben \(sample\)[\s\S]*booking flow on Android/);
  await page.waitForFunction(() => document.querySelector("#li-chat-fab .li-nav-dot").textContent === "1", null, { timeout: 5000 });
  // Send (Enter sends).
  await panel.locator(".li-chat-form textarea").fill("On it, thanks both");
  await panel.locator(".li-chat-form textarea").press("Enter");
  await panel.locator(".li-chat-msg.mine", { hasText: "On it, thanks both" }).waitFor();
  // Back, then one-to-one with Ben.
  await panel.locator(".li-msgs-back").click();
  await panel.locator('.li-msgs-convo[data-convo="sample-ben"]').click();
  assert.match(await panel.locator(".li-chat-log").innerText(), /payment screen/);
  assert.equal((await panel.locator(".li-chat-log").innerText()).includes("On it, thanks both"), false, "team messages stay in Team");
  await panel.locator(".li-chat-form textarea").fill("Sure, 2pm?");
  await panel.locator(".li-chat-form button[type=submit]").click();
  const mine = panel.locator(".li-chat-msg.mine", { hasText: "Sure, 2pm?" });
  await mine.waitFor();
  // Delete your own message (the question shows over the chat; the chat stays open).
  await mine.locator(".li-chat-del").click();
  await page.locator("#li-modal button[type=submit]").click();
  await mine.waitFor({ state: "detached" });
  assert.ok(await panel.isVisible(), "still open after deleting");
  assert.ok(await fab.locator(".li-nav-dot").isHidden(), "nothing unread now");
  // A draft survives closing and opening again.
  await panel.locator(".li-chat-form textarea").fill("half-written");
  await panel.locator("[data-dock-close]").click();
  assert.ok(await panel.isHidden());
  await fab.click();
  assert.equal(await panel.locator(".li-chat-form textarea").inputValue(), "half-written", "what you typed stays");
  // Computer: a window above the button, over whatever page you're on; Esc closes it.
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.evaluate(() => { location.hash = "#/calendar"; });
  await fab.click();
  const w = await panel.boundingBox(), f = await fab.boundingBox();
  assert.ok(w.width <= 380 && w.y + w.height <= f.y && w.x + w.width >= f.x + f.width - 2, "a window above the button, bottom right");
  assert.equal(await page.evaluate(() => location.hash), "#/calendar", "the page underneath stays");
  await page.keyboard.press("Escape");
  assert.ok(await panel.isHidden(), "Esc closes it");
  // Old links to #/messages open the chat.
  await page.evaluate(() => { location.hash = "#/messages"; });
  await panel.waitFor();
  assert.equal(await page.evaluate(() => location.hash), "#/");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("messages: a ding for new messages from others (not your own, not on load); the 🔔 turns it off and is remembered", async () => {
  const page = await open("", { width: 1280, height: 800 });
  await page.evaluate(() => { window.__chimes = 0; window.addEventListener("li:chime", () => window.__chimes++); });
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => window.__chimes), 0, "no ding for messages already there");
  const arrive = (m) => page.evaluate(async (m) => {
    const { incomingMessage } = await import(new URL("app/views/messages.js", location.href).href);
    const { state } = await import(new URL("app/state.js", location.href).href);
    incomingMessage({ team_id: state.team.id, recipient_id: null, created_at: new Date().toISOString(), ...m, sender_id: m.sender_id === "me" ? state.me : m.sender_id });
  }, m);
  await arrive({ id: "live-1", sender_id: "sample-ana", body: "Live from Ana" });
  assert.equal(await page.evaluate(() => window.__chimes), 1, "someone else's new message dings");
  assert.equal(await page.locator("#li-chat-fab .li-nav-dot").innerText(), "4", "and counts as unread");
  await page.waitForTimeout(1600);
  await arrive({ id: "live-1", sender_id: "sample-ana", body: "Live from Ana" });
  await arrive({ id: "live-2", sender_id: "me", body: "My own" });
  assert.equal(await page.evaluate(() => window.__chimes), 1, "no ding for a repeat or your own message");
  // Turn it off in the chat window: no ding, and it stays off after a reload.
  await page.click("#li-chat-fab");
  const bell = page.locator("#li-chat-panel [data-dock-sound]");
  assert.equal(await bell.getAttribute("aria-pressed"), "true");
  await bell.click();
  assert.equal(await bell.getAttribute("aria-pressed"), "false");
  assert.equal(await bell.innerText(), "🔕");
  await page.waitForTimeout(1600);
  await arrive({ id: "live-3", sender_id: "sample-ben", body: "Live from Ben" });
  assert.equal(await page.evaluate(() => window.__chimes), 1, "muted: no ding");
  await page.reload();
  await page.waitForSelector("#li-chat-fab");
  await page.click("#li-chat-fab");
  assert.equal(await page.locator("#li-chat-panel [data-dock-sound]").getAttribute("aria-pressed"), "false", "remembered on this device");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("messages: with no colleagues yet, the chat says who to invite", async () => {
  const page = await dbPage({ signedIn: true });
  await page.waitForSelector("#li-nav .li-nav-link");
  await page.keyboard.press("Escape"); // the first-visit profile question
  await page.waitForSelector("#li-modal", { state: "detached" });
  assert.ok(await page.locator("#li-chat-fab .li-nav-dot").isHidden(), "nothing unread");
  await page.click("#li-chat-fab");
  await page.waitForSelector("#li-chat-panel .li-msgs-note");
  assert.match(await page.textContent("#li-chat-panel .li-msgs-note"), /No one to message yet: invite someone from the Team page/);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("portfolio (owner): share links, what's on it, and a live preview", async () => {
  const page = await open("portfolio", { width: 390, height: 844 });
  await page.waitForSelector("#li-pf-preview .pf-hero");
  assert.equal(await page.textContent("#li-page-title"), "Portfolio");
  const preview = page.locator("#li-pf-preview");
  for (const id of ["#pf-activity", "#pf-projects", "#pf-milestones"]) assert.equal(await preview.locator(id).count(), 1, `${id} in the preview`);
  assert.equal(await preview.locator("#pf-work").count(), 0, "no empty How I work section while there's nothing to say");
  assert.ok(!/\(sample\)/.test(await preview.innerText()), "nothing about colleagues");
  // It opens on the view: no editor, no links on the page; Edit page and Share link on top.
  assert.equal(await page.locator("#li-pf-form, #li-pf-list").count(), 0, "just what hiring managers see");
  assert.match(await page.locator("#li-pagebar-actions").innerText(), /Edit page[\s\S]*Share link[\s\S]*Preview on web/);
  // Create a link (in the Share link window): shown once, with the page address and the secret after #.
  await pfShare(page);
  await page.waitForSelector("#li-pf-list .li-empty");
  await page.fill("#li-pf-new [name=name]", "Acme Corp");
  await page.click("#li-pf-new button[type=submit]");
  const url = await page.locator("#li-pf-url").inputValue();
  assert.match(url, /\/portfolio\.html#t=lip_[A-Za-z0-9_-]{40,}$/);
  await page.click("#li-modal [data-close]:has-text('Done')");
  const row = page.locator("#li-pf-list li", { hasText: "Acme Corp" });
  assert.match(await row.innerText(), /0 views · expires/);
  await pfShareClose(page);
  await pfEdit(page);
  // One "Edit portfolio" card: no duplicate or unused fields.
  for (const gone of ["d_title", "d_years", "headline", "bio", "d_tools", "d_skills", "d_ind[]", "d_collaboration", "d_different", "link_email"])
    assert.equal(await page.locator(`#li-pf-form [name="${gone}"]`).count(), 0, `${gone} is gone`);
  assert.equal(await page.locator("#li-pf-site-form, #li-pf-site").count(), 0, "one editor card");
  await openAllSections(page);
  // Introduction, numbers, experience, key skills; Save in the top bar; the preview follows.
  await page.fill("#li-pf-form [name=role]", "Senior UI/UX Designer");
  // The preview follows as you type, before Save.
  await page.waitForFunction(() => /Senior UI\/UX Designer/.test(document.querySelector("#li-pf-preview").textContent));
  await page.check("#li-pf-form [name=open_remote]");
  await page.fill("#li-pf-form [name=roles]", "Lead UX Designer");
  await page.fill("#li-pf-form [name=stat_num_0]", "5+");
  await page.fill("#li-pf-form [name=stat_label_0]", "Years of Experience");
  await page.click("#li-pf-exp-add");
  await page.fill('#li-pf-exp .li-pf-exp-row:last-child [data-k=role]', "Lead designer");
  await page.fill('#li-pf-exp .li-pf-exp-row:last-child [data-k=company]', "Guxo");
  await page.fill("#li-pf-form [name=highlights]", "Cut booking from 7 steps to 4\nBuilt a design system");
  await page.click("#li-pf-skill-add");
  await page.fill("#li-pf-skill-groups .li-pf-grouprow:last-child [data-k=title]", "Tools");
  await page.fill("#li-pf-skill-groups .li-pf-grouprow:last-child [data-k=items]", "Figma\nFramer");
  assert.equal(await page.textContent("#li-pf-save"), "Save •", "unsaved changes show on Save");
  await page.click("#li-pf-save");
  await page.waitForSelector("#li-pf-preview .pf-s-hero");
  assert.equal(await page.textContent("#li-pf-save"), "Save");
  assert.match(await preview.innerText(), /Senior UI\/UX Designer[\s\S]*Open to remote[\s\S]*Looking for: Lead UX Designer[\s\S]*5\+\s*Years of Experience[\s\S]*Cut booking from 7 steps to 4[\s\S]*Lead designer · Guxo/);
  assert.match(await preview.locator("#pf-keyskills").innerText(), /Tools[\s\S]*Figma[\s\S]*Framer/);
  // Unsaved typing is shown in the preview, and leaving without saving drops it.
  await page.fill("#li-pf-form [name=roles]", "Design Director");
  await page.waitForFunction(() => /Looking for: Design Director/.test(document.querySelector("#li-pf-preview").textContent));
  // Saved: it's all there after reopening the page.
  await page.evaluate(() => { location.hash = "#/settings"; });
  await page.waitForSelector(".li-formula");
  await page.evaluate(() => { location.hash = "#/portfolio"; });
  await page.waitForSelector("#li-pf-edit");
  assert.equal(await page.locator("#li-pf-form").count(), 0, "back on the view");
  await pfEdit(page);
  assert.equal(await page.inputValue('#li-pf-exp .li-pf-exp-row [data-k=role]'), "Lead designer");
  assert.equal(await page.inputValue("#li-pf-form [name=stat_num_0]"), "5+");
  assert.equal(await page.inputValue("#li-pf-form [name=roles]"), "Lead UX Designer");
  // Switch a section off: the preview follows.
  await openAllSections(page);
  await page.uncheck("#li-pf-form [name=show_stats]");
  await page.click("#li-pf-form button[type=submit]");
  await page.waitForFunction(() => !document.querySelector("#li-pf-preview .pf-s-stats"));
  await page.waitForTimeout(400); // nothing stale redraws it afterwards
  assert.equal(await page.locator("#li-pf-preview .pf-s-stats").count(), 0);
  // Switch the link off.
  await pfShare(page);
  await row.locator("[data-revoke-link]").click();
  await page.click("#li-modal button[type=submit]");
  await page.waitForFunction(() => /Switched off/.test(document.querySelector("#li-pf-list").textContent));
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("portfolio: Edit page, Done, and Preview on web (demo): opens a new tab that follows your saves", async () => {
  const page = await open("portfolio", { width: 1280, height: 900 });
  const bar = page.locator("#li-pagebar-actions");
  await page.waitForSelector("#li-pf-preview .pf-hero, #li-pf-preview .pf-s-hero");
  assert.equal(await page.locator("#li-pf-form").count(), 0, "opens on the view");
  assert.equal(await bar.locator("#li-pf-done, #li-pf-save").count(), 0, "no Done or Save until you edit");
  await pfEdit(page);
  assert.equal(await bar.locator("#li-pf-edit").count(), 0);
  assert.match(await bar.innerText(), /Done[\s\S]*Save[\s\S]*Share link[\s\S]*Preview on web/);
  const [tab] = await Promise.all([page.context().waitForEvent("page"), bar.locator("#li-pf-web").click()]);
  await tab.waitForURL(/portfolio\.html\?demo=1&live=1/);
  await tab.waitForSelector(".pf-hero h1, .pf-s-hero h1");
  // Save a change in the dashboard: the tab shows it without reloading.
  await page.fill("#li-pf-form [name=description]", "Designer of calm booking flows");
  await page.click("#li-pf-save");
  await tab.waitForFunction(() => /Designer of calm booking flows/.test(document.body?.textContent || ""));
  // Tapping again reuses the same tab.
  await bar.locator("#li-pf-web").click();
  await tab.waitForURL(/portfolio\.html\?demo=1&live=1/);
  await page.waitForTimeout(300);
  assert.equal(page.context().pages().length, 2, "no second preview tab");
  // Done with unsaved typing: it's saved, and you're back on the view showing it.
  await page.fill("#li-pf-form [name=description]", "Designer of calm, quick booking flows");
  await bar.locator("#li-pf-done").click();
  await page.waitForSelector("#li-pf-edit");
  assert.equal(await page.locator("#li-pf-form").count(), 0, "back on the view");
  assert.match(await page.locator("#li-pf-preview").innerText(), /Designer of calm, quick booking flows/);
  // Share link opens a window; Escape closes it.
  await pfShare(page);
  await page.keyboard.press("Escape");
  await page.waitForSelector("#li-pf-share-dlg", { state: "detached" });
  // Leaving the page removes the buttons from the top bar.
  await page.evaluate(() => { location.hash = "#/settings"; });
  await page.waitForSelector(".li-formula");
  assert.equal(await bar.innerHTML(), "");
  assert.deepEqual(page.errors, []);
  await tab.close(); await page.close();
});

test("portfolio: Preview on web (database) uses your own private link, reused and left out of the list", async () => {
  const page = await dbPage({ signedIn: true });
  page.on("dialog", (d) => d.accept());
  // First sign-in asks how to greet you.
  await page.waitForSelector("#li-modal", { state: "visible" });
  await page.fill('#li-modal input[name="name"]', "Aye");
  await page.selectOption('#li-modal select[name="greeting"]', "mr");
  await page.click('#li-modal button[type="submit"]');
  await page.waitForSelector("#li-modal", { state: "detached" });
  await page.waitForSelector("#li-nav .li-nav-link");
  await page.evaluate(() => { location.hash = "#/portfolio"; });
  await page.waitForSelector("#li-pf-edit");
  const [tab] = await Promise.all([page.context().waitForEvent("page"), page.click("#li-pf-web")]);
  await tab.waitForURL(/portfolio\.html\?preview=\d+#t=lip_/);
  await tab.waitForFunction(() => /Version 1/.test(document.body?.textContent || ""));
  const links = await page.evaluate(() => window.__pfLinks);
  assert.equal(links.length, 1);
  assert.equal(links[0].name, "My preview (you)");
  assert.ok(new Date(links[0].expires_at) - Date.now() <= 3600000 && new Date(links[0].expires_at) - Date.now() > 3500000, "lasts an hour");
  const token = new URLSearchParams(new URL(tab.url()).hash.slice(1)).get("t");
  assert.deepEqual(await tab.evaluate(() => window.__rpc.filter((c) => c[0] === "portfolio_view").map((c) => c[1])), [{ p_token: token }]);
  await pfShare(page);
  await page.waitForSelector("#li-pf-list .li-empty");
  assert.match(await page.locator("#li-pf-list").innerText(), /No links yet/, "your preview link isn't in the list");
  await pfShareClose(page);
  await pfEdit(page);
  // Save: the open tab asks for the latest version.
  await page.fill("#li-pf-form [name=description]", "New intro");
  await page.click("#li-pf-save");
  await tab.waitForFunction(() => /Version 2/.test(document.body?.textContent || ""));
  // Again: the same link, no new one.
  await page.click("#li-pf-web");
  await tab.waitForFunction((t) => location.hash.includes(t) && /Version 1/.test(document.body?.textContent || ""), token);
  assert.equal((await page.evaluate(() => window.__pfLinks)).length, 1, "the preview link is reused");
  assert.deepEqual(page.errors, []);
  await tab.close(); await page.close();
});

test("resume: starts from your resume, edits live, drags to reorder, saves, and opens from the portfolio's Resume button", async () => {
  const page = await open("resume", { width: 1280, height: 900 });
  await page.waitForSelector("#li-cv-form");
  const preview = page.locator("#li-cv-preview .cv");
  assert.match(await preview.innerText(), /AYENEW SHIFERAW[\s\S]*UI\/UX DESIGNER \| FRONT-END DEVELOPER[\s\S]*PROFESSIONAL SUMMARY[\s\S]*CORE SKILLS[\s\S]*SELECTED UI\/UX PROJECTS[\s\S]*Mobile Banking Application — UI\/UX Design[\s\S]*FRONT-END DEVELOPMENT[\s\S]*PROFESSIONAL EXPERIENCE[\s\S]*The Home Depot[\s\S]*EDUCATION[\s\S]*Mekelle University \| 2016 – 2022[\s\S]*CERTIFICATION[\s\S]*ADDITIONAL/);
  assert.equal(await page.textContent("#li-cv-save"), "Save •", "the starting draft isn't saved yet");
  await openAllSections(page);
  // Type: the preview follows.
  const phone = page.locator('[data-list="contacts"] [data-row]').first();
  await phone.locator('[data-k="value"]').fill("240-555-0100");
  await phone.locator('[data-k="href"]').fill("tel:+12405550100");
  await page.waitForFunction(() => /Silver Spring, MD \| 240-555-0100/.test(document.querySelector("#li-cv-preview").textContent));
  // Drag the second project above the first by its grip.
  const projects = page.locator('[data-list="projects"] > [data-row]');
  await projects.nth(0).evaluate((e) => e.scrollIntoView({ block: "start" }));
  const grip = await projects.nth(1).locator("[data-sort-handle]").boundingBox();
  const first = await projects.nth(0).boundingBox();
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip.x + grip.width / 2, first.y + 5, { steps: 10 });
  await page.mouse.up();
  await page.waitForFunction(() => document.querySelector("#li-cv-preview #cv-projects .cv-entry__title")?.textContent.startsWith("Flight & Hotel"));
  // Keyboard: arrow up on a grip moves it back.
  await projects.nth(1).locator("[data-sort-handle]").focus();
  await page.keyboard.press("ArrowUp");
  await page.waitForFunction(() => document.querySelector("#li-cv-preview #cv-projects .cv-entry__title")?.textContent.startsWith("Mobile Banking"));
  // Add and remove entries, hide a section.
  await page.click('[data-add="certifications"]');
  await page.locator('[data-list="certifications"] > [data-row]').last().locator('[data-k="title"]').fill("Google UX Design Certificate");
  await page.locator('[data-list="certifications"] > [data-row]').last().locator('[data-k="bullets"]').fill("Coursera, 2025");
  await page.locator('[data-list="projects"] > [data-row]').last().locator("[data-remove]").click();
  await page.uncheck("#li-cv-form [name=show_frontend]");
  await page.waitForFunction(() => !document.querySelector("#li-cv-preview #cv-frontend") && !/Spotify/.test(document.querySelector("#li-cv-preview").textContent)
    && /Google UX Design Certificate/.test(document.querySelector("#li-cv-preview").textContent));
  await page.click("#li-cv-save");
  await page.waitForFunction(() => document.querySelector("#li-cv-save")?.textContent === "Save");
  // Reopen: saved.
  await page.evaluate(() => { location.hash = "#/settings"; });
  await page.waitForSelector(".li-formula");
  await page.evaluate(() => { location.hash = "#/resume"; });
  await page.waitForSelector("#li-cv-form");
  assert.equal(await page.textContent("#li-cv-save"), "Save");
  assert.match(await page.locator("#li-cv-preview").innerText(), /240-555-0100[\s\S]*Google UX Design Certificate/);
  // The portfolio's Resume button opens it; Back returns.
  await page.evaluate(() => { location.hash = "#/portfolio"; });
  await page.waitForSelector("#li-pf-preview [data-resume]");
  await page.click("#li-pf-preview [data-resume]");
  await page.waitForSelector("#li-pf-preview .cv");
  assert.match(await page.locator("#li-pf-preview .cv").innerText(), /AYENEW SHIFERAW[\s\S]*240-555-0100/);
  await page.click("#li-pf-preview .cv-bar [data-home]");
  await page.waitForSelector("#li-pf-preview .pf-hero, #li-pf-preview .pf-s-hero");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("my year: quarters follow the plan year everywhere (Tasks card, Quarter page, goals, Objective card)", async () => {
  const page = await open("settings", { width: 1280, height: 900 });
  // A plan year that started 8 days ago (like Sep 22 when it's Sep 30).
  const start = shift(today(), -8);
  const end = shift(shift(start, 366), 1);
  await page.fill("#li-year-form [name=start]", start);
  await page.fill("#li-year-form [name=end]", end);
  await page.waitForFunction(() => /^Q1 .+ · Q2 .+ · Q3 .+ · Q4 /.test(document.querySelector("#li-year-quarters").textContent));
  await page.click("#li-year-form button[type=submit]");
  // The Tasks card's Quarter tab: Q1, from the start of the plan year.
  await page.click("#li-back");
  await page.click('#li-tasks-card [data-period="quarter"]');
  const [y, m, d] = start.split("-").map(Number);
  const startText = new Date(y, m - 1, d).toLocaleDateString("en-US", { month: "short", day: "numeric" });
  await page.waitForFunction((t) => new RegExp("Q1 · " + t + " –").test(document.querySelector("#li-tasks-card").textContent), startText);
  // The Quarter page is Q1 and "Now".
  await page.evaluate(() => { location.hash = "#/quarter"; });
  await page.waitForSelector(".li-view-head h2");
  assert.equal(await page.textContent(".li-view-head h2"), "Q1");
  assert.match(await page.textContent(".li-view-head .card-label"), /^Q1 · .+ · Year \d{4}–\d{2} · Now$/);
  // Move a goal into Q1 (the goal form lists your plan quarters).
  const goalsBefore = await page.locator(".li-goals li").count();
  const q1Label = await page.textContent(".li-view-head .card-label");
  // Move a demo goal (stored by calendar quarter) into this Q1 from another quarter:
  // "Ship Guxo Flights publicly" (g1) when it's elsewhere (then it's in Q1 for
  // the Objective card below either way), otherwise any other goal.
  const found = await page.evaluate(async (q1) => {
    let other = null;
    for (let y = new Date().getFullYear() - 1; y <= new Date().getFullYear() + 1; y++) for (let q = 1; q <= 4; q++) {
      location.hash = `#/quarter?q=${q}&y=${y}`;
      await new Promise((r) => setTimeout(r, 30));
      if (document.querySelector(".li-view-head .card-label")?.textContent === q1) continue;
      if (document.querySelector('[data-goal="g1"]')) return "g1";
      other = other || document.querySelector("[data-goal]")?.dataset.goal || null;
    }
    return other;
  }, q1Label);
  if (found) {
    await page.click(`[data-goal="${found}"]`);
    const opt = await page.locator('#li-modal select[name=pq] option', { hasText: q1Label.split(" · Year")[0] }).first().getAttribute("value");
    await page.selectOption("#li-modal select[name=pq]", opt);
    await page.click("#li-modal button[type=submit]");
    await page.waitForSelector("#li-modal", { state: "detached" });
    await page.evaluate(() => { location.hash = "#/quarter"; });
    await page.waitForSelector(`[data-goal="${found}"]`);
    assert.equal(await page.locator(".li-goals li").count(), goalsBefore + 1, "the goal is now in Q1");
  } else {
    // Early in a calendar quarter every demo goal is already in this Q1.
    await page.evaluate(() => { location.hash = "#/quarter"; });
    await page.waitForSelector('[data-goal="g1"]');
  }
  // The Objective card: Q1 is Now, with the goal's milestones.
  await page.click('#li-nav a[href="#/"]');
  await page.waitForSelector("#obj-track .obj-step.now");
  assert.match(await page.locator("#obj-track .obj-step.now").innerText(), /Q1/);
  assert.match(await page.textContent("#obj-overall"), /milestones/);
  await page.click("#obj-panel .obj-drop");
  const items = await page.locator("#obj-list li").allInnerTexts();
  assert.ok(items.some((t) => /Launch personal portfolio/.test(t)) && items.some((t) => /Booking flow end-to-end/.test(t)), "the goal's milestones");
  assert.equal(await page.locator('#obj-list a[href^="#/milestones/"]').count(), items.length, "each opens its milestone");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("activity starts Jan 1, 2027: earlier days are blank, Day 1 is Jan 1, and older daily reports still open", async () => {
  const look = (page) => page.evaluate(() => ({
    journey: document.querySelector("#greet-journey").textContent,
    streak: document.querySelector("#heat-streak .lg").textContent,
    coloured: [...document.querySelectorAll("#heat-cells [data-day]")].filter((c) => /l[1-4]|missed/.test(c.className)).map((c) => c.dataset.day),
  }));
  // The day before: nothing counts yet.
  let page = await open("", undefined, "2026-12-31T19:00:00");
  let v = await look(page);
  assert.match(v.journey, /^Day 1 is Jan 1\s*266 days to go$/);
  assert.equal(v.streak, "0 active days");
  assert.deepEqual(v.coloured, []);
  await page.evaluate(() => document.getElementById("report-btn").click());
  assert.ok(!(await page.evaluate(() => document.getElementById("report-prev").disabled)), "older reports are still there");
  assert.deepEqual(page.errors, []);
  await page.close();
  // The first day.
  page = await open("", undefined, "2027-01-01T12:00:00");
  assert.match((await look(page)).journey, /^Day 1 of 266\s*265 days to go$/);
  await page.close();
  // Later: colours only from Jan 1.
  page = await open("", undefined, "2027-01-15T12:00:00");
  v = await look(page);
  assert.match(v.journey, /^Day 15 of 266/);
  assert.ok(v.coloured.length > 0 && v.coloured.every((d) => d >= "2027-01-01"), v.coloured.join(" "));
  await page.close();
});

test("GitHub: days you commit turn green on the Activity map", async () => {
  // After Jan 1, 2027 (when tracking starts), so there are missed days on the map.
  const page = await open("settings", { width: 1280, height: 900 }, "2027-02-10T12:00:00");
  // A day the demo marks as missed (its checklist wasn't finished).
  await page.waitForSelector("#heat-cells .heat-cell.missed", { state: "attached" });
  const yesterday = await page.evaluate(() => document.querySelector("#heat-cells .heat-cell.missed").dataset.day);
  const at = (h) => new Date(`${yesterday}T${h}:00:00`).toISOString();
  const asked = [];
  await page.route("https://api.github.com/search/commits**", (r) => {
    asked.push(r.request().url());
    r.fulfill({ json: { items: [
      { sha: "a1", commit: { author: { date: at("10") }, message: "Add guest sign-in\n\nbody" }, repository: { name: "guxo-flights-app" }, html_url: "https://github.com/x/a1" },
      { sha: "b2", commit: { author: { date: at("15") }, message: "Update resume link" }, repository: { name: "Portfolio" }, html_url: "https://github.com/x/b2" },
    ] } });
  });
  // Before: that day isn't green.
  const cell = () => page.evaluate((d) => document.querySelector(`#heat-cells [data-day="${d}"]`)?.className, yesterday);
  assert.equal(await page.locator("#li-gh-status").innerText(), "Off: add your username to count your commits.");
  assert.match(await cell(), /\bl0\b/, "not green before");
  await page.fill("#li-gh-form [name=user]", "https://github.com/Ayenew-Tadesse");
  await page.click("#li-gh-form button[type=submit]");
  await page.waitForFunction(() => /2 commits on 1 day/.test(document.querySelector("#li-gh-status")?.textContent || ""));
  assert.equal(await page.inputValue("#li-gh-form [name=user]"), "Ayenew-Tadesse", "the username from the link");
  assert.match(decodeURIComponent(asked[0]), /author:Ayenew-Tadesse/);
  // The Activity map: that day is green, not missed.
  await page.click('#li-back');
  await page.waitForSelector("#heat-cells [data-day]");
  const cls = await cell();
  assert.match(cls, /\bl[1-4]\b/, "green");
  assert.doesNotMatch(cls, /missed/);
  // The day's commits are in that day's list.
  await page.evaluate((d) => document.querySelector(`#heat-cells [data-day="${d}"]`).dispatchEvent(new MouseEvent("click", { bubbles: true })), yesterday);
  await page.waitForFunction(() => /guxo-flights-app:[\s\S]*Add guest sign-in/.test(document.querySelector("#heat-tip")?.textContent || ""));
  // Refresh asks GitHub again.
  await page.evaluate(() => { location.hash = "#/settings"; });
  const before = asked.length;
  await page.click("#li-gh-refresh");
  for (let i = 0; i < 60 && asked.length === before; i++) await page.waitForTimeout(50);
  assert.ok(asked.length > before, "Refresh checks GitHub now");
  // The portfolio preview's Activity map shows them too.
  await page.evaluate(() => { location.hash = "#/portfolio"; });
  await page.waitForSelector("#li-pf-preview #pf-activity");
  assert.match(await page.locator("#li-pf-preview #pf-activity").innerText(), /2\s*GitHub commits \(90 days\)[\s\S]*Green days include public GitHub commits/);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("portfolio page (hiring managers): opens from a link, refuses bad links, fits a phone", async () => {
  const calls = [];
  const page = await browser.newPage({ viewport: { width: 375, height: 800 } });
  page.errors = [];
  page.on("pageerror", (e) => page.errors.push(e.message));
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await page.route(/\/config\.js(\?|$)/, (r) => r.fulfill({ contentType: "application/javascript",
    body: 'window.LOCKEDIN_CONFIG = { supabaseUrl: "https://example.supabase.co", supabaseAnonKey: "sb_publishable_test" };' }));
  await page.exposeFunction("__rpcCall", (name, args) => calls.push([name, args]));
  await page.route("https://cdn.jsdelivr.net/**", (r) => r.fulfill({ contentType: "application/javascript", body: `
    const summary = { generated_at: "2026-09-28T10:00:00Z",
      about: { name: "Ayenew Shiferaw", headline: "Mobile developer", bio: "I build travel apps.", approach: "Quarters, milestones, daily tickets.", links: { email: "a@example.com", github: "https://github.com/x", linkedin: "javascript:alert(1)" },
        details: { title: "Senior UI/UX Designer", years: 5, location: "Addis Ababa", open: { remote: true },
          highlights: ["Cut booking from 7 steps to 4"], experience: [{ role: "Lead designer", company: "Guxo", from: "2023", to: "Present" }],
          skills: ["Design systems"], tools: ["Figma"], process: ["Research", "Prototype", "Test"] } },
      activity: { completed_total: 42, completed_30: 12, completed_90: 30, minutes_total: 1200, today: "2026-09-28",
        days: [{ date: "2026-09-28", done: 2 }, { date: "2026-09-27", done: 1 }, { date: "2026-09-25", done: 4 }], weeks: [{ week_start: "2026-09-21", score: 80 }] },
      projects: [{ name: "Guxo Flights", description: "Flight booking", stage: "Build", status: "good", links: { web: "https://guxo.example" }, checklist: [{ done: true }, { done: false }] },
                 { name: "Old app", description: "Shipped", status: "good", links: {}, checklist: [{ done: true }] }],
      milestones: [{ title: "Booking flow", status: "in_progress", pct: 60, deadline: "2026-10-10" }, { title: "Foundations", status: "completed", pct: 100, completed_at: "2026-09-20T00:00:00Z" }],
      plan: null,
      work: [{ title: "Booking store", day: "2026-09-27", changed: "Added the booking store", how: "One slice per step", solved: "Props five levels deep", minutes: 90 }],
      site: { github: "Ayenew-Tadesse", tz: "UTC", cv: { name: "AYENEW SHIFERAW", location: "Silver Spring, MD", title: "UI/UX DESIGNER | FRONT-END DEVELOPER",
        contacts: [{ label: "Email", value: "a@example.com", href: "mailto:a@example.com" }, { label: "LinkedIn", value: "LinkedIn", href: "javascript:alert(1)" }],
        summary: "UI/UX Designer with a background in architecture.", skills: [{ label: "Tools", items: ["Figma", "HTML"] }],
        experience: [{ title: "The Home Depot", subtitle: "Service Desk Associate", place: "Aspen Hill, MD", dates: "September 2024 – Present", bullets: ["Employee of the Month twice"] }],
        certifications: [{ title: "UI/UX Design Foundations", bullets: ["Figma"] }], show: { certifications: false } } } };
    export function createClient() { return { rpc: async (name, args) => { await window.__rpcCall(name, args);
      return args.p_token === "lip_good_secret_0123456789abcdef" ? { data: summary, error: null } : { data: null, error: { message: "invalid link", code: "28000" } }; } }; }` }));
  // Your public GitHub commits (asked of GitHub by the visitor's browser, no key).
  const githubAsked = [];
  await page.route("https://api.github.com/**", (r) => {
    githubAsked.push(r.request().url());
    r.fulfill({ json: { items: [
      { sha: "c1", commit: { author: { date: "2026-09-26T10:00:00Z" }, message: "Add guest sign-in" }, repository: { name: "guxo-flights-app" } },
      { sha: "c2", commit: { author: { date: "2026-09-26T16:00:00Z" }, message: "Seat map" }, repository: { name: "guxo-flights-app" } },
    ] } });
  });
  await page.goto(BASE.replace(/\/?$/, "/") + "portfolio.html#t=lip_good_secret_0123456789abcdef");
  await page.waitForSelector(".pf-hero h1");
  // The Activity map adds the commits: Sep 26 had no finished tasks, now it's green.
  await page.waitForSelector('#pf-activity .pf-cell[title*="GitHub commit"]');
  assert.match(decodeURIComponent(githubAsked[0]), /search\/commits\?q=author:Ayenew-Tadesse/);
  const sep26 = page.locator('#pf-activity .pf-cell[title^="Sat, Sep 26"]');
  assert.match(await sep26.getAttribute("title"), /0 tasks finished, 2 GitHub commits/);
  assert.match(await sep26.getAttribute("class"), /\bl2\b/);
  assert.match(await page.locator("#pf-activity").innerText(), /2\s*GitHub commits \(90 days\)[\s\S]*Green days include public GitHub commits/);
  assert.deepEqual(calls[0], ["portfolio_view", { p_token: "lip_good_secret_0123456789abcdef" }]);
  const text = await page.locator("#pf-root").innerText();
  // Highlights and experience first, then projects, how I work, skills, activity and milestones.
  assert.match(text, /Ayenew Shiferaw[\s\S]*Mobile developer[\s\S]*Senior UI\/UX Designer · 5 years · Addis Ababa · Open to remote[\s\S]*Cut booking from 7 steps to 4[\s\S]*Lead designer[\s\S]*Guxo Flights[\s\S]*Old app[\s\S]*Research[\s\S]*Prototype[\s\S]*Booking store[\s\S]*One slice per step[\s\S]*Design systems[\s\S]*Figma[\s\S]*42\s*tasks finished[\s\S]*Booking flow[\s\S]*Foundations/i);
  assert.equal(await page.locator("#pf-plan").count(), 0, "hidden sections stay hidden");
  assert.equal(await page.locator('.pf-contact[href^="javascript"]').count(), 0, "only safe links");
  assert.equal(await page.title(), "Ayenew Shiferaw · Portfolio");
  // Resume: from the Resume button, on the same private link; Back returns.
  await page.click(".pf-contacts [data-resume]");
  await page.waitForSelector(".cv");
  assert.match(page.url(), /#t=lip_good_secret_0123456789abcdef&page=resume$/);
  assert.equal(await page.title(), "AYENEW SHIFERAW · Resume");
  assert.match(await page.locator(".cv").innerText(), /AYENEW SHIFERAW[\s\S]*Silver Spring, MD \| a@example\.com \| LinkedIn[\s\S]*PROFESSIONAL SUMMARY[\s\S]*CORE SKILLS[\s\S]*Tools: Figma • HTML[\s\S]*PROFESSIONAL EXPERIENCE[\s\S]*The Home Depot — Service Desk Associate[\s\S]*Aspen Hill, MD \| September 2024 – Present[\s\S]*Employee of the Month twice/i);
  assert.equal(await page.locator(".cv #cv-certifications").count(), 0, "hidden resume sections stay hidden");
  assert.equal(await page.locator('.cv a[href^="javascript"]').count(), 0, "only safe links on the resume");
  assert.equal(await page.locator(".cv-bar [data-print-resume]").count(), 1, "Download PDF");
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), "the resume fits a phone");
  await page.click(".cv-bar [data-home]");
  await page.waitForSelector(".pf-hero h1");
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), "fits a phone");
  assert.equal(await page.locator("#gate, .gate").count(), 0, "no passcode screen");
  // A switched-off or expired link.
  await page.goto(BASE.replace(/\/?$/, "/") + "portfolio.html#t=lip_revoked_secret_0123456789");
  await page.reload();
  await page.waitForSelector(".pf-message");
  assert.match(await page.locator(".pf-message").innerText(), /expired or was switched off/);
  // No link at all.
  await page.goto(BASE.replace(/\/?$/, "/") + "portfolio.html");
  await page.reload();
  await page.waitForSelector(".pf-message");
  assert.match(await page.locator(".pf-message").innerText(), /opens from a private link/);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("portfolio page: dark for every visitor, dark text on white when printed", async () => {
  for (const colorScheme of ["light", "dark"]) {
    const page = await browser.newPage({ colorScheme });
    await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
    await page.goto(BASE + "portfolio.html?demo=1");
    await page.waitForSelector("#pf-root .pf");
    const look = () => page.evaluate(() => { const c = getComputedStyle(document.body); return [c.backgroundColor, c.color]; });
    assert.deepEqual(await look(), ["rgb(11, 21, 38)", "rgb(240, 243, 250)"], colorScheme);
    await page.emulateMedia({ media: "print" });
    assert.deepEqual(await look(), ["rgb(255, 255, 255)", "rgb(15, 26, 45)"], "printed");
    await page.close();
  }
});

test("portfolio background: Dark or Light in the form and on the page; the public page follows, the dashboard doesn't", async () => {
  const DARK = "rgb(11, 21, 38)", LIGHT = "rgb(243, 246, 251)";
  const page = await open("portfolio");
  const bg = (p, sel) => p.evaluate((q) => getComputedStyle(document.querySelector(q)).backgroundColor, sel);
  const dashboard = await bg(page, "body");
  assert.equal(await bg(page, "#li-pf-preview"), DARK, "dark to start with");
  await pfEdit(page);
  assert.ok(await page.isChecked('#li-pf-form [name=background][value=dark]'));
  // The form: the preview follows before saving.
  await page.check('#li-pf-form [name=background][value=light]');
  await page.waitForFunction((c) => getComputedStyle(document.querySelector("#li-pf-preview")).backgroundColor === c, LIGHT);
  assert.equal(await bg(page, "body"), dashboard, "the dashboard keeps its own theme");
  await page.click("#li-pf-form button[type=submit]");
  await page.waitForFunction(async () => (await import(new URL("app/state.js", location.href).href)).state.settings.preferences?.portfolio?.site?.theme === "light");
  await page.waitForSelector("#li-pf-onpage");
  // Editing on the page: starts light, switch to dark, save.
  await page.click("#li-pf-onpage");
  await page.waitForSelector("#li-ce .ce-page");
  assert.equal(await bg(page, "#li-ce .ce-body"), LIGHT);
  await page.click('#li-ce [data-act="background"][data-path="dark"]');
  assert.equal(await bg(page, "#li-ce .ce-body"), DARK);
  assert.equal(await page.getAttribute('#li-ce [data-act="background"][data-path="dark"]', "aria-pressed"), "true");
  await page.click('#li-ce [data-act="save"]');
  await page.waitForFunction(async () => (await import(new URL("app/state.js", location.href).href)).state.settings.preferences?.portfolio?.site?.theme === "dark");
  assert.deepEqual(page.errors, []);
  await page.close();
  // The public page, with each choice (none saved: dark).
  for (const [theme, want] of [[undefined, DARK], ["dark", DARK], ["light", LIGHT]]) {
    const pub = await browser.newPage();
    await pub.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
    await pub.route(/\/config\.js(\?|$)/, (r) => r.fulfill({ contentType: "application/javascript", body: 'window.LOCKEDIN_CONFIG = { supabaseUrl: "https://example.supabase.co", supabaseAnonKey: "k" };' }));
    await pub.route("https://cdn.jsdelivr.net/**", (r) => r.fulfill({ contentType: "application/javascript",
      body: `export function createClient() { return { rpc: async () => ({ data: ${JSON.stringify({ about: { name: "Aye", links: {}, details: {} }, site: { theme, hero: { name: "Aye" } } })}, error: null }) }; }` }));
    await pub.goto(BASE + "portfolio.html#t=lip_good");
    await pub.waitForSelector("#pf-root .pf--site");
    assert.equal(await bg(pub, "body"), want, `public page: ${theme}`);
    await pub.close();
  }
});

test("your photo: empty edges are cut off and it's made smaller on upload; it sits right beside the introduction", async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await page.goto(BASE + "portfolio.html?demo=1");
  await page.waitForSelector("#pf-root .pf");
  const r = await page.evaluate(async () => {
    const at = (p) => import(new URL(p, location.href).href);
    const { preparePhoto } = await at("app/views/photo.js"), { renderPortfolio } = await at("app/portfolio/render.js");
    // 1800 x 2000, see-through but for a box that starts a third of the way in.
    const c = Object.assign(document.createElement("canvas"), { width: 1800, height: 2000 }), x = c.getContext("2d");
    x.fillStyle = "#876"; x.fillRect(600, 100, 1200, 1900);
    const png = await new Promise((d) => c.toBlob(d, "image/png"));
    const out = await preparePhoto(new File([png], "Me.png", { type: "image/png" }));
    const size = async (f) => { const b = await createImageBitmap(f); return [b.width, b.height]; };
    const other = new File(["x"], "a.svg", { type: "image/svg+xml" }), broken = new File(["x"], "b.png", { type: "image/png" });
    const url = await new Promise((d) => { const q = new FileReader(); q.onload = () => d(q.result); q.readAsDataURL(out); });
    document.getElementById("pf-root").innerHTML = renderPortfolio({ about: { name: "Aye", links: {}, details: {} }, site: { picture: "photo", portrait: url,
      hero: { name: "Aye", description: "A designer focused on simple, user-centered digital experiences through research, wireframing and prototyping." },
      social: { github: "https://github.com/x" }, contact: [{ label: "GitHub", value: "x", href: "https://github.com/x" }] } }, {});
    await document.querySelector("img.pf-s-portrait").decode();
    const box = (q) => document.querySelector(q).getBoundingClientRect();
    return { name: out.name, size: await size(out), same: [await preparePhoto(other) === other, await preparePhoto(broken) === broken],
      gap: box("img.pf-s-portrait").left - box(".pf-s-hero__text").right, icons: box("img.pf-s-portrait").right - box(".pf-s-figure .pf-socials").right };
  });
  assert.match(r.name, /^Me\.webp$/);
  assert.ok(Math.abs(r.size[0] - 840) <= 2 && Math.abs(r.size[1] - 1330) <= 2, `trimmed and scaled: ${r.size}`);
  assert.deepEqual(r.same, [true, true], "other files are left alone");
  assert.equal(Math.round(r.gap), 24, "24px from the text");
  assert.ok(Math.abs(r.icons) < 1, "the icons line up with the photo");
  await page.close();
});

test("portfolio page: ?demo=1 shows a sample portfolio", async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await page.goto(BASE.replace(/\/?$/, "/") + "portfolio.html?demo=1");
  await page.waitForSelector("#pf-work article");
  assert.ok((await page.locator(".pf-heat .pf-cell").count()) === 26 * 7);
  await page.close();
});

test("admins: the owner makes someone an admin, invites an admin, and turns them back", async () => {
  const page = await open("team");
  await page.waitForSelector(".li-team-table");
  const ana = page.locator(".li-team-table tr", { hasText: "Ana (sample)" });
  await ana.locator('[data-role="admin"]').click();
  assert.match(await page.locator("#li-modal").innerText(), /won't see your own tasks/);
  await page.click("#li-modal button[type=submit]");
  await page.waitForFunction(() => [...document.querySelectorAll(".li-team-table tr")].some((r) => r.textContent.includes("Ana (sample)") && r.querySelector(".li-pill.admin")));
  // Invite someone as an admin.
  await page.fill("#li-invite-form [name=email]", "lead@example.com");
  await page.selectOption("#li-invite-form [name=role]", "admin");
  await page.click("#li-invite-form button[type=submit]");
  await page.waitForFunction(() => /lead@example\.com\s*Admin/.test(document.querySelector("#li-invites").textContent));
  // The Team card shows the role.
  await page.click('#li-nav a[href="#/"]');
  assert.match(await page.locator("#li-team-card .li-tm-row", { hasText: "Ana" }).innerText(), /ADMIN/i);
  // Back to colleague.
  await page.click('#li-nav a[href="#/team"]');
  await page.locator(".li-team-table tr", { hasText: "Ana (sample)" }).locator('[data-role="member"]').click();
  await page.click("#li-modal button[type=submit]");
  await page.waitForFunction(() => [...document.querySelectorAll(".li-team-table tr")].some((r) => r.textContent.includes("Ana (sample)") && r.querySelector('[data-role="admin"]')));
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("admins: they manage the team but not its settings", async () => {
  const page = await dbPage({ signedIn: true, role: "admin" });
  await page.waitForSelector("#li-nav .li-nav-link");
  await page.evaluate(() => document.querySelector("#li-modal")?.remove());
  assert.equal(await page.locator("[data-new-task]").first().count(), 1, "admins add tasks");
  assert.equal(await page.locator('#li-nav [data-view="team"]').count(), 1, "admins get the Team tab");
  assert.ok(await page.locator("#li-team-card").isVisible(), "and the Team card");
  assert.equal(await (await menuItem(page, 'a[href="#/projects"]')).count(), 1, "and Projects");
  await page.keyboard.press("Escape");
  await page.evaluate(() => { location.hash = "#/team"; });
  await page.waitForSelector("#li-invite-form");
  assert.equal(await page.locator("#li-rename-team, #li-invite-form [name=role], [data-role]").count(), 0, "no rename, no admin invites, no role changes");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("portfolio site: the editor, preview and share page follow your portfolio's structure", async () => {
  const page = await open("portfolio", { width: 1280, height: 900 });
  assert.equal(await page.locator("#li-pf-import, [name=repo]").count(), 0, "no Import from GitHub (done once, removed)");
  await seedPortfolio(page);
  await openAllSections(page);
  const caseTitles = () => page.locator("#li-pf-cases [data-case-card] b").allInnerTexts();
  assert.deepEqual(await caseTitles(), ["Hid-Go Flight Booking App", "Guxo Bus Booking App", "Modern Hotel Booking App"]);
  // The form is filled in, with one contact list (social links merged in, no duplicates).
  assert.equal(await page.inputValue("#li-pf-form [name=role]"), "Product Designer");
  assert.equal(await page.inputValue("#li-pf-form [name=stat_num_1]"), "50+");
  assert.equal(await page.locator("#li-pf-skill-groups .li-pf-grouprow").count(), 5);
  const contactLabels = await page.locator("#li-pf-contacts [data-k=label]").evaluateAll((els) => els.map((e) => e.value));
  assert.deepEqual(contactLabels.filter((l) => /linkedin/i.test(l)).length, 1, "LinkedIn once");
  assert.ok(contactLabels.some((l) => /instagram/i.test(l)) && contactLabels.some((l) => /behance/i.test(l)), "social links are in the contact list");
  // The preview: introduction, stats, projects, about, key skills, contact.
  const preview = page.locator("#li-pf-preview");
  const home = await preview.innerText();
  assert.match(home, /Hello there, I am[\s\S]*Ayenew Shiferaw[\s\S]*Product Designer, based in USA[\s\S]*3\+\s*Years of Experience[\s\S]*Featured projects[\s\S]*Hid-Go Flight Booking App[\s\S]*Modern Hotel Booking App[\s\S]*About me[\s\S]*architecture[\s\S]*Key skills[\s\S]*Figma \(auto-layout[\s\S]*Contact me[\s\S]*shiferawayenew0@gmail\.com/i);
  assert.equal(await preview.locator(".pf-s-portrait").count(), 1, "the portrait came across");
  assert.doesNotMatch(await preview.locator("#pf-cases").innerText(), /In progress|live from my dashboard|\d+%/i, "no project status on the cards");
  assert.equal(await preview.locator(".pf-card__prog, .pf-live-prog, .pf-btn--disabled").count(), 0);
  // Open a case study, then go back.
  await preview.locator('[data-case="hidgo"]').first().click();
  await preview.locator(".pf-case__title").waitFor();
  const cs = await preview.innerText();
  assert.match(cs, /Hid-Go Flight Booking App[\s\S]*Role[\s\S]*UI\/UX Designer \(solo\)[\s\S]*Overview[\s\S]*Design process[\s\S]*Research[\s\S]*Problem statement[\s\S]*Who I designed for[\s\S]*The Frequent Flyer[\s\S]*Competitive analysis[\s\S]*Key insight[\s\S]*Information architecture[\s\S]*User flow[\s\S]*Solution[\s\S]*UI style guide[\s\S]*#1B2CC1[\s\S]*Outcome[\s\S]*Next: Guxo Bus Booking App/i);
  assert.equal(await preview.locator(".pf-shots img").count(), 3);
  assert.equal(await preview.locator(".pf-flow img").count(), 4);
  assert.equal(await preview.locator(".pf-case .pf-bars").count(), 0, "no bar strips on case studies");
  await preview.locator("[data-home]").first().click();
  await preview.locator(".pf-s-hero").waitFor();
  // Drag a case study card onto another: they swap places, and the preview follows.
  await page.locator("#li-pf-cases").scrollIntoViewIfNeeded();
  const from = await page.locator("#li-pf-cases [data-case-card]").nth(0).boundingBox();
  const to = await page.locator("#li-pf-cases [data-case-card]").nth(2).boundingBox();
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2 + 20, from.y + from.height / 2, { steps: 3 });
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 8 });
  assert.equal(await page.locator("#li-pf-cases .drop-target").count(), 1, "the card under it is highlighted");
  await page.mouse.up();
  await page.waitForFunction(() => document.querySelector("#li-pf-cases [data-case-card]")?.textContent.includes("Hotel"));
  assert.deepEqual(await caseTitles(), ["Modern Hotel Booking App", "Guxo Bus Booking App", "Hid-Go Flight Booking App"]);
  assert.deepEqual(await preview.locator(".pf-card h3").allInnerTexts(), ["Modern Hotel Booking App", "Guxo Bus Booking App", "Hid-Go Flight Booking App"]);
  assert.equal(await page.locator("#li-modal").count(), 0, "dragging doesn't open the editor");
  // Edit a case study (tap its card: it opens on the page): the change shows in the preview.
  await page.locator('#li-pf-cases [data-case-card="guxo"]').click();
  await page.fill('#li-ce [data-k="insight"]', "Riders trust a seat map more than a list.");
  await page.click('#li-ce [data-act="save"]');
  await page.waitForSelector("#li-ce", { state: "detached" });
  await page.locator('#li-pf-preview [data-case="guxo"]').first().click();
  await page.waitForFunction(() => /Riders trust a seat map/.test(document.querySelector("#li-pf-preview").textContent));
  // Personas: a photo in a circle and demographics; initials when there's no photo.
  await page.locator('#li-pf-cases [data-case-card="hidgo"]').click();
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  const chooser = page.waitForEvent("filechooser");
  await page.click('#li-ce [data-act="img"][data-path="personas.items.0.photo"]');
  await (await chooser).setFiles({ name: "flyer.png", mimeType: "image/png", buffer: png });
  await page.locator('#li-ce [data-path="personas.items.0.photo"] img').waitFor();
  await page.fill('#li-ce [data-k="personas.items.0.age"]', "32");
  await page.fill('#li-ce [data-k="personas.items.0.sex"]', "Female");
  await page.fill('#li-ce [data-k="personas.items.0.location"]', "Addis Ababa");
  await page.click('#li-ce [data-act="save"]');
  await page.waitForSelector("#li-ce", { state: "detached" });
  await page.locator('#li-pf-preview [data-case="hidgo"]').first().click();
  await page.locator("#li-pf-preview .pf-persona").first().waitFor();
  const first = page.locator("#li-pf-preview .pf-persona").first();
  assert.equal(await first.locator("img.pf-persona__photo").count(), 1, "the photo shows");
  assert.equal(await first.locator(".pf-persona__demo").innerText(), "32 · Female · Addis Ababa");
  assert.equal(await first.locator("img.pf-persona__photo").evaluate((e) => getComputedStyle(e).borderRadius), "50%", "in a circle");
  assert.ok(await page.locator("#li-pf-preview .pf-persona .pf-persona__initials").count() >= 1, "others show initials");
  // Delete one from its editor (Settings → Delete).
  await page.locator("#li-pf-cases [data-case-card]").first().click();
  await page.click('#li-ce [data-act="settings"]');
  await page.click("#li-modal [data-case-delete]");
  await page.click("#li-modal button[type=submit]"); // confirm
  await page.waitForSelector("#li-ce", { state: "detached" });
  await page.waitForFunction(() => document.querySelectorAll("#li-pf-cases [data-case-card]").length === 2);
  // Hide a section: it leaves the preview.
  await page.uncheck("#li-pf-form [name=show_about]");
  await page.click("#li-pf-form button[type=submit]");
  await page.locator('#li-pf-preview [data-home]').first().click();
  await page.waitForFunction(() => !/About me/.test(document.querySelector("#li-pf-preview").textContent));
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("portfolio: Try the app opens the live app in a phone frame on computers", async () => {
  const page = await open("portfolio", { width: 1280, height: 800 });
  await page.route("https://ayenew-tadesse.github.io/**", (r) => r.fulfill({ contentType: "text/html", body: "<!doctype html><title>App</title><h1>Hid-Go app</h1>" }));
  await seedPortfolio(page);
  const tryLink = page.locator("#li-pf-preview a[data-try]").first();
  assert.equal(await tryLink.getAttribute("data-try"), "Hid-Go Flight Booking App");
  await tryLink.click();
  const phone = page.locator(".pf-phone-overlay");
  await phone.waitFor();
  assert.equal(await phone.getAttribute("role"), "dialog");
  // Always the newest version: a fresh "v" each time skips the browser's and the host's saved copy.
  const src = await phone.locator("iframe").getAttribute("src");
  assert.match(src, /^https:\/\/ayenew-tadesse\.github\.io\/hid-go\/\?v=[0-9a-z]+$/);
  assert.equal(await phone.locator("a", { hasText: "Open full screen" }).getAttribute("href"), src);
  assert.equal(await page.frameLocator(".pf-phone-overlay iframe").locator("h1").innerText(), "Hid-Go app", "the app runs inside");
  const size = await phone.locator(".pf-phone__screen").boundingBox();
  assert.ok(Math.abs(size.width / size.height - 390 / 844) < 0.01, "a phone-shaped screen");
  assert.ok(size.height + 40 < 800, "scaled to fit the window");
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).overflow), "hidden", "the page behind doesn't scroll");
  assert.equal(await phone.locator("a", { hasText: "Open full screen" }).getAttribute("target"), "_blank");
  await page.keyboard.press("Escape");
  await phone.waitFor({ state: "detached" });
  // Case study page: same phone; the backdrop closes it.
  await page.locator('#li-pf-preview [data-case="hidgo"]').first().click();
  await page.locator("#li-pf-preview .pf-case a[data-try]").click();
  await phone.waitFor();
  await phone.click({ position: { x: 5, y: 5 } });
  await phone.waitFor({ state: "detached" });
  // Turned off for a case study: a plain link to a new tab.
  await openAllSections(page);
  await page.locator('#li-pf-cases [data-case-card="hidgo"]').click();
  await page.click('#li-ce [data-act="settings"]');
  await page.selectOption("#li-modal [name=device]", "computer");
  await page.click("#li-modal button[type=submit]");
  await page.waitForSelector("#li-modal", { state: "detached" });
  await page.click('#li-ce [data-act="save"]');
  await page.waitForSelector("#li-ce", { state: "detached" });
  await page.waitForFunction(() => !document.querySelector('#li-pf-preview .pf-case a[data-try]'));
  assert.equal(await page.locator("#li-pf-preview .pf-case a", { hasText: "Try the live prototype" }).getAttribute("target"), "_blank");
  assert.deepEqual(page.errors, []);
  await page.close();
  // On a phone the link opens the app itself (no phone inside a phone).
  const small = await open("portfolio", { width: 390, height: 844 });
  await seedPortfolio(small);
  await small.waitForSelector("#li-pf-preview a[data-try]", { state: "attached" });
  const popup = small.waitForEvent("popup");
  await small.locator("#li-pf-preview a[data-try]").first().click();
  await (await popup).close();
  assert.match(await small.locator("#li-pf-preview a[data-try]").first().getAttribute("href"), /^https:\/\/ayenew-tadesse\.github\.io\/hid-go\/\?v=[0-9a-z]+$/, "the newest version there too");
  assert.equal(await small.locator(".pf-phone-overlay").count(), 0);
  await small.close();
});

test("tabs: switching keeps the tab row where it is (no jump); the browser tab says Locked-In", async () => {
  for (const [width, height] of [[390, 844], [1280, 800]]) {
    const page = await open("", { width, height });
    await page.evaluate(() => document.querySelector("#li-modal")?.remove());
    assert.equal(await page.title(), "Locked-In");
    const top = () => page.evaluate(() => Math.round(document.querySelector("#li-nav").getBoundingClientRect().top));
    // Half-scrolled: the row stays at the same height on screen.
    await page.evaluate(() => window.scrollTo(0, 120));
    const start = await top();
    // Tapped in place (a test click would first scroll a half-hidden tab into view).
    const tap = (v) => page.evaluate((v) => document.querySelector(`#li-nav [data-view="${v}"]`).click(), v);
    for (const v of ["today", "calendar", "tasks", "analytics", "overview"]) {
      await tap(v);
      await page.waitForFunction((v) => document.querySelector(`#li-nav [data-view="${v}"]`).classList.contains("active"), v);
      assert.equal(await top(), start, `${v} at ${width}px: the tab row didn't move`);
    }
    // Computers: the sidebar is fixed, so there's nothing to pin.
    if (width >= 1100) { assert.deepEqual(page.errors, []); await page.close(); continue; }
    // Pinned to the top (scrolled down a long page): it stays pinned and the new page starts just under it.
    await tap("tasks");
    await page.evaluate(() => window.scrollTo(0, 2500));
    assert.equal(await top(), 0);
    await tap("calendar");
    await page.waitForFunction(() => document.querySelector('#li-nav [data-view="calendar"]').classList.contains("active"));
    assert.equal(await top(), 0, "still pinned");
    const gap = await page.evaluate(() => document.querySelector("#li-view").getBoundingClientRect().top - document.querySelector("#li-nav").getBoundingClientRect().bottom);
    assert.ok(gap >= 0 && gap < 40, `the new page starts under the row (${gap}px)`);
    assert.deepEqual(page.errors, []);
    await page.close();
  }
});

test("responsive: every page fits phones, tablets, laptops and big monitors", async () => {
  const sizes = [[320, 640], [375, 812], [768, 1024], [1024, 768], [1280, 800], [1920, 1080]];
  const views = ["", "today", "tasks", "calendar", "week", "quarter", "milestones", "analytics", "team", "settings", "profile", "projects", "portfolio", "resume"];
  for (const [width, height] of sizes) {
    const page = await open("", { width, height });
    for (const v of views) {
      await page.goto(BASE + "?demo=1#/" + v);
      await page.waitForSelector(/^(profile|projects|portfolio|resume|settings)$/.test(v) ? "#li-back" : "#li-nav .li-nav-link");
      await page.waitForTimeout(100);
      const where = `${v || "overview"} at ${width}px`;
      const r = await page.evaluate(() => {
        const W = document.documentElement.clientWidth;
        // Cards and tiles stay inside the screen.
        const out = [...document.querySelectorAll(".li-card, .li-tile, .today-card, .heat-card, .roadmap-card, .li-project-tile, .li-task")]
          .filter((e) => e.getClientRects().length && getComputedStyle(e).visibility !== "hidden")
          .filter((e) => { const b = e.getBoundingClientRect(); return b.width && (b.left < -1 || b.right > W + 1); })
          .map((e) => e.className);
        // The top tiles fill every row: none is left alone with empty space beside it.
        const kpis = document.querySelector("#li-overview .li-kpis");
        let gaps = [];
        if (kpis && kpis.getClientRects().length) {
          const box = kpis.getBoundingClientRect(), rows = new Map();
          for (const t of [...kpis.children].filter((c) => c.getClientRects().length)) { const b = t.getBoundingClientRect(); rows.set(Math.round(b.top), Math.max(rows.get(Math.round(b.top)) || 0, b.right)); }
          gaps = [...rows.values()].filter((right) => box.right - right > 2);
        }
        return { overflow: document.documentElement.scrollWidth - W, out, gaps: gaps.length };
      });
      assert.ok(r.overflow <= 0, `${where}: page overflows by ${r.overflow}px`);
      assert.deepEqual(r.out, [], `${where}: cards off screen`);
      assert.equal(r.gaps, 0, `${where}: a row of top tiles doesn't reach the edge`);
    }
    // Overview: from tablets up, Tasks sits beside Activity; the Tasks card
    // hugs its content, and no two cards overlap (also with the report open).
    await page.goto(BASE + "?demo=1");
    await page.waitForSelector("#li-projects .li-project-tile");
    const box = (sel) => page.locator(sel).boundingBox();
    const [tasks, heat] = [await box("#li-tasks-card"), await box("#heat-card")];
    if (width >= 700) assert.ok(Math.abs(tasks.y - heat.y) < 1 && tasks.x + tasks.width <= heat.x, `side by side at ${width}px`);
    else assert.ok(heat.y >= tasks.y + tasks.height, `stacked on a phone (${width}px)`);
    // Tablets and up: Tasks, then the Team card, then the Objective card.
    // Phones, top to bottom: ☰, greeting, quote, tabs, the 4 tracking cards,
    // Tasks, Team, Activity, apps, Objective.
    const obj = await box(".obj-section"), team = await box("#li-team-card");
    const under = (a, b) => Math.abs(a.x - b.x) < 1 && a.y >= b.y + b.height && a.y - (b.y + b.height) < 40;
    if (width >= 700) {
      assert.ok(under(team, tasks), `Team under Tasks at ${width}px`);
      assert.ok(under(obj, team), `Objective under Team at ${width}px`);
    } else {
      const order = ["#li-menu-btn", ".li-welcome > h1", "#daily-quote", "#li-nav", "#li-overview .li-kpis", "#li-tasks-card", "#li-team-card", "#heat-card", "#li-projects", ".obj-section"];
      const tops = [];
      for (const sel of order) tops.push((await box(sel)).y);
      assert.deepEqual(tops, [...tops].sort((a, b) => a - b), `phone order at ${width}px: ${order.join(" > ")}`);
      const tiles = await page.locator("#li-overview .li-kpis > *:visible .li-tile-label").allInnerTexts();
      assert.deepEqual(tiles.map((t) => t.toLowerCase()), ["today's progress", "daily score", "weekly score", "overdue"], "4 tracking cards on a phone");
      const t = await page.locator("#li-overview .li-kpis > *:visible").evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top)));
      assert.ok(t[0] === t[1] && t[2] === t[3] && t[2] > t[0], "2 x 2");
    }
    const overlaps = () => page.evaluate(() => {
      const els = [...document.querySelectorAll("#li-overview, #li-tasks-card, #report-card, #heat-card, #li-projects, .roadmap-card")].filter((e) => e.getClientRects().length);
      const out = [];
      for (let i = 0; i < els.length; i++) for (let j = i + 1; j < els.length; j++) {
        const a = els[i].getBoundingClientRect(), b = els[j].getBoundingClientRect();
        if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) out.push(`${els[i].id || els[i].className} / ${els[j].id || els[j].className}`);
      }
      return out;
    });
    for (const period of ["month", "day"]) {
      await page.click(`#li-tasks-card [data-period=${period}]`);
      const hugs = await page.locator("#li-tasks-card").evaluate((e) => e.scrollHeight <= e.clientHeight + 1 && getComputedStyle(e).overflowY === "visible");
      assert.ok(hugs, `Tasks card hugs its content (${period}, ${width}px)`);
      assert.deepEqual(await overlaps(), [], `no overlapping cards (${period}, ${width}px)`);
    }
    await (await menuItem(page, "[data-open-report]")).click();
    await page.waitForSelector("#report-card:not([hidden])");
    assert.deepEqual(await overlaps(), [], `no overlapping cards with the report open (${width}px)`);
    await page.evaluate(() => localStorage.removeItem("li_tasks_period"));
    assert.equal(await page.locator("#li-tasks-card a", { hasText: "Open Today" }).count(), 0, "no Open Today link");
    assert.deepEqual(page.errors, [], `no errors at ${width}px`);
    await page.close();
  }
});

test("every view fits a phone screen without sideways scrolling", async () => {
  for (const v of ["", "today", "tasks", "calendar", "week", "quarter", "milestones", "analytics", "settings", "profile"]) {
    const page = await open(v, { width: 375, height: 800 });
    await page.waitForTimeout(150);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(overflow <= 0, `${v || "overview"} overflows by ${overflow}px`);
    assert.deepEqual(page.errors, [], `${v || "overview"} has no errors`);
    await page.close();
  }
  const page = await open("today", { width: 375, height: 800 });
  await page.click(".li-view-head [data-new-task]");
  const modal = await page.locator("#li-modal .modal").boundingBox();
  assert.ok(modal.width <= 375, "task form fits the phone");
  await page.close();
});

test("?demo=history previews the original dashboard's tracking history", async () => {
  const page = await unlockedPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await page.goto(BASE + "?demo=history#/tasks");
  await page.waitForSelector("#li-nav .li-nav-link");
  // The Sep 20-25 history plus the year plan's daily tickets (Tasks page shows 30 days either side by default: all).
  assert.equal(await row(page, "Rename the app from Hid-Go to Guxo Flights").count(), 1);
  assert.equal(await row(page, "Uploaded the first version of the flight-booking app").count(), 1, "Sep 20's activity");
  assert.equal(await page.locator(".li-task.st-completed:visible").count(), 16, "history tasks are done (14 checklist + Sep 20-21)");
  assert.equal(await row(page, "Map the booking flow and choose a state library").count(), 1, "the plan's first ticket");
  await page.goto(BASE + "?demo=history#/milestones?show=all");
  await page.waitForFunction(() => document.querySelector(".li-h2")?.textContent === "23 total");
  // Quarters follow the plan year: Q1 is Sep 22 – Dec 31, 2026 (the foundation), Q4 ends on launch day.
  await page.goto(BASE + "?demo=history#/quarter?q=1&y=2026");
  await page.waitForSelector(".li-goals");
  assert.match(await page.locator(".li-goals").innerText(), /33%[\s\S]*Build the shared foundation/);
  assert.match(await page.textContent(".li-view-head .card-label"), /^Q1 · Sep 22 – Dec 31, 2026 · Year 2026–27/);
  await page.goto(BASE + "?demo=history#/quarter?q=4&y=2026");
  await page.waitForFunction(() => /Ship Gexi; connect the network/.test(document.querySelector(".li-goals")?.textContent || ""));
  assert.match(await page.textContent(".li-view-head .card-label"), /^Q4 · Jul 1 – Sep 23, 2027/);
  // Projects are coloured by plan: green on plan, grey before their milestones start.
  await page.goto(BASE + "?demo=history#/");
  await page.waitForSelector(".li-project-tile");
  const tiles = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll(".li-project-tile")].map((t) => [t.querySelector(".li-pt-name").textContent, [t.dataset.plan, t.querySelector(".li-pt-pct").className, t.querySelector(".li-pt-plan").textContent]])));
  if (new Date() < new Date("2026-12-14")) assert.deepEqual(tiles["Guxo Flights"], ["on_plan", "li-pt-pct green", "On plan"]);
  if (new Date() < new Date("2027-02-22")) assert.deepEqual(tiles.Guxo, ["not_started", "li-pt-pct idle", "Not started yet"]);
  await page.click('.li-project-tile[data-plan="on_plan"], .li-project-tile >> nth=0');
  await page.waitForSelector("#li-modal .li-project-plan");
  assert.match(await page.locator("#li-modal .li-project-plan").innerText(), /This quarter's goal: Build the shared foundation/);
  await page.click("#li-modal [data-close]");
  await page.goto(BASE + "?demo=history#/calendar?month=2026-09&day=2026-09-24");
  await page.waitForSelector("#li-cal-day");
  assert.match(await page.locator("#li-cal-day").innerText(), /Megabus|megabus/);
  assert.match(await page.locator("#footnote").innerText(), /tracking history/);
  // Already set up: Settings offers "Add missing history", which finds nothing to add.
  await page.evaluate(() => { location.hash = "#/settings"; });
  await page.click("#li-import-missing");
  await page.waitForFunction(() => /already here/.test(document.querySelector("#li-toasts")?.textContent || ""));
  assert.equal(await page.locator("#li-import-legacy").count(), 0, "no second full setup");
  assert.deepEqual(errors, []);
  await page.close();
});

test("Overview layout: welcome card with the quote, sidebar tabs, Tasks card, Settings in the ☰ menu", async () => {
  const requests = [];
  const page = await unlockedPage({ viewport: { width: 1280, height: 900 } });
  page.on("request", (r) => requests.push(r.url()));
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await page.goto(BASE + "?demo=1");
  await page.waitForSelector("#li-nav .li-nav-link");
  // Every app file loads by its version-stamped address (fresh after each update).
  const appFiles = requests.filter((u) => /\/app\/.+\.(js|css)/.test(u));
  assert.ok(appFiles.length > 20, "app files requested");
  assert.deepEqual(appFiles.filter((u) => !/\?v=[0-9a-f]{10}$/.test(u)), [], "all app files are version-stamped");
  const nav = (await page.locator("#li-nav .li-nav-scroll .li-nav-link").allInnerTexts()).map((t) => t.replace(/\s*\d+\+?$/, "").trim());
  assert.deepEqual(nav, ["Overview", "Today", "Tasks", "Calendar", "Milestones", "Analytics", "Team"], "the preview account owns a team");
  // The greeting and quote are one welcome card; the tabs are a sidebar to its left.
  assert.ok(await page.locator(".li-welcome #daily-quote").isVisible(), "the quote is in the welcome card");
  const side = await page.locator("#li-nav").boundingBox(), welcome = await page.locator(".li-welcome").boundingBox();
  assert.ok(side.x + side.width <= welcome.x, "the sidebar sits to the left of the welcome card");
  assert.ok(!(await page.locator("#today-card").isVisible()), "Today's checklist is gone");
  assert.ok(!(await page.locator("#week-card").isVisible()), "the Your score (rings) card is gone");
  assert.equal(await page.locator("#li-overview .card-label", { hasText: "Deadlines" }).count(), 0, "the Deadlines card is gone");
  assert.equal(await page.locator("#li-overview .card-label", { hasText: "Milestones" }).count(), 0, "the Milestones card is gone");
  // New task is the first tile, before Today's progress, and opens the form.
  const tiles = await page.locator("#li-overview .li-kpis .li-tile-label").allInnerTexts();
  assert.deepEqual(tiles.slice(0, 2).map((t) => t.toLowerCase()), ["new task", "today's progress"]);
  assert.equal(await page.locator("#li-nav [data-new-task]").count(), 0, "no New task button in the tab row");
  await page.click(".li-tile-add");
  await page.waitForSelector("#li-modal [name=title]");
  await page.locator("#li-modal [data-close]").first().click();
  const card = page.locator("#li-tasks-card");
  const gridTop = (await page.locator(".dash-grid").boundingBox()).y;
  assert.ok(Math.abs((await card.boundingBox()).y - gridTop) < 2, "Tasks card leads the left column");
  // Day view: the whole team's tasks for today, grouped, with who's in charge.
  const extra = colleaguesToday();
  assert.equal(await card.locator(".today-progress").innerText(), `2/${5 + extra}`);
  assert.deepEqual(await card.locator(".li-tc-group-title").allInnerTexts(), ["AVAILABLE (2)", `ONGOING (${1 + extra})`, "COMPLETED (2)"], "Available / Ongoing / Completed");
  const bens = card.locator(".li-task", { hasText: "Test the booking flow on Android" });
  assert.match(await bens.innerText(), /👤 Ben \(sample\)/, "a colleague's task names who's in charge");
  assert.match(await card.locator(".li-task").first().innerText(), /👤 (You|Ben \(sample\))/);
  assert.equal(await card.locator("[data-person]").count(), 0, "no person filter");
  // Add one from the card (it's yours).
  await card.locator("input[name=title]").fill("E2E card task");
  await card.locator("button[type=submit]").click();
  await page.waitForFunction((n) => document.querySelector("#li-tasks-card .today-progress").textContent === `2/${n}`, 6 + extra);
  assert.match(await card.locator(".li-task", { hasText: "E2E card task" }).innerText(), /👤 You/);
  // Week / Month / Quarter switch the period and the completion level.
  for (const p of ["week", "month", "quarter"]) {
    await card.locator(`[data-period=${p}]`).click();
    await page.waitForFunction((p) => document.querySelector(`#li-tasks-card [data-period=${p}]`).getAttribute("aria-pressed") === "true", p);
    assert.match(await card.locator(".li-tc-progress").innerText(), /% complete/);
  }
  assert.equal(await card.locator('a[href="#/quarter"]').count(), 1, "quarter view link");
  // Week, month and quarter download their report; the daily report moved to the ☰ menu.
  assert.equal((await card.locator("[data-report-pdf]").innerText()).trim(), "Quarterly report ⤓");
  await card.locator("[data-period=day]").click();
  assert.equal(await card.locator("[data-report], [data-report-pdf], .li-tc-foot").count(), 0, "no report button (or empty footer) on Today");
  await page.evaluate(() => { location.hash = "#/tasks"; });
  await page.waitForFunction(() => location.hash === "#/tasks");
  await (await menuItem(page, "[data-open-report]")).click();
  await page.waitForSelector("#report-card:not([hidden])");
  assert.equal(await page.evaluate(() => location.hash), "#/", "it goes to the Overview");
  assert.equal(await page.locator("#li-menu").isHidden(), true, "and closes the menu");
  await page.waitForFunction(() => { const b = document.getElementById("report-card").getBoundingClientRect(); return b.top < innerHeight && b.bottom > 0; });
  // Settings lives in the ☰ menu (no longer in the footer).
  assert.equal(await page.locator('#li-footer-links a[href="#/settings"]').count(), 0);
  await (await menuItem(page, 'a[href="#/settings"]')).click();
  await page.waitForSelector(".li-formula");
  assert.ok(await page.locator("#li-menu").isHidden(), "the menu closes after choosing");
  // It opens as its own page: no greeting or quote (on computers the sidebar stays); Back returns to the main page.
  assert.ok(await page.locator("#daily-quote").isHidden() && await page.locator("#li-nav").isVisible(), "its own page, with the sidebar");
  assert.equal(await page.textContent("#li-page-title"), "Settings");
  await page.click("#li-back");
  await page.waitForSelector("#li-nav .li-nav-link", { state: "visible" });
  assert.ok(await page.locator("#daily-quote").isVisible());
  await page.close();
});

test("year plan: tickets explain how it works; completing one asks for a learning log", async () => {
  const page = await unlockedPage({ viewport: { width: 1280, height: 900 } });
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await page.goto(BASE + "?demo=history#/calendar?month=2026-09&day=2026-09-28");
  await page.waitForSelector("#li-cal-day");
  const r = row(page, "Map the booking flow and choose a state library");
  await r.locator(".li-task-title").click();
  const ticket = page.locator("#li-modal .li-ticket");
  await ticket.waitFor();
  for (const h of ["Goal", "How it works", "Steps", "Done when"]) assert.match(await ticket.innerText(), new RegExp(h, "i"));
  assert.match(await ticket.innerText(), /Zustand/);
  assert.match(await page.locator("#li-modal .eyebrow").innerText(), /state management/i, "ticket names its milestone");
  // Complete from the ticket: the learning log opens.
  await page.click('#li-modal [data-detail="toggle"]');
  await page.waitForSelector("#li-modal textarea[name=learning_changed]");
  await page.fill("#li-modal [name=learning_changed]", "Wrote docs/booking-state.md");
  await page.fill("#li-modal [name=learning_how]", "Listed each screen's data");
  await page.fill("#li-modal [name=learning_solved]", "Know the data shape before coding");
  await page.click("#li-modal button[type=submit]");
  await page.waitForSelector("#li-modal", { state: "detached" });
  assert.match(await r.getAttribute("class"), /st-completed/);
  await r.locator(".li-task-title").click();
  assert.match(await page.locator("#li-modal .li-ticket").innerText(), /Know the data shape before coding/, "log shown on the ticket");
  await page.close();
});

test("report PDFs: completed work with learning logs and files, open work, milestones and the team; no GitHub", async () => {
  const page = await unlockedPage({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  let github = 0;
  await page.route("https://api.github.com/**", (route) => { github++; return route.abort(); });
  await page.goto(BASE + "?demo=1#/today");
  await page.waitForSelector("#li-nav .li-nav-link");
  const r = row(page, "Test keyboard handling on iOS");
  await r.locator("[data-act=toggle]").click();
  await page.fill("#li-modal [name=learning_changed]", "Screens move up with the keyboard");
  await page.fill("#li-modal [name=learning_how]", "KeyboardAvoidingView per screen");
  await page.fill("#li-modal [name=learning_solved]", "Inputs were hidden behind the keyboard on iOS");
  await page.click("#li-modal button[type=submit]");
  await page.waitForSelector("#li-modal", { state: "detached" });
  // Daily: open the report from the ☰ menu, then download.
  await page.click('#li-nav a[href="#/"]');
  await (await menuItem(page, "[data-open-report]")).click();
  await page.waitForSelector("#li-report-pdf");
  const [daily] = await Promise.all([page.waitForEvent("download"), page.click("#li-report-pdf")]);
  assert.match(daily.suggestedFilename(), /^locked-in-daily-report-\d{4}-\d{2}-\d{2}\.pdf$/);
  const pdf = readFileSync(await daily.path()).toString("latin1");
  assert.ok(pdf.startsWith("%PDF-"), "a real PDF");
  for (const s of ["Daily report", "COMPLETED", "Test keyboard handling on iOS", "What was done", "Screens move up with the keyboard",
    "KeyboardAvoidingView per screen", "Problem solved", "Inputs were hidden behind the keyboard on iOS", "STILL OPEN", "MILESTONES", "complete", "TEAM", "Ana \\(sample\\)"]) {
    assert.ok(pdf.includes(s), `daily PDF contains "${s}"`);
  }
  assert.ok(!/commit|GitHub/i.test(pdf), "no GitHub section");
  // Weekly: switch the card to Week and download straight away.
  await page.click("#li-tasks-card [data-period=week]");
  const [weekly] = await Promise.all([page.waitForEvent("download"), page.click("#li-tasks-card [data-report-pdf]")]);
  assert.match(weekly.suggestedFilename(), /^locked-in-weekly-report-\d{4}-\d{2}-\d{2}-to-\d{4}-\d{2}-\d{2}\.pdf$/);
  const wpdf = readFileSync(await weekly.path()).toString("latin1");
  for (const s of ["Weekly report", "Test keyboard handling on iOS", "Screens move up with the keyboard", "MILESTONES"]) assert.ok(wpdf.includes(s), `weekly PDF contains "${s}"`);
  assert.equal(github, 0, "GitHub is never called");
  await page.evaluate(() => localStorage.removeItem("li_tasks_period"));
  await page.close();
});

test("team: the owner sees everyone's progress, assigns tasks and invites colleagues", async () => {
  const page = await open("today");
  // Colleagues' tasks never mix into your own Today.
  assert.equal(await page.locator("#li-view .li-task:visible").filter({ hasText: "(sample)" }).count(), 0);
  const tabs = (await page.locator("#li-nav .li-nav-scroll .li-nav-link").allInnerTexts()).map((t) => t.replace(/\s*\d+\+?$/, "").trim());
  assert.deepEqual(tabs, ["Overview", "Today", "Tasks", "Calendar", "Milestones", "Analytics", "Team"], "owner gets a Team tab");
  await page.click('#li-nav a[href="#/team"]');
  await page.waitForSelector(".li-team-table");
  const rows = await page.locator(".li-team-table tbody tr").allInnerTexts();
  assert.equal(rows.length, 3, "owner + two colleagues");
  assert.ok(rows.some((r) => r.includes("Ana (sample)")) && rows.some((r) => r.includes("Ben (sample)")));
  // Assign a task to Ana from her row.
  await page.locator(".li-team-table tr", { hasText: "Ana (sample)" }).locator("[data-assign]").click();
  assert.deepEqual(await page.locator('#li-modal [name="assignees[]"]:checked').evaluateAll((els) => els.map((e) => e.value)), ["sample-ana"], "Assign to is preselected");
  await page.fill("#li-modal [name=title]", "E2E: review the payment screen");
  await page.click("#li-modal button[type=submit]");
  await page.waitForSelector("#li-modal", { state: "detached" });
  await page.click('.li-team-table a:has-text("Ana (sample)")');
  await page.waitForSelector(".li-h2:has-text('Ana (sample)')");
  const assigned = row(page, "E2E: review the payment screen");
  await assigned.waitFor();
  assert.match(await assigned.innerText(), /For Ana \(sample\)/);
  assert.match(await page.locator("#li-view").innerText(), /Scrolling was janky/, "their learning logs are visible to the owner");
  // Their daily report as a PDF.
  const [download] = await Promise.all([page.waitForEvent("download"), page.click("#li-member-pdf")]);
  assert.match(download.suggestedFilename(), /ana-sample/);
  // Invite a colleague, then cancel it.
  await page.click('a:has-text("‹ Team")');
  await page.fill("#li-invite-form [name=email]", "New.Colleague@Example.com");
  await page.click("#li-invite-form button[type=submit]");
  await page.waitForSelector("#li-invites li:has-text('new.colleague@example.com')");
  await page.click("#li-invites [data-revoke-invite]");
  await page.click("#li-modal button[type=submit]");
  await page.waitForFunction(() => !document.querySelector("#li-invites").textContent.includes("new.colleague@example.com"));
  // The assigned task isn't in the owner's own Today.
  await page.click('#li-nav a[href="#/today"]');
  await page.waitForSelector(".li-view-head");
  assert.equal(await row(page, "E2E: review the payment screen").count(), 0);
  // Remove Ben completely: his name must be typed first.
  await page.click('#li-nav a[href="#/team"]');
  await page.click('.li-team-table a:has-text("Ben (sample)")');
  await page.click("#li-remove-member");
  assert.match(await page.textContent("#li-modal"), /can't be undone/);
  await page.fill("#li-modal [name=confirm]", "Ana (sample)");
  await page.click("#li-modal button[type=submit]");
  assert.match(await page.textContent("#li-modal .li-form-error"), /doesn't match/);
  await page.fill("#li-modal [name=confirm]", "ben (sample)");
  await page.click("#li-modal button[type=submit]");
  await page.waitForSelector("#li-modal", { state: "detached" });
  await page.waitForSelector(".li-team-table");
  const after = await page.locator(".li-team-table tbody tr").allInnerTexts();
  assert.equal(after.length, 2, "Ben is gone");
  assert.ok(!after.some((r) => r.includes("Ben (sample)")));
  await page.close();
});

test("previews stay behind the password screen until unlocked", async () => {
  const page = await browser.newPage();
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await page.goto(BASE + "?demo=history");
  await page.waitForTimeout(500);
  assert.ok(await page.locator("#gate").isVisible(), "password screen shown");
  assert.ok(!(await page.locator("#li-nav").isVisible()), "app hidden behind it");
  await page.fill("#gate-pw", "wrong password");
  await page.click("#gate-form button[type=submit]");
  await page.waitForSelector("#gate-error:not([hidden])");
  assert.ok(await page.locator("#gate").isVisible(), "a wrong password keeps it locked");
  // Log out in a preview locks the page again (the original behaviour).
  await page.evaluate((h) => sessionStorage.setItem("lockedin_unlock", h), ACCESS_HASH);
  await page.reload();
  await page.waitForSelector("#li-nav .li-nav-link");
  assert.ok(await page.locator("#logout-btn").isHidden(), "no Log out button on the front page");
  await (await menuItem(page, "[data-logout]")).click();
  assert.ok(await page.locator("#gate").isVisible(), "Log out (from the ☰ menu) locks the preview");
  await page.close();
});

test("without a database the original dashboard runs unchanged", async () => {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(BASE);
  await page.waitForTimeout(500);
  assert.equal(await page.locator("#li-nav .li-nav-link").count(), 0, "no app navigation");
  assert.ok(await page.locator("#gate").isVisible(), "the original password screen is shown");
  assert.equal(await page.evaluate(() => typeof window.LockedInHooks), "undefined");
  assert.deepEqual(errors, []);
  await page.close();
});

// A stand-in for supabase-js, served in place of the CDN module. `signedIn`
// decides whether there's a session; the profile starts without a greeting.
// `oldDb` imitates a database without the greeting migration.
function fakeSupabase({ signedIn, oldDb = false, role = "owner", slow = 0, assigned = false, perms = {}, history = false }) {
  return `
const oldDb = ${oldDb};
const slow = ${slow};
const today = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
// A task the owner ("o1") assigned to this user.
const tasks = ${assigned} ? [{ id: "t-assigned", user_id: "u1", assigned_by: "o1", title: "Design the payment screen", date: today,
  status: "not_started", priority: "high", completion_percentage: 0, due_date: today, created_at: today + "T08:00:00Z" }] : [];
// A few past days (history): yesterday done on time, two days ago never done.
const ago = (n) => { const d = new Date(today + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); };
if (${history}) tasks.push(
  { id: "t-h1", user_id: "u1", title: "Yesterday's task", date: ago(1), status: "completed", completed_at: ago(1) + "T15:00:00Z", priority: "medium", completion_percentage: 100, created_at: ago(1) + "T08:00:00Z" },
  { id: "t-h2", user_id: "u1", title: "Missed task", date: ago(2), status: "not_started", priority: "medium", completion_percentage: 0, created_at: ago(2) + "T08:00:00Z" });
const files = [];
const pfLinks = [];
window.__uploads = [];
window.__rpc = [];
const profile = { id: "u1", name: "aye", email: "aye@example.com", timezone: "UTC" };
if (!oldDb) profile.greeting = null;
window.__fakeSignUps = [];
function builder(table) {
  const q = { table, op: "select", cols: "", values: null, single: false, eq: null };
  const run = () => {
    if (table === "profiles" && q.op === "update") Object.assign(profile, q.values);
    if (table === "portfolio_links" && q.op === "insert") { const l = { id: "pl" + (pfLinks.length + 1), created_at: today, revoked_at: null, views: 0, last_viewed_at: null, ...q.values }; pfLinks.push(l); window.__pfLinks = pfLinks; return { ...l }; }
    if (table === "portfolio_links" && q.op === "update") { pfLinks.filter((l) => !q.eq || l[q.eq[0]] === q.eq[1]).forEach((l) => Object.assign(l, q.values)); return null; }
    if (table === "portfolio_links") return pfLinks.map((l) => ({ ...l }));
    if (table === "tasks" && q.op === "update") { const t = tasks[0]; Object.assign(t, q.values); return q.single ? { ...t } : [{ ...t }]; }
    if (table === "tasks") return q.single ? null : tasks.map((t) => ({ ...t }));
    if (table === "task_files" && q.op === "insert") { const f = { id: "f" + (files.length + 1), user_id: "u1", created_at: today, ...q.values }; files.push(f); return { ...f }; }
    if (table === "task_files") return files.map((f) => ({ ...f }));
    if (table === "profiles") return q.single ? { ...profile } : [{ ...profile }];
    if (table === "team_members" && q.cols.includes("teams(")) return [{ team_id: "t1", role: "${role}", permissions: ${JSON.stringify(perms)}, teams: { name: "My team" } }];
    if (table === "team_members" && q.cols.includes("profiles(")) return [{ user_id: "u1", role: "${role}", joined_at: "2026-09-26T00:00:00Z", profiles: { ...profile } }];
    if (table === "user_settings" && q.single) return { user_id: "u1", scoring: {}, preferences: {}, plan_loaded_at: "2026-09-26T00:00:00Z", legacy_imported_at: "2026-09-26T00:00:00Z" };
    return q.single ? (q.values || null) : [];
  };
  const b = new Proxy({}, { get(_, k) {
    if (k === "then") {
      if (oldDb && (q.cols.includes("greeting") || (q.values && "greeting" in q.values)))
        return (res, rej) => Promise.resolve({ data: null, error: { message: "column profiles_1.greeting does not exist" } }).then(res, rej);
      return (res, rej) => new Promise((ok) => setTimeout(ok, slow)).then(() => ({ data: run(), error: null })).then(res, rej);
    }
    return (...a) => {
      if (k === "select") q.cols = a[0] || "";
      if (k === "update" || k === "insert" || k === "upsert") { q.op = k; q.values = a[0]; }
      if (k === "single" || k === "maybeSingle") q.single = true;
      if (k === "eq") q.eq = a;
      return b;
    };
  } });
  return b;
}
export function createClient() {
  return {
    from: builder,
    // portfolio_view: what a hiring manager's page gets (the headline counts the calls).
    rpc: async (name, args) => {
      window.__rpc.push([name, args]);
      if (name === "request_access") return { data: "requested", error: null };
      if (name !== "portfolio_view") return { data: null, error: null };
      const n = window.__rpc.filter((c) => c[0] === name).length;
      return { data: { generated_at: today, about: { name: "Aye", headline: "Version " + n, links: {}, details: {} }, activity: null, projects: null, milestones: null, plan: null, work: null }, error: null };
    },
    storage: { from: () => ({
      upload: async (path, file) => { window.__uploads.push({ path, name: file.name, size: file.size }); return { data: { path }, error: null }; },
      createSignedUrl: async () => ({ data: { signedUrl: "about:blank" }, error: null }),
      remove: async () => ({ data: [], error: null }),
    }) },
    auth: {
      getSession: async () => ({ data: { session: ${signedIn ? '{ user: { id: "u1" } }' : "null"} } }),
      onAuthStateChange() {},
      signUp: async (args) => {
        window.__fakeSignUps.push(args);
        // As the database answers an email nobody invited.
        if (/^stranger@/.test(args.email)) return { data: null, error: { message: "Database error saving new user" } };
        return { data: { session: null }, error: null };
      },
    },
  };
}`;
}

// The Portfolio editor's sections open and close; open them all to fill fields in.
// The sample portfolio site (tests/e2e/fixtures/portfolio-site.json, as it
// was once imported from GitHub): saved with the editor's own saveSite, case
// studies linked to projects of the same name, then the Portfolio page reopened.
const PORTFOLIO_SITE = JSON.parse(readFileSync(new URL("./fixtures/portfolio-site.json", import.meta.url), "utf8"));
async function seedPortfolio(page) {
  await page.evaluate(async (site) => {
    const { saveSite } = await import(new URL("app/views/portfolio-site.js", location.href).href);
    const { state } = await import(new URL("app/state.js", location.href).href);
    for (const c of site.cases) {
      const t = c.title.toLowerCase(), p = (state.projects || []).find((x) => x.name && (x.name.toLowerCase() === t || t.startsWith(x.name.toLowerCase() + " ")));
      if (p) c.project = p.name;
    }
    await saveSite(site);
    location.hash = "#/";
  }, PORTFOLIO_SITE);
  await page.waitForSelector("#li-nav .li-nav-link");
  await page.evaluate(() => { location.hash = "#/portfolio"; });
  await pfEdit(page);
  await page.waitForSelector("#li-pf-cases [data-case-card]", { state: "attached" });
}
// The portfolio opens on what hiring managers see; Edit page shows the editor, Share link the links.
async function pfEdit(page) { await page.click("#li-pf-edit"); await page.waitForSelector("#li-pf-form"); }
async function pfShare(page) { await page.click("#li-pf-share"); await page.waitForSelector("#li-pf-share-dlg #li-pf-list"); }
async function pfShareClose(page) { await page.click("#li-pf-share-dlg [data-share-close]"); await page.waitForSelector("#li-pf-share-dlg", { state: "detached" }); }
const openAllSections = (page) => page.evaluate(() => document.querySelectorAll(".li-pf-sec").forEach((d) => { d.open = true; }));

async function dbPage({ signedIn, oldDb, role, slow, assigned, perms, history }) {
  const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
  page.errors = [];
  page.on("pageerror", (e) => page.errors.push(e.message));
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await page.route("https://api.github.com/**", (r) => r.fulfill({ json: [] }));
  // On the context, so a tab this page opens (Preview on web) gets the same fakes.
  await page.context().route(/\/config\.js(\?|$)/, (r) => r.fulfill({ contentType: "application/javascript",
    body: 'window.LOCKEDIN_CONFIG = { supabaseUrl: "https://example.supabase.co", supabaseAnonKey: "sb_publishable_test" };' }));
  await page.context().route("https://cdn.jsdelivr.net/**", (r) => r.fulfill({ contentType: "application/javascript", body: fakeSupabase({ signedIn, oldDb, role, slow, assigned, perms, history }) }));
  await page.goto(BASE);
  return page;
}

test("admins: their resume and portfolio start blank, with the owner's structure but none of the owner's details", async () => {
  const page = await dbPage({ signedIn: true, role: "admin" });
  await page.waitForSelector("#li-nav .li-nav-link");
  await page.evaluate(() => { document.querySelector("#li-modal")?.remove(); location.hash = "#/resume"; });
  await page.waitForSelector("#li-cv-form");
  const owner = /AYENEW|Shiferaw|Silver Spring|Home Depot|Aspen Hill|Mekelle|Architecture|Ayenew-Tadesse|ayenew-tadesse|Hid-Go|1B2CC1/;
  const resumeText = await page.locator("#li-cv-editor").evaluate((e) => e.innerText + [...e.querySelectorAll("input, textarea")].map((i) => i.value + " " + i.placeholder).join(" "));
  assert.doesNotMatch(resumeText, owner, "no owner details in the resume editor (values or hints)");
  assert.equal(await page.inputValue("#li-cv-form [name=name]"), "aye", "only their own name");
  assert.equal(await page.inputValue("#li-cv-form [name=location]"), "");
  assert.equal(await page.inputValue("#li-cv-form [name=summary]"), "");
  assert.match(await page.locator("#li-cv-editor .li-sub").first().innerText(), /A blank resume/);
  // Same structure: every section, with an empty entry to fill in.
  for (const k of ["projects", "frontend", "experience", "education", "certifications"]) {
    assert.equal(await page.locator(`#li-cv-form [data-list="${k}"] [data-row]`).count(), 1, `one blank ${k} entry`);
  }
  assert.deepEqual(await page.locator('#li-cv-form [data-list="contacts"] [data-k="label"]').evaluateAll((els) => els.map((e) => e.value)), ["Phone", "Email", "LinkedIn", "Portfolio", "GitHub"]);
  assert.equal(await page.locator('#li-cv-form [data-list="contacts"] [data-k="href"]').evaluateAll((els) => els.filter((e) => e.value).length), 0, "no links filled in");
  assert.doesNotMatch(await page.locator("#li-cv-preview").innerText(), owner, "nor in the preview");
  // Portfolio: the same sections, nothing of the owner's.
  await page.evaluate(() => { location.hash = "#/portfolio"; });
  await pfEdit(page);
  await page.evaluate(() => document.querySelectorAll(".li-pf-sec").forEach((d) => { d.open = true; }));
  const pfText = await page.locator("#li-pf-editor").evaluate((e) => e.innerText + [...e.querySelectorAll("input, textarea")].map((i) => i.value + " " + i.placeholder).join(" "));
  assert.doesNotMatch(pfText, owner, "no owner details in the portfolio editor (values or hints)");
  assert.equal(await page.inputValue("#li-pf-form [name=name]"), "aye");
  assert.equal(await page.locator("#li-pf-cases [data-case-card]").count(), 0, "no case studies");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("access requests: someone not invited asks to join from the sign-up screen", async () => {
  const page = await dbPage({ signedIn: false });
  await page.waitForSelector("#li-auth .gate-card", { state: "visible" });
  await page.getByRole("button", { name: "Create an account" }).click();
  await page.fill('#li-auth input[name="name"]', "Sam");
  await page.selectOption('#li-auth select[name="greeting"]', { index: 1 });
  await page.fill('#li-auth input[type="email"]', "stranger@example.com");
  await page.fill('#li-auth input[type="password"]', "long enough password");
  await page.click('#li-auth button[type="submit"]');
  await page.waitForSelector("#li-auth [data-request]:not([hidden])");
  assert.match(await page.textContent("#li-auth .gate-error"), /hasn't been invited yet\. Request access/);
  await page.click("#li-auth [data-request]");
  assert.equal(await page.textContent("#li-auth .gate-sub"), "Ask the team owner for access");
  assert.equal(await page.inputValue('#li-auth input[type="email"]'), "stranger@example.com", "the email carries over");
  assert.equal(await page.inputValue('#li-auth input[name="name"]'), "Sam", "and the name");
  await page.fill('#li-auth textarea[name="note"]', "I work on Guxo with you.");
  await page.click('#li-auth button[type="submit"]');
  await page.waitForSelector("#li-auth .li-auth-ok:not([hidden])");
  assert.match(await page.textContent("#li-auth .li-auth-ok"), /Request sent\. The team owner has been notified/);
  assert.deepEqual(await page.evaluate(() => window.__rpc.filter((c) => c[0] === "request_access").map((c) => c[1])),
    [{ p_email: "stranger@example.com", p_name: "Sam", p_note: "I work on Guxo with you." }]);
  // Also from the sign-in screen.
  await page.click('#li-auth [data-mode="signin"]');
  assert.equal(await page.locator('#li-auth [data-mode="request"]').count(), 1, "Not invited? Request access");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("access requests: the owner sees them on the Team tab and approves or declines", async () => {
  const page = await open("team", { width: 1280, height: 900 });
  const badge = page.locator('#li-nav [data-view="team"] .li-nav-dot');
  assert.equal(await badge.innerText(), "1", "the Team tab shows one request");
  await page.waitForSelector("#li-access-requests");
  const card = page.locator("#li-access-requests");
  assert.match(await card.innerText(), /Sam \(sample\)[\s\S]*sam\.sample@example\.com[\s\S]*help test Guxo Flights/);
  await card.locator("[data-approve]").click();
  await page.waitForSelector("#li-access-requests", { state: "detached" });
  assert.match(await page.locator("#li-invites").innerText(), /sam\.sample@example\.com/, "approving invites them");
  assert.ok(await badge.isHidden(), "the badge goes away");
  assert.deepEqual(page.errors, []);
  await page.close();
  // Declining asks first and invites nobody.
  const p2 = await open("team", { width: 390, height: 844 });
  await p2.locator("#li-access-requests [data-decline]").click();
  await p2.click("#li-modal button[type=submit]");
  await p2.waitForSelector("#li-access-requests", { state: "detached" });
  assert.doesNotMatch(await p2.locator("#li-invites").innerText(), /sam\.sample/);
  assert.deepEqual(p2.errors, []);
  await p2.close();
});

test("admin management: the owner chooses, per admin, what they may do", async () => {
  const page = await open("team", { width: 1280, height: 900 });
  // Make Ana an admin, then open Admin management.
  await page.locator('.li-team-table tr', { hasText: "Ana (sample)" }).locator('[data-role="admin"]').click();
  await page.click("#li-modal button[type=submit]");
  await page.waitForFunction(() => [...document.querySelectorAll(".li-team-table tr")].some((r) => r.textContent.includes("Ana (sample)") && r.querySelector('[data-role="member"]')));
  await page.click("#li-admin-management");
  const modal = page.locator("#li-modal");
  assert.equal(await modal.locator(".modal-title").innerText(), "Admin management");
  const checked = () => modal.locator("[data-perm-list] input:checked").evaluateAll((els) => els.map((e) => e.name.slice(5)));
  assert.deepEqual(await checked(), ["invite", "cancel_invites", "see_work", "assign_tasks", "edit_tasks", "edit_projects", "delete_projects"], "today's admin access by default");
  assert.equal(await modal.locator("[data-perm-list] input").count(), 14, "14 permissions, in 4 groups");
  assert.deepEqual(await modal.locator("[data-perm-list] legend").allTextContents(), ["People and team", "Colleagues' work", "Plans", "Messages"]);
  await modal.locator('[name="perm_rename_team"]').check();
  await modal.locator('[name="perm_see_work"]').uncheck();
  await modal.locator("button[type=submit]").click();
  await page.waitForSelector("#li-modal", { state: "detached" });
  // Saved for Ana: reopen and see it; Reset to defaults goes back.
  await page.click("#li-admin-management");
  assert.deepEqual(await checked(), ["invite", "cancel_invites", "rename_team", "assign_tasks", "edit_tasks", "edit_projects", "delete_projects"]);
  await modal.locator("[data-perm-reset]").click();
  assert.deepEqual(await checked(), ["invite", "cancel_invites", "see_work", "assign_tasks", "edit_tasks", "edit_projects", "delete_projects"]);
  await modal.locator("button[type=submit]").click();
  await page.waitForSelector("#li-modal", { state: "detached" });
  assert.deepEqual(await page.evaluate(async () => {
    const { state } = await import(new URL("app/state.js", location.href).href);
    return state.members.find((m) => m.name === "Ana (sample)").permissions;
  }), {}, "only changes from the defaults are stored");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("admin management: an admin sees their permissions and only the matching buttons", async () => {
  const page = await dbPage({ signedIn: true, role: "admin", perms: { rename_team: true, invite: false, cancel_invites: false } });
  await page.waitForSelector("#li-nav .li-nav-link");
  await page.evaluate(() => { document.querySelector("#li-modal")?.remove(); location.hash = "#/team"; });
  await page.waitForSelector("#li-my-permissions");
  const mine = page.locator("#li-my-permissions");
  assert.match(await mine.locator("li.on").allInnerTexts().then((t) => t.join("|")), /Rename the team/);
  assert.match(await mine.locator("li.off").allInnerTexts().then((t) => t.join("|")), /Invite colleagues/);
  assert.equal(await page.locator("#li-rename-team").count(), 1, "rename_team on: Rename shows");
  assert.equal(await page.locator("#li-invite-form, #li-invites").count(), 0, "invite and cancel off: no invitations card");
  assert.equal(await page.locator("#li-admin-management").count(), 0, "only the owner manages admins");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("activity map on a team (not the owner): starts the day you joined; on time green, late red, no tasks yellow; no countdown", async () => {
  for (const role of ["member", "admin"]) {
    const page = await dbPage({ signedIn: true, role, history: true });
    await page.waitForSelector("#li-nav .li-nav-link");
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.querySelectorAll("#heat-cells .heat-cell[data-day]").length > 300);
    const cell = (n) => page.evaluate((n) => {
      const d = new Date(); d.setDate(d.getDate() - n);
      const key = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
      return document.querySelector(`#heat-cells [data-day="${key}"]`).className;
    }, n);
    assert.match(await cell(1), /\bl3\b/, `${role}: yesterday, done on time: green`);
    assert.match(await cell(2), /\bmissed\b/, `${role}: two days ago, never done: red`);
    assert.match(await cell(3), /\bnoday\b/, `${role}: a day with no tasks: light yellow`);
    const before = await page.evaluate(() => document.querySelector('#heat-cells [data-day="2026-09-25"]').className);
    assert.equal(before, "heat-cell", `${role}: before joining (Sep 26): neutral`);
    assert.match(await page.textContent("#heat-legend"), /On time\s*Late\s*No tasks/);
    const journey = await page.textContent("#greet-journey");
    assert.match(journey, /^Day \d+ on the team$/, `${role}: days on the team, no countdown`);
    assert.ok(await page.locator(".cd-pin").isHidden(), "no countdown box");
    assert.deepEqual(page.errors, []);
    await page.close();
  }
  // The owner keeps theirs.
  const owner = await open("", { width: 1280, height: 900 }, "2027-02-10T12:00:00");
  assert.match(await owner.textContent("#greet-journey"), /of \d+.*days to go/);
  assert.match(await owner.textContent("#heat-legend"), /Less\s*More/);
  await owner.close();
});

test("project groups: create a group, its members work on its project; extra access; the task form offers only their projects", async () => {
  const page = await open("team", { width: 1280, height: 900 });
  await page.waitForSelector("#li-groups");
  const list = await page.evaluate(async () => (await import(new URL("app/state.js", location.href).href)).state.projects.map((p) => [p.id, p.name]));
  const projects = list.map(([, n]) => n);
  assert.ok(projects.length >= 2, "the demo has projects");
  assert.match(await page.textContent("#li-groups"), /No groups yet/);
  // New group: name, project, members, lead.
  await page.click("[data-group-new]");
  await page.fill('#li-modal [name="name"]', "Flights crew");
  await page.selectOption('#li-modal [name="project_id"]', { label: projects[0] });
  await page.locator('#li-modal .li-check-row', { hasText: "Ana (sample)" }).locator("input").check();
  await page.selectOption('#li-modal [name="lead_id"]', { label: "Ana (sample)" });
  await page.click("#li-modal button[type=submit]");
  await page.waitForSelector("#li-modal", { state: "detached" });
  const group = page.locator('#li-groups li', { hasText: "Flights crew" });
  assert.match((await group.textContent()).replace(/\s+/g, " "), new RegExp(`Flights crew[\\s\\S]*${projects[0]}[\\s\\S]*Ana \\(sample\\) · lead`));
  // Ana's page: the group's project; give her another one.
  await page.evaluate(() => { location.hash = "#/team/sample-ana"; });
  await page.waitForSelector("#li-member-projects");
  assert.match(await page.textContent("#li-member-projects"), new RegExp(`${projects[0]}\\s*via Flights crew`));
  await page.click("[data-access-edit]");
  await page.check(`#li-modal [name="extra[]"][value="${list[1][0]}"]`);
  await page.click("#li-modal button[type=submit]");
  await page.waitForSelector("#li-modal", { state: "detached" });
  assert.match(await page.textContent("#li-member-projects"), new RegExp(`${projects[1]}\\s*extra access`));
  // Assigning Ana a task: her two projects; Ben (no group): none.
  await page.click("[data-assign]");
  const opts = () => page.locator('#li-modal [name="project_id"] option').allInnerTexts();
  assert.deepEqual((await opts()).sort(), ["None", projects[0], projects[1]].sort());
  await page.click("#li-modal [data-close]");
  await page.evaluate(() => { location.hash = "#/team/sample-ben"; });
  await page.waitForSelector("#li-member-projects");
  assert.match(await page.textContent("#li-member-projects"), /None yet/);
  await page.click("[data-assign]");
  assert.deepEqual(await opts(), ["None"], "no projects for someone outside every group");
  await page.click("#li-modal [data-close]");
  // Edit, then delete the group.
  await page.evaluate(() => { location.hash = "#/team"; });
  await page.waitForSelector("#li-groups");
  await page.click("[data-group-edit]");
  await page.fill('#li-modal [name="name"]', "Flights team");
  await page.click("#li-modal button[type=submit]");
  await page.waitForSelector("#li-modal", { state: "detached" });
  assert.match(await page.textContent("#li-groups"), /Flights team/);
  await page.click("[data-group-delete]");
  await page.click("#li-modal button[type=submit]");
  await page.waitForFunction(() => /No groups yet/.test(document.querySelector("#li-groups").textContent));
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("project groups: the group page shows the project, its people and everyone's work on it", async () => {
  const page = await open("team", { width: 390, height: 844 });
  await page.waitForSelector("#li-groups");
  // A group with Ana and Ben on the first project, and a task for Ana on it.
  const pid = await page.evaluate(async () => {
    const S = await import(new URL("app/state.js", location.href).href);
    const p = S.state.projects[0];
    await S.saveGroup({ name: "Flights crew", project_id: p.id, lead_id: "sample-ana", members: ["sample-ana", "sample-ben"] });
    await S.saveTask({ title: "Seat map for Flights", date: S.state.today, user_id: "sample-ana", project_id: p.id });
    return p.id;
  });
  // From the menu: Project groups, then the group.
  await (await menuItem(page, 'a[href="#/group"]')).click();
  await page.locator('a[href^="#/group/"]', { hasText: "Flights crew" }).click();
  await page.waitForSelector("#li-group-open .li-task");
  const name = await page.evaluate((pid) => import(new URL("app/state.js", location.href).href).then((S) => S.state.projects.find((p) => p.id === pid).name), pid);
  assert.equal(await page.textContent(".li-view-head h2"), "Flights crew");
  assert.match(await page.textContent(".li-view-head .li-sub"), new RegExp(`${name} · Lead: Ana \\(sample\\)`));
  assert.equal(await page.locator(".li-project h3").first().textContent(), name, "the project's card");
  assert.match(await page.textContent("#li-group-members"), /Ana \(sample\)\s*Lead[\s\S]*1 open[\s\S]*Ben \(sample\)[\s\S]*0 open/);
  const row = page.locator("#li-group-open .li-task", { hasText: "Seat map for Flights" });
  assert.match(await row.innerText(), /Ana \(sample\)/, "who's doing it");
  assert.equal(await row.locator("select, button.li-check").count(), 0, "read only here");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("project groups: each group has its own chat in the chat window", async () => {
  const page = await open("", { width: 1280, height: 800 });
  await page.evaluate(async () => {
    const S = await import(new URL("app/state.js", location.href).href);
    await S.saveGroup({ name: "Flights crew", project_id: S.state.projects[0].id, members: ["sample-ana"] });
  });
  await page.click("#li-chat-fab");
  const panel = page.locator("#li-chat-panel");
  await panel.locator(".li-msgs-convo").first().waitFor();
  const names = await panel.locator(".li-msgs-convo .li-msgs-who b").allInnerTexts();
  assert.deepEqual(names.slice(0, 2), ["Team", "Flights crew"], "the group's chat comes right after Team");
  await panel.locator(".li-msgs-convo", { hasText: "Flights crew" }).click();
  assert.equal(await panel.locator(".li-msgs-title").innerText(), "Flights crew · project group");
  await panel.locator(".li-chat-form textarea").fill("Crew: standup at 10");
  await panel.locator(".li-chat-form textarea").press("Enter");
  await panel.locator(".li-chat-msg.mine", { hasText: "Crew: standup at 10" }).waitFor();
  const saved = await page.evaluate(async () => (await import(new URL("app/state.js", location.href).href)).state.messages.find((m) => m.body === "Crew: standup at 10"));
  assert.ok(saved.group_id && !saved.recipient_id, "saved to the group");
  await panel.locator(".li-msgs-back").click();
  await panel.locator('.li-msgs-convo[data-convo="group"]').click();
  assert.equal((await panel.locator(".li-chat-log").innerText()).includes("Crew: standup at 10"), false, "not in the Team chat");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("with a database configured, the Supabase sign-in screen is shown (not a blank page)", async () => {
  const page = await dbPage({ signedIn: false });
  await page.waitForSelector("#li-auth .gate-card", { state: "visible" });
  assert.ok(await page.getByRole("button", { name: "Create an account" }).isVisible(), "sign-up is offered");
  assert.ok(await page.locator('#li-auth input[type="email"]').isVisible(), "email field visible");
  assert.ok(!(await page.locator("#gate").isVisible()), "the old password screen is not used");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("sign-up asks for a name and how to be greeted, and sends both", async () => {
  const page = await dbPage({ signedIn: false });
  await page.getByRole("button", { name: "Create an account" }).click();
  await page.fill('#li-auth input[type="email"]', "cara@example.com");
  await page.fill('#li-auth input[type="password"]', "long enough password");
  await page.click('#li-auth button[type="submit"]');
  assert.match(await page.textContent("#li-auth .gate-error"), /Enter your name/);
  await page.fill('#li-auth input[name="name"]', "Cara Lee");
  await page.click('#li-auth button[type="submit"]');
  assert.match(await page.textContent("#li-auth .gate-error"), /greeted/);
  await page.selectOption('#li-auth select[name="greeting"]', "ms");
  await page.click('#li-auth button[type="submit"]');
  await page.waitForSelector("#li-auth .li-auth-ok:not([hidden])");
  const sent = await page.evaluate(() => window.__fakeSignUps[0].options.data);
  assert.deepEqual(sent, { name: "Cara Lee", greeting: "ms" });
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("login each time the dashboard is opened: a refresh keeps you in, a new tab asks again", async () => {
  const context = await browser.newContext();
  await context.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await context.route("https://api.github.com/**", (r) => r.fulfill({ json: [] }));
  await context.route(/\/config\.js(\?|$)/, (r) => r.fulfill({ contentType: "application/javascript",
    body: 'window.LOCKEDIN_CONFIG = { supabaseUrl: "https://example.supabase.co", supabaseAnonKey: "sb_publishable_test" };' }));
  // Like supabase-js: the session is read from the storage the app passes in.
  const lib = fakeSupabase({ signedIn: false })
    .replace("export function createClient() {", 'export function createClient(_u, _k, o) {\n  const KEY = "sb-example-auth-token", saved = () => JSON.parse((o.auth.storage || localStorage).getItem(KEY));')
    .replace("data: { session: null }", "data: { session: saved() }");
  assert.match(lib, /session: saved\(\)/);
  await context.route("https://cdn.jsdelivr.net/**", (r) => r.fulfill({ contentType: "application/javascript", body: lib }));
  const session = JSON.stringify({ user: { id: "u1" } });
  const page = await context.newPage();
  await page.goto(BASE);
  await page.waitForSelector("#li-auth .gate-card", { state: "visible" });
  await page.evaluate((s) => { sessionStorage.setItem("sb-example-auth-token", s); localStorage.setItem("sb-example-auth-token", s); }, session);
  await page.reload();
  await page.waitForSelector("#li-nav .li-nav-link");
  assert.equal(await page.locator("#li-auth").count(), 0, "a refresh keeps you signed in");
  assert.equal(await page.evaluate(() => localStorage.getItem("sb-example-auth-token")), null, "the old saved sign-in is gone");
  const again = await context.newPage();
  await again.goto(BASE);
  await again.waitForSelector("#li-auth .gate-card", { state: "visible" });
  await context.close();
});

test("signed in without a greeting: asked once, then greeted by title and name", async () => {
  const page = await dbPage({ signedIn: true });
  await page.waitForSelector("#li-modal", { state: "visible" });
  assert.match(await page.textContent("#li-modal-title"), /How should we greet you/);
  assert.equal(await page.textContent(".li-welcome > h1"), "aye", "the heading shows their own name, not the original's");
  await page.fill('#li-modal input[name="name"]', "Ayenew Shiferaw");
  await page.selectOption('#li-modal select[name="greeting"]', "mr");
  await page.click('#li-modal button[type="submit"]');
  await page.waitForSelector("#li-modal", { state: "detached" });
  assert.equal(await page.textContent(".li-welcome > h1"), "Mr. Ayenew Shiferaw");
  // The Team page lists them by name and title, not email.
  await page.evaluate(() => { location.hash = "#/team"; });
  await page.waitForSelector(".li-person");
  assert.equal(await page.textContent(".li-person"), "Mr. Ayenew Shiferaw");
  // Profile: change the greeting.
  await page.evaluate(() => { location.hash = "#/profile"; });
  await page.selectOption('#li-profile-form select[name="greeting"]', "none");
  await page.click('#li-profile-form button[type="submit"]');
  await page.waitForFunction(() => document.querySelector(".li-welcome > h1").textContent === "Ayenew Shiferaw");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("before the greeting migration is run, the site still loads (greetings just stay hidden)", async () => {
  const page = await dbPage({ signedIn: true, oldDb: true });
  await page.waitForSelector("#li-nav .li-nav-link");
  assert.equal(await page.textContent(".li-welcome > h1"), "aye");
  assert.equal(await page.locator("#li-modal").count(), 0, "no greeting prompt");
  await page.evaluate(() => { location.hash = "#/team"; });
  await page.waitForSelector(".li-person");
  assert.equal(await page.textContent(".li-person"), "aye");
  await page.evaluate(() => { location.hash = "#/profile"; });
  await page.waitForSelector("#li-profile-form");
  assert.equal(await page.locator('#li-profile-form select[name="greeting"]').count(), 0, "no greeting choice yet");
  await page.fill('#li-profile-form input[name="name"]', "Ayenew Shiferaw");
  await page.click('#li-profile-form button[type="submit"]');
  await page.waitForFunction(() => document.querySelector(".li-welcome > h1").textContent === "Ayenew Shiferaw");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("colleagues get a read-only Tasks card (Available / Completed) on their Overview", async () => {
  const page = await dbPage({ signedIn: true, role: "member", assigned: true });
  await page.waitForSelector("#li-nav .li-nav-link");
  await page.evaluate(() => document.querySelector("#li-modal")?.remove());
  const card = page.locator("#li-tasks-card");
  await card.locator('.li-task[data-task-id="t-assigned"]').waitFor();
  assert.ok(await page.locator(".li-kpis").isVisible(), "score tiles still shown");
  assert.deepEqual((await card.locator(".li-tc-group-title").allInnerTexts()).map((t) => t.replace(/\s*\(\d+\)/, "").toLowerCase()), ["available", "completed"]);
  assert.match(await card.locator('[data-group="open"]').innerText(), /Design the payment screen/);
  // Nothing to tick, change, delete, add or open for editing.
  assert.equal(await card.locator("button.li-check, [data-act], select, form, [data-report]").count(), 0, "read-only");
  assert.ok(await page.locator("#li-team-card").isHidden(), "colleagues don't see the Team card");
  await card.locator(".li-task-title").first().click();
  assert.equal(await page.locator("#li-modal").count(), 0, "tapping a task doesn't open the edit form");
  // The periods still switch.
  await card.locator("[data-period=week]").click();
  await page.waitForFunction(() => document.querySelector("#li-tasks-card [data-period=week]").getAttribute("aria-pressed") === "true");
  await page.evaluate(() => localStorage.removeItem("li_tasks_period"));
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("☰ menu: Profile, Daily report, Settings, Light / Dark mode (remembered) and Log out", async () => {
  const page = await open("", { width: 390, height: 800 });
  const bg = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  const dark = await bg();
  const btn = page.locator("#li-menu-btn");
  const box = await btn.boundingBox();
  assert.ok(box.x < 60, "the menu button is on the left");
  await btn.click();
  assert.ok(await page.locator("#li-menu").isVisible());
  assert.deepEqual(await page.locator("#li-menu .li-menu-link span").allInnerTexts(), ["Profile", "Daily report", "Projects", "View apps", "Portfolio", "Case studies", "Resume", "Settings", "Light mode", "Log out"]);
  // Light background: the row switches it and then offers Dark mode.
  await page.click('#li-menu .li-menu-link:has-text("Light mode")');
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), "light");
  assert.notEqual(await bg(), dark, "the background changes");
  assert.ok(await page.locator('#li-menu .li-menu-link:has-text("Dark mode")').isVisible(), "menu stays open, now offering Dark mode");
  // Escape closes it; the choice is remembered on reload.
  await page.keyboard.press("Escape");
  assert.ok(await page.locator("#li-menu").isHidden());
  await page.reload();
  await page.waitForSelector("#li-nav .li-nav-link");
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), "light");
  // Profile page.
  await btn.click();
  await page.click('#li-menu a[href="#/profile"]');
  await page.waitForSelector("#li-profile-form");
  assert.ok(await page.locator(".li-avatar.lg").isVisible());
  await page.fill('#li-profile-form input[name="name"]', "Ayenew Shiferaw");
  await page.click('#li-profile-form button[type="submit"]');
  await page.waitForFunction(() => /Profile saved/.test(document.querySelector("#li-toasts")?.textContent || ""));
  // Back to the main page, then back to dark.
  await page.click("#li-back");
  await btn.click();
  await page.click('#li-menu .li-menu-link:has-text("Dark mode")');
  assert.equal(await bg(), dark);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("refreshing never flashes the original page: a spinner shows until the app is drawn", async () => {
  const page = await dbPage({ signedIn: true, slow: 400 });
  await page.waitForFunction(() => window.__lockedInBoot);
  await page.waitForTimeout(300);
  // Signed in, data still loading.
  assert.ok(await page.evaluate(() => document.documentElement.classList.contains("app-booting")), "still loading");
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector(".wrap")).visibility), "hidden", "old page hidden");
  assert.equal(await page.evaluate(() => getComputedStyle(document.body, "::after").content), '"Loading…"');
  // Once loaded, the new design appears (and the old checklist card never does).
  await page.waitForSelector("#li-nav .li-nav-link", { state: "visible" });
  assert.ok(await page.locator(".li-kpis").isVisible());
  assert.ok(await page.locator("#today-card").isHidden());
  assert.ok(await page.locator("#logout-btn").isHidden(), "no Log out on the front page");
  await page.evaluate(() => document.querySelector("#li-modal")?.remove());
  assert.ok(await (await menuItem(page, "[data-logout]")).isVisible(), "Log out is in the menu");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("phone: tapping a tab near the edge opens it and slides it to the middle", async () => {
  const page = await open("", { width: 375, height: 760 });
  const sc = page.locator("#li-nav .li-nav-scroll");
  assert.equal(await sc.evaluate((e) => e.scrollLeft), 0, "starts at the beginning");
  assert.ok(await sc.evaluate((e) => e.classList.contains("fade-r")), "a fade shows more tabs to the right");
  // Swipe the row a little so Analytics sits half off the edge, then tap it there.
  const tab = page.locator('#li-nav a[href="#/analytics"]');
  await sc.evaluate((e) => { e.scrollLeft += e.querySelector('a[href="#/analytics"]').getBoundingClientRect().left - 335; });
  await page.waitForTimeout(100);
  const box = await tab.boundingBox();
  assert.ok(box.x < 370 && box.x + box.width > 375, "Analytics is half off the edge");
  await page.mouse.click(Math.min(box.x + 10, 370), box.y + box.height / 2);
  await page.waitForFunction(() => location.hash === "#/analytics");
  await page.waitForFunction(() => {
    const s = document.querySelector("#li-nav .li-nav-scroll"), a = s.querySelector(".active").getBoundingClientRect(), r = s.getBoundingClientRect();
    return a.left >= r.left && a.right <= r.right && s.scrollLeft > 0;
  });
  await page.waitForTimeout(700); // let the smooth scroll finish
  const pos = await page.evaluate(() => {
    const s = document.querySelector("#li-nav .li-nav-scroll"), a = s.querySelector(".active").getBoundingClientRect(), r = s.getBoundingClientRect();
    const next = s.querySelector(".active").nextElementSibling?.getBoundingClientRect();
    return { center: Math.abs((a.left + a.right) / 2 - (r.left + r.right) / 2), atEnd: s.scrollLeft >= s.scrollWidth - s.clientWidth - 2, nextVisible: !next || next.left < r.right };
  });
  assert.ok(pos.center < 20 || pos.atEnd, `Analytics is centred (${pos.center}px off) or the row is fully scrolled`);
  assert.ok(pos.nextVisible, "the next tab is visible");
  // Redraws (e.g. changing the range) keep the row where it is.
  const before = await sc.evaluate((e) => e.scrollLeft);
  await page.locator("#li-view .li-seg .li-btn").last().click();
  await page.waitForTimeout(400);
  assert.ok(Math.abs((await sc.evaluate((e) => e.scrollLeft)) - before) < 2, "no snapping back to the start");
  // Opening the page directly on a later tab starts with it in view.
  await page.reload();
  await page.waitForSelector("#li-nav .li-nav-link.active");
  assert.ok(await sc.evaluate((e) => e.scrollLeft > 0));
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("projects: small cards (3 a row) under Activity; details on tap; the owner adds, edits, reorders and deletes", async () => {
  const page = await open("", { width: 390, height: 900 });
  // The original apps were copied in and show as small cards, not as buttons in the Activity card.
  await page.waitForSelector("#li-projects .li-project-tile");
  assert.deepEqual(await page.locator("#li-projects .li-pt-name").allInnerTexts(), ["Guxo Flights", "Guxo", "Gexi"]);
  assert.ok(await page.locator("#app-chips").isHidden(), "no project buttons in the Activity card");
  const tiles = page.locator("#li-projects .li-project-tile");
  const heat = await page.locator("#heat-card").boundingBox(), boxes = await Promise.all([0, 1, 2].map((i) => tiles.nth(i).boundingBox()));
  assert.ok(boxes[0].y > heat.y + heat.height - 1, "cards sit under the Activity card");
  assert.ok(boxes.every((b) => Math.abs(b.y - boxes[0].y) < 1), "three in a row, even on a phone");
  assert.ok(boxes[2].x + boxes[2].width <= 390, "all fit on screen");
  // The name, a description, progress and whether it's going as planned (the demo's booking-flow milestone is behind).
  const flightsTile = page.locator('#li-projects .li-project-tile[aria-label^="Guxo Flights"]');
  assert.deepEqual((await flightsTile.innerText()).split("\n").map((t) => t.trim()).filter(Boolean), ["Guxo Flights", "Flight booking", "33%", "Behind plan"]);
  assert.match(await flightsTile.locator(".li-pt-pct").getAttribute("class"), /\bred\b/, "red when behind plan");
  assert.match(await flightsTile.getAttribute("title"), /^Behind: /);
  // Tap for the details; tick a checklist item there.
  await flightsTile.click();
  const detail = page.locator("#li-modal .li-project-detail");
  assert.match(await page.locator("#li-modal").innerText(), /FLT[\s\S]*BEHIND PLAN[\s\S]*Behind: [\s\S]*Web app[\s\S]*2 of 6 done/i);
  const item = await detail.locator("input[type=checkbox]:not(:checked)").first().getAttribute("data-item");
  await detail.locator(`input[data-item="${item}"]`).click();
  await page.waitForFunction(() => /3 of 6 done/.test(document.querySelector("#li-modal .li-project-detail")?.textContent || ""));
  await page.click("#li-modal [data-close]:has-text('Close')");
  await page.waitForFunction(() => /50%/.test(document.querySelector('#li-projects .li-project-tile[aria-label^="Guxo Flights"]').textContent));
  // Projects page from the ☰ menu.
  await (await menuItem(page, 'a[href="#/projects"]')).click();
  await page.waitForSelector(".li-project-list");
  // Add one with a checklist item.
  await page.click("#li-project-add");
  await page.fill("#li-modal [name=name]", "Gexi Pay");
  await page.fill("#li-modal [name=code]", "PAY");
  await page.fill("#li-modal [name=description]", "Payments inside Gexi");
  await page.selectOption("#li-modal [name=status]", "warn");
  await page.fill("#li-modal [name=facts]", "Payments for Gexi\nTelebirr first");
  await page.fill("#li-modal [name=link_web]", "not a link");
  await page.click("#li-modal [data-add-item]");
  await page.fill("#li-modal .li-cl-text", "Pick a payment provider");
  await page.click("#li-modal button[type=submit]");
  assert.match(await page.textContent("#li-modal .li-form-error"), /https/);
  await page.fill("#li-modal [name=link_web]", "https://gexi.example/pay");
  await page.click("#li-modal button[type=submit]");
  await page.waitForSelector("#li-modal", { state: "detached" });
  const names = () => page.locator(".li-project-list .li-project-row-name").allInnerTexts();
  assert.deepEqual(await names(), ["Guxo Flights", "Guxo", "Gexi", "Gexi Pay"]);
  // Move it up, edit it, then delete Guxo.
  await page.locator(".li-project-list > li", { hasText: "Gexi Pay" }).locator('[title="Move up"]').click();
  await page.waitForFunction(() => [...document.querySelectorAll(".li-project-list .li-project-row-name")].map((b) => b.textContent).join() === "Guxo Flights,Guxo,Gexi Pay,Gexi");
  await page.locator(".li-project-list > li", { hasText: "Gexi Pay" }).locator("[data-edit]").click();
  await page.fill("#li-modal [name=stage]", "Designing");
  await page.click("#li-modal button[type=submit]");
  await page.waitForSelector("#li-modal", { state: "detached" });
  await page.locator('.li-project-list > li:has(.li-project-row-name:text-is("Guxo"))').locator("[data-delete]").click();
  await page.click("#li-modal button[type=submit]");
  await page.waitForFunction(() => [...document.querySelectorAll(".li-project-list .li-project-row-name")].map((b) => b.textContent).join() === "Guxo Flights,Gexi Pay,Gexi");
  // The Overview cards follow.
  await page.click("#li-back");
  await page.waitForSelector("#li-projects .li-project-tile");
  assert.deepEqual(await page.locator("#li-projects .li-pt-name").allInnerTexts(), ["Guxo Flights", "Gexi Pay", "Gexi"]);
  const payTile = page.locator('#li-projects .li-project-tile[aria-label^="Gexi Pay"]');
  assert.match(await payTile.innerText(), /Gexi Pay[\s\S]*Payments inside Gexi[\s\S]*0%/);
  await payTile.click();
  const pay = page.locator("#li-modal .li-project-detail");
  assert.match(await page.locator("#li-modal").innerText(), /PAY[\s\S]*NEEDS ATTENTION[\s\S]*Designing[\s\S]*Telebirr first[\s\S]*Web app[\s\S]*0 of 1 done/i);
  assert.equal(await pay.locator('a[href="https://gexi.example/pay"]').getAttribute("target"), "_blank");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("projects: members see the cards but can't change them", async () => {
  const page = await dbPage({ signedIn: true, role: "member" });
  await page.waitForSelector("#li-nav .li-nav-link");
  await page.evaluate(() => document.querySelector("#li-modal")?.remove());
  assert.equal(await (await menuItem(page, 'a[href="#/projects"]')).count(), 0, "no Projects page in a member's menu");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("colleagues can't add tasks; their assigned tasks count down instead of the year", async () => {
  const page = await dbPage({ signedIn: true, role: "member", assigned: true });
  await page.waitForSelector("#li-nav .li-nav-link");
  await page.evaluate(() => document.querySelector("#li-modal")?.remove());
  assert.equal(await page.locator("[data-new-task]").count(), 0, "no New task tile");
  assert.ok(await page.locator("#today-add").isHidden(), "no add box on the checklist card");
  assert.ok(await page.locator(".cd-pin").isHidden(), "no year countdown on the Activity card");
  for (const hash of ["#/today", "#/tasks", "#/calendar"]) {
    await page.evaluate((h) => { location.hash = h; }, hash);
    await page.waitForSelector('.li-task[data-task-id="t-assigned"]');
    assert.equal(await page.locator("[data-new-task], form[data-quick-add]").count(), 0, `nothing to add tasks on ${hash}`);
  }
  const cd = page.locator('#li-view .li-task[data-task-id="t-assigned"] [data-countdown]');
  assert.match(await cd.innerText(), /⏳ (\d+d )?\d\d:\d\d:\d\d left/);
  const before = await cd.innerText();
  await page.waitForFunction((b) => document.querySelector("[data-countdown]").textContent !== b, before);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("the owner still adds tasks and keeps the year countdown", async () => {
  const page = await dbPage({ signedIn: true });
  await page.waitForSelector("#li-nav .li-nav-link");
  await page.evaluate(() => document.querySelector("#li-modal")?.remove());
  assert.equal(await page.locator(".li-tile-add[data-new-task]").count(), 1);
  assert.ok(await page.locator(".cd-pin").isVisible());
  assert.equal(await page.locator("#obj-text").count(), 0, "no objective sentence above the Objective card");
  // The Team card lists everyone with their role; a person opens their Team page.
  const team = page.locator("#li-team-card");
  assert.ok(await team.isVisible(), "the owner sees the Team card");
  assert.match(await team.locator(".li-tm-row").first().innerText(), /aye[\s\S]*\(you\)[\s\S]*Owner/i);
  await team.locator(".li-tm-row").first().click();
  await page.waitForFunction(() => location.hash === "#/team/u1");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("☰ menu pages open full screen; Back returns to the same spot on the main page", async () => {
  const page = await open("", { width: 390, height: 760 });
  // Scroll down to the project cards, then open Projects from there.
  await page.waitForSelector(".li-project-tile");
  await page.locator(".li-project-grid").scrollIntoViewIfNeeded();
  const y = await page.evaluate(() => window.scrollY);
  assert.ok(y > 300);
  assert.equal(await page.locator("text=Manage projects").count(), 0, "no Manage projects link on the Overview");
  await page.evaluate(() => { location.hash = "#/projects"; });
  await page.waitForSelector(".li-project-list");
  const back = await page.locator("#li-back").boundingBox();
  assert.ok(back.x < 40 && back.y < 60, "Back sits at the top left");
  assert.equal(await page.evaluate(() => window.scrollY), 0, "the page starts at the top");
  for (const sel of [".li-welcome > h1", "#daily-quote", "#li-nav", "#li-menu-btn", ".dash-grid"]) assert.ok(await page.locator(sel).first().isHidden(), `${sel} hidden`);
  assert.equal(await page.textContent("#li-page-title"), "Projects");
  await page.click("#li-back");
  await page.waitForSelector("#li-nav .li-nav-link", { state: "visible" });
  assert.equal(await page.evaluate(() => location.hash), "", "back on the main page");
  assert.ok(Math.abs((await page.evaluate(() => window.scrollY)) - y) < 5, "scrolled back to where you were");
  // The phone's back does the same.
  await (await menuItem(page, 'a[href="#/settings"]')).click();
  await page.waitForSelector("#li-back");
  await page.goBack();
  await page.waitForSelector("#li-nav .li-nav-link", { state: "visible" });
  // Opened directly (e.g. a bookmark), Back still goes to the main page.
  await page.goto(BASE + "?demo=1#/projects");
  await page.waitForSelector("#li-back");
  await page.click("#li-back");
  await page.waitForSelector("#li-nav .li-nav-link", { state: "visible" });
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("files: a colleague must share a file to finish a task the owner assigned", async () => {
  const page = await dbPage({ signedIn: true, role: "member", assigned: true });
  await page.waitForSelector("#li-nav .li-nav-link");
  await page.evaluate(() => document.querySelector("#li-modal")?.remove());
  await page.click('#li-nav a[href="#/today"]');
  const task = row(page, "Design the payment screen");
  await task.waitFor();
  await task.locator("[data-act=toggle]").click();
  // "Hand in" asks for files; it can't be finished without one.
  await page.waitForSelector("#li-modal .li-file-pick");
  assert.match(await page.textContent("#li-modal"), /Hand in/i);
  await page.click("#li-modal button[type=submit]");
  assert.match(await page.textContent("#li-modal .li-form-error"), /at least one file/);
  await page.setInputFiles("#li-modal .li-file-pick input", [
    { name: "payment-screen.png", mimeType: "image/png", buffer: Buffer.from("png") },
    { name: "notes.pdf", mimeType: "application/pdf", buffer: Buffer.from("pdf!") },
  ]);
  assert.deepEqual(await page.locator("#li-modal .li-files-new li span").allInnerTexts(), ["📎 payment-screen.png", "📎 notes.pdf"]);
  await page.fill("#li-modal [name=learning_solved]", "The owner can review the screen");
  await page.click("#li-modal button[type=submit]");
  await page.waitForSelector("#li-modal", { state: "detached" });
  const uploads = await page.evaluate(() => window.__uploads);
  assert.deepEqual(uploads.map((u) => u.name), ["payment-screen.png", "notes.pdf"]);
  assert.ok(uploads.every((u) => u.path.startsWith("u1/t-assigned/")), "into your own folder, under the task");
  await page.waitForFunction(() => document.querySelector('.li-task[data-task-id="t-assigned"]')?.classList.contains("st-completed"));
  assert.match(await row(page, "Design the payment screen").innerText(), /📎 2/);
  // The task's details list the files.
  await row(page, "Design the payment screen").locator(".li-task-title").click();
  assert.deepEqual(await page.locator("#li-modal .li-files [data-open-file]").allInnerTexts(), ["📎 payment-screen.png", "📎 notes.pdf"]);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("portfolio page: side margins, joined stats and the animated navy bar strips", async () => {
  for (const [width, side] of [[1080, 116], [390, 16]]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
    await page.route(/\/config\.js(\?|$)/, (r) => r.fulfill({ contentType: "application/javascript", body: "window.LOCKEDIN_CONFIG = {};" }));
    await page.goto(BASE + "portfolio.html?demo=1");
    await page.waitForSelector("#pf-root:not([aria-busy])"); // the page has drawn its own demo first
    const m = await page.evaluate(async (site) => {
      const { renderPortfolio } = await import(new URL("app/portfolio/render.js", location.href).href);
      const root = document.getElementById("pf-root");
      root.removeAttribute("aria-busy");
      root.innerHTML = renderPortfolio({ site, about: { name: "Test", links: { github: "https://github.com/someone" } }, projects: [], tasks: [] }, {});
      const r = (s) => document.querySelector(s).getBoundingClientRect();
      const photo = r(".pf-s-portrait"), row = r(".pf-s-figure .pf-socials");
      const icons = [...document.querySelectorAll(".pf-s-figure .pf-social")].map((a) => [a.getAttribute("aria-label"), !!a.querySelector("svg"), a.textContent.trim(), a.getAttribute("href")]);
      const stripBg = getComputedStyle(document.querySelector(".pf-s-stats")).backgroundColor;
      const { countStats } = await import(new URL("app/portfolio/count.js", location.href).href);
      countStats(root); // the count-up wraps each number in spans: they keep the number's size
      const numSize = [...document.querySelectorAll(".pf-s-stats b")].map((b) => { const c = getComputedStyle(b.querySelector("[aria-hidden]") || b); return `${c.fontSize} ${c.fontWeight}`; });
      const labelSize = getComputedStyle(document.querySelector(".pf-s-stats > div > span")).fontSize;
      const pf = r(".pf"), bar = getComputedStyle(document.querySelector(".pf-bars"), "::after"), lines = getComputedStyle(document.querySelector(".pf-bars"), "::before");
      return { left: pf.left, right: innerWidth - pf.right, barColor: bar.backgroundColor, drift: lines.animationName, numSize, labelSize,
        contacts: [...document.querySelectorAll("#pf-contact .pf-cc")].map((c) => [c.dataset.icon, !!c.querySelector("svg"), getComputedStyle(c).textAlign, c.tagName]),
        foot: document.querySelector(".pf-foot--band")?.textContent.trim(),
        footLook: (() => { const c = getComputedStyle(document.querySelector(".pf-foot--band")); return [c.backgroundColor, c.borderTopStyle, c.textAlign]; })(), hscroll: document.documentElement.scrollWidth > innerWidth, resume: (() => { const b = document.querySelector(".pf-s-top .pf-resume-btn"), i = b.querySelector("svg").getBoundingClientRect(), l = b.querySelector("span").getBoundingClientRect(), page = document.querySelector(".pf").getBoundingClientRect(), hero = document.querySelector(".pf-s-hero").getBoundingClientRect();
          const st = getComputedStyle(b);
          return [b.textContent.trim(), Math.round(i.width), b.getAttribute("href").slice(0, 7), b.classList.contains("pf-btn--outline") && st.backgroundColor === "rgba(0, 0, 0, 0)", st.borderTopLeftRadius === "999px", Math.round(b.getBoundingClientRect().height), l.left >= i.right, Math.abs(Math.round((l.top + l.height / 2) - (i.top + i.height / 2))) <= 1, Math.abs(Math.round(page.right - b.getBoundingClientRect().right)), b.getBoundingClientRect().bottom <= hero.top]; })(),
        heroButtons: document.querySelectorAll(".pf-s-actions .pf-btn").length, icons, iconGap: row.top - photo.bottom, iconRight: photo.right - row.right, barLines: lines.backgroundImage, stripBg,
        stats: [...document.querySelectorAll(".pf-s-stats > div")].map((d) => [getComputedStyle(d).backgroundColor, getComputedStyle(d.querySelector("b")).color, d.className]), statsGap: getComputedStyle(document.querySelector(".pf-s-stats")).rowGap,
        bars: [...document.querySelectorAll(".pf-bars")].map((b) => b.getAttribute("aria-hidden")), sections: document.querySelectorAll(".pf-section").length,
        firstBarAfterStats: document.querySelector(".pf-s-stats").nextElementSibling.className };
    }, PORTFOLIO_SITE);
    assert.ok(Math.abs(m.left - side) < 1 && Math.abs(m.right - side) < 1, `side margins at ${width}px: ${m.left}/${m.right}`);
    assert.match(m.barColor, /0\.1\)$/, `the strips are 10% navy: ${m.barColor}`);
    assert.equal(m.drift, "pf-bars-drift", "the bars drift");
    assert.deepEqual(m.icons.map(([l, svg, text]) => [l, svg, text]), [["Instagram", true, ""], ["LinkedIn", true, ""], ["Behance", true, ""], ["GitHub", true, ""]], "icon buttons (named for screen readers), GitHub added from the profile");
    assert.equal(m.icons[3][3], "https://github.com/someone");
    assert.deepEqual(m.resume, ["Resume", 16, "mailto:", true, true, 39, true, true, 0, true], "the resume button: top-right of the page, outline only (39px), a 16px icon with Resume to its right");
    assert.equal(m.heroButtons, 0, "no View projects / Contact me buttons");
    await page.hover(".pf-s-top .pf-resume-btn");
    await page.waitForTimeout(250);
    const hovered = await page.evaluate(() => { const c = getComputedStyle(document.querySelector(".pf-s-top .pf-resume-btn")); return [c.backgroundColor, c.color]; });
    assert.notEqual(hovered[0], "rgba(0, 0, 0, 0)", "filled on hover");
    assert.notEqual(hovered[0], hovered[1], "readable on hover");
    assert.equal(Math.round(m.iconGap), 8, "8px under the photo");
    assert.ok(Math.abs(m.iconRight) < 1, "lined up with the photo's right edge");
    assert.match(m.barLines, / 6px, rgba\(0, 0, 0, 0\) 6px, rgba\(0, 0, 0, 0\) 13px\)$/, `6px bars, 7px gaps: ${m.barLines}`);
    assert.equal(m.statsGap, "0px", "stats are one joined strip");
    const [white, navy, ink] = ["rgb(255, 255, 255)", "rgb(3, 4, 94)", "rgb(240, 243, 250)"];
    assert.deepEqual(m.stats, [["rgba(0, 0, 0, 0)", ink, ""], [navy, white, "is-hi"], ["rgba(0, 0, 0, 0)", ink, ""]], "dark boxes with light text; the middle one navy with white text");
    assert.equal(m.stripBg, "rgb(18, 32, 54)");
    assert.deepEqual(m.numSize, ["20px 400", "20px 400", "20px 400"], "the numbers are 20px (bigger than the 13px label), regular weight");
    assert.equal(m.labelSize, "13px");
    assert.deepEqual(m.contacts, [["phone", true, "center", "A"], ["email", true, "center", "A"], ["linkedin", true, "center", "A"]], "contact cards: icon, centred, a link");
    assert.equal(m.foot, `© ${new Date().getFullYear()} Ayenew Shiferaw. All rights reserved.`);
    assert.deepEqual(m.footLook, ["rgba(0, 0, 0, 0)", "none", "center"], "the footer: no colour, no line, centred");
    assert.equal(m.hscroll, false, "nothing scrolls the page sideways");
    assert.equal(m.bars.length, m.sections, "a strip before every section");
    assert.ok(m.bars.every((x) => x === "true"), "the strips are decorative");
    assert.equal(m.firstBarAfterStats, "pf-bars");
    await page.close();
  }
});

test("portfolio page: the numbers count up when seen, then every 10 seconds", async () => {
  for (const reducedMotion of ["no-preference", "reduce"]) {
    const page = await browser.newPage({ viewport: { width: 1080, height: 900 }, reducedMotion });
    await page.clock.install();
    await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
    await page.route(/\/config\.js(\?|$)/, (r) => r.fulfill({ contentType: "application/javascript", body: "window.LOCKEDIN_CONFIG = {};" }));
    await page.goto(BASE + "portfolio.html?demo=1");
    await page.waitForSelector("#pf-root:not([aria-busy])"); // the page has drawn its own demo first
    // Draw it the way the page does (and again later, like after GitHub activity loads).
    await page.evaluate(async (site) => {
      const { renderPortfolio } = await import(new URL("app/portfolio/render.js", location.href).href);
      const { countStats } = await import(new URL("app/portfolio/count.js", location.href).href);
      window.__draw = () => {
        const root = document.getElementById("pf-root");
        root.innerHTML = renderPortfolio({ site, about: { name: "Test" }, projects: [], tasks: [] }, {});
        countStats(root);
      };
      window.__draw();
    }, PORTFOLIO_SITE);
    const shown = () => page.locator(".pf-s-stats b").evaluateAll((bs) => bs.map((b) => (b.querySelector("[aria-hidden]") || b).textContent));
    const read = () => page.locator(".pf-s-stats b").evaluateAll((bs) => bs.map((b) => b.querySelector(".pf-sr")?.textContent ?? null));
    const fifty = async () => Number.parseInt((await shown())[1]);
    const FINAL = ["3+", "50+", "35+"];
    if (reducedMotion === "reduce") {
      // Motion off: one short, calm count, no repeats.
      await page.clock.runFor(300);
      assert.ok(await fifty() < 50, "a calm count still plays");
      await page.clock.runFor(600);
      assert.deepEqual(await shown(), FINAL, "done within 0.8 seconds");
      await page.clock.runFor(12000);
      assert.deepEqual(await shown(), FINAL, "no repeat");
    } else {
      await page.clock.runFor(700);
      const mid = await fifty();
      assert.ok(mid > 0 && mid < 50 && /\+$/.test((await shown())[1]), `counting mid-way: ${mid}`);
      assert.deepEqual(await read(), FINAL, "screen readers get the final numbers");
      // A redraw mid-count carries on (no jump back to 0).
      await page.evaluate(() => window.__draw());
      await page.clock.runFor(50);
      assert.ok(await fifty() >= mid, `carries on after a redraw: ${mid} → ${await fifty()}`);
      await page.clock.runFor(1000);
      assert.deepEqual(await shown(), FINAL, "lands on the numbers");
      await page.clock.runFor(10000 - 1750 + 500);
      assert.ok(await fifty() < 50, "counts again 10 seconds after it started");
      await page.clock.runFor(2000);
      assert.deepEqual(await shown(), FINAL);
    }
    await page.close();
  }
});

test("portfolio page: featured projects slide in one row that loops (arrows, dots, swipe on phones)", async () => {
  const many = { ...PORTFOLIO_SITE, cases: [...PORTFOLIO_SITE.cases, ...PORTFOLIO_SITE.cases.map((c) => ({ ...c, id: c.id + "-2", title: c.title + " II" }))] };
  const draw = async (page, site) => page.evaluate(async (site) => {
    const { renderPortfolio } = await import(new URL("app/portfolio/render.js", location.href).href);
    const { setupRails } = await import(new URL("app/portfolio/rail.js", location.href).href);
    const root = document.getElementById("pf-root");
    root.innerHTML = renderPortfolio({ site, about: { name: "Test" }, projects: [], tasks: [] }, {});
    setupRails(root);
  }, site);
  const state = (page) => page.evaluate(() => {
    const r = document.querySelector(".pf-rail"), items = [...r.querySelectorAll(":scope > :not([data-rail-copy])")], nav = document.querySelector(".pf-rail-nav");
    const inView = items.filter((i) => { const b = i.getBoundingClientRect(), v = r.getBoundingClientRect(); return b.left >= v.left - 1 && b.right <= v.right + 1; }).length;
    return { role: r.getAttribute("role"), items: items.length, copies: r.querySelectorAll("[data-rail-copy]").length,
      copiesHidden: [...r.querySelectorAll("[data-rail-copy]")].every((c) => c.getAttribute("aria-hidden") === "true"), inView, scroll: Math.round(r.scrollLeft), step: items[1].offsetLeft - items[0].offsetLeft,
      nav: !nav.hidden && getComputedStyle(nav).display !== "none", dots: document.querySelectorAll(".pf-rail-dot").length,
      current: [...document.querySelectorAll(".pf-rail-dot")].findIndex((d) => d.getAttribute("aria-current") === "true"),
      prev: document.querySelector('[data-rail="prev"]').disabled, next: document.querySelector('[data-rail="next"]').disabled,
      width: items[0].getBoundingClientRect().width / r.clientWidth };
  });
  const open = async (width, height, opts = {}) => {
    const page = await browser.newPage({ viewport: { width, height }, reducedMotion: "reduce", ...opts });
    await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
    await page.route(/\/config\.js(\?|$)/, (r) => r.fulfill({ contentType: "application/javascript", body: "window.LOCKEDIN_CONFIG = {};" }));
    await page.goto(BASE + "portfolio.html?demo=1");
    await page.waitForSelector("#pf-root:not([aria-busy])"); // the page has drawn its own demo first
    return page;
  };

  // Laptop, six projects: three in view, arrows and a dot per project; the row loops.
  const page = await open(1080, 900);
  await draw(page, many);
  let s = await state(page);
  assert.equal(s.role, "list");
  assert.deepEqual([s.items, s.copies, s.copiesHidden, s.inView, s.nav, s.dots, s.current, s.prev, s.next], [6, 6, true, 3, true, 6, 0, false, false], "3 in view, copies on each end, arrows always on");
  const current = () => page.evaluate(() => [...document.querySelectorAll(".pf-rail-dot")].findIndex((d) => d.getAttribute("aria-current") === "true"));
  const settled = (i) => page.waitForFunction((i) => [...document.querySelectorAll(".pf-rail-dot")].findIndex((d) => d.getAttribute("aria-current") === "true") === i, i);
  const start = s.scroll;
  await page.click('[data-rail="next"]');
  await settled(1);
  s = await state(page);
  assert.ok(Math.abs(s.scroll - start - s.step) <= 1, `next slides one card: ${s.scroll - start} vs ${s.step}`);
  await page.locator(".pf-rail-dot").last().click();
  await settled(5);
  // Past the last one comes the first again (and the row is back on the real cards).
  await page.click('[data-rail="next"]');
  await settled(0);
  await page.waitForTimeout(400);
  s = await state(page);
  assert.ok(Math.abs(s.scroll - start) <= 1, `back on the first real card: ${s.scroll} vs ${start}`);
  // Before the first one comes the last.
  await page.click('[data-rail="prev"]');
  await settled(5);
  assert.equal(await current(), 5);
  // Three projects all fit: no arrows or dots.
  await draw(page, PORTFOLIO_SITE);
  s = await state(page);
  assert.deepEqual([s.inView, s.nav, s.dots, s.copies], [3, false, 0, 0], "nothing to slide, so no loop");
  await page.close();

  // Phone: one card with the next peeking, swiped (no arrows), dots follow.
  const phone = await open(390, 844, { isMobile: true, hasTouch: true });
  await draw(phone, PORTFOLIO_SITE);
  s = await state(phone);
  assert.ok(s.width > 0.8 && s.width < 0.9, `a card is ~85% wide: ${s.width}`);
  assert.deepEqual([s.inView, s.dots, s.current], [1, 3, 0], "one in view, dots");
  // The card in view sits in the middle of the screen, before and after a swipe.
  const offCentre = (i) => phone.evaluate((i) => { const b = document.querySelectorAll(".pf-rail__item:not([data-rail-copy])")[i].getBoundingClientRect(); return Math.round(b.left + b.width / 2 - innerWidth / 2); }, i);
  assert.ok(Math.abs(await offCentre(0)) <= 1, `first card centred: ${await offCentre(0)}px off`);
  await phone.evaluate(() => document.querySelector(".pf-rail").scrollBy({ left: 200 }));
  await phone.waitForFunction(() => document.querySelectorAll(".pf-rail-dot")[1]?.getAttribute("aria-current") === "true");
  await phone.waitForTimeout(300);
  assert.ok(Math.abs(await offCentre(1)) <= 1, `second card snaps to the centre: ${await offCentre(1)}px off`);
  // Swiping back past the first card shows the last.
  await phone.evaluate(() => document.querySelector(".pf-rail").scrollBy({ left: -200 }));
  await phone.waitForFunction(() => document.querySelectorAll(".pf-rail-dot")[0]?.getAttribute("aria-current") === "true");
  await phone.waitForTimeout(300);
  await phone.evaluate(() => document.querySelector(".pf-rail").scrollBy({ left: -200 }));
  await phone.waitForFunction(() => document.querySelectorAll(".pf-rail-dot")[2]?.getAttribute("aria-current") === "true");
  await phone.waitForTimeout(400);
  assert.ok(Math.abs(await offCentre(2)) <= 1, `the last card, centred: ${await offCentre(2)}px off`);
  await phone.close();
});

test("case studies: edit on the page (tap text, + to add, ✕ to remove, images, settings), save, cancel, new, form", async () => {
  const page = await open("portfolio", { width: 1280, height: 900 });
  await seedPortfolio(page);
  await openAllSections(page);
  const ce = (sel) => page.locator(`#li-ce ${sel}`);
  const previewCase = async (id) => {
    await page.locator('#li-pf-preview [data-home]').first().click().catch(() => {});
    await page.locator(`#li-pf-preview [data-case="${id}"]`).first().click();
    await page.locator("#li-pf-preview .pf-case__title").waitFor();
    return page.locator("#li-pf-preview .pf-case").innerText();
  };

  // Tap a card: the case study opens as the page, with its text editable in place.
  await page.locator('#li-pf-cases [data-case-card="hidgo"]').click();
  await page.waitForSelector("#li-ce");
  assert.equal(await ce('.pf-case [data-k="title"]').innerText(), "Hid-Go Flight Booking App");
  assert.equal(await ce('.pf-case [data-k="title"]').getAttribute("contenteditable"), "true");
  await page.fill('#li-ce .pf-case [data-k="title"]', "Hid-Go, rebooked");
  // Enter at the end of a paragraph starts the next one.
  await ce('[data-k="overview.0"]').click();
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Second overview paragraph.");
  assert.equal(await page.evaluate(() => document.activeElement.dataset.k), "overview.1");
  // + a process step, ✕ a need, + a section with its text.
  await ce('[data-act="item"][data-path="process.steps"]').click();
  await page.keyboard.type("Ship it");
  const needs = await ce('[data-k^="personas.items.0.needs."]').count();
  await ce('[data-act="del"][data-path="personas.items.0.needs.0"]').click();
  assert.equal(await ce('[data-k^="personas.items.0.needs."]').count(), needs - 1);
  await ce('[data-act="section"]').click();
  await page.keyboard.type("Lessons learned");
  await ce('[data-k="extra.0.text.0"]').click();
  await page.keyboard.type("<img src=x onerror=alert(1)> stays text");
  // Pasting brings plain text only.
  await ce('[data-k="subtitle"]').evaluate((el) => {
    el.focus(); document.getSelection().selectAllChildren(el);
    const dt = new DataTransfer(); dt.setData("text/html", "<b>Bold</b>"); dt.setData("text/plain", "Plain subtitle");
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  assert.equal(await ce('[data-k="subtitle"]').innerHTML(), "Plain subtitle");
  // Tap a screenshot to replace it; ✕ removes one.
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  const shots = await ce(".ce-shot").count();
  const chooser = page.waitForEvent("filechooser");
  await ce('[data-act="img"][data-path="shots.0.src"]').click();
  await (await chooser).setFiles({ name: "new.png", mimeType: "image/png", buffer: png });
  await page.waitForFunction(() => /^blob:/.test(document.querySelector('#li-ce [data-path="shots.0.src"] img')?.src || ""));
  await ce('[data-act="del"][data-path="shots.1"]').click();
  assert.equal(await ce(".ce-shot").count(), shots - 1);
  // Settings: what isn't text on the page.
  await ce('[data-act="settings"]').click();
  await page.selectOption("#li-modal [name=status]", "live");
  await page.click("#li-modal button[type=submit]");
  await page.waitForSelector("#li-modal", { state: "detached" });
  await ce('[data-act="save"]').click();
  await page.waitForSelector("#li-ce", { state: "detached" });
  // The hiring manager's view has it all, typed HTML as plain text.
  const text = await previewCase("hidgo");
  assert.match(text, /Hid-Go, rebooked[\s\S]*Plain subtitle[\s\S]*Second overview paragraph[\s\S]*Ship it[\s\S]*Lessons learned[\s\S]*<img src=x onerror=alert\(1\)> stays text/);
  assert.equal(await page.locator("#li-pf-preview .pf-case img[onerror]").count(), 0, "no HTML from typing");
  assert.equal(await page.locator("#li-pf-preview .pf-shots img").count(), shots - 1);

  // Cancel with changes asks first; discarding keeps the saved version.
  await page.locator('#li-pf-cases [data-case-card="hidgo"]').click();
  await page.fill('#li-ce .pf-case [data-k="title"]', "Not saved");
  await ce('[data-act="cancel"]').click();
  await page.waitForSelector("#li-modal");
  await page.click("#li-modal button[type=submit]"); // Discard
  await page.waitForSelector("#li-ce", { state: "detached" });
  assert.match(await previewCase("hidgo"), /Hid-Go, rebooked/);

  // A new case study starts blank; it needs a title; "Edit as a form" keeps what you typed.
  await page.click("#li-pf-case-add");
  await page.waitForSelector("#li-ce");
  assert.equal(await ce('.pf-case [data-k="title"]').innerText(), "");
  await ce('[data-act="save"]').click();
  assert.equal(await page.locator("#li-ce").count(), 1, "not saved without a title");
  await page.fill('#li-ce .pf-case [data-k="title"]', "Banking App");
  await ce('[data-act="item"][data-path="process.steps"]').click();
  await page.keyboard.type("Interviews");
  await ce('[data-act="settings"]').click();
  await page.click("#li-modal [data-case-form]");
  await page.waitForSelector("#li-modal [name=title]");
  assert.equal(await page.inputValue("#li-modal [name=title]"), "Banking App");
  assert.equal(await page.inputValue("#li-modal [name=processSteps]"), "Interviews");
  await page.click("#li-modal button[type=submit]");
  await page.waitForSelector("#li-modal", { state: "detached" });
  await page.waitForFunction(() => [...document.querySelectorAll("#li-pf-cases [data-case-card]")].some((c) => /Banking App/.test(c.textContent)));
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("case studies on the page: the card, comparison table, information architecture and style guide", async () => {
  const page = await open("portfolio", { width: 1280, height: 900 });
  await seedPortfolio(page);
  await openAllSections(page);
  const ce = (sel) => page.locator(`#li-ce ${sel}`);
  await page.locator('#li-pf-cases [data-case-card="hidgo"]').click();
  await page.waitForSelector("#li-ce");

  // The home-page card: tag, title (the same as the page's) and description.
  await page.fill('#li-ce .ce-card [data-k="tag"]', "Flights · UX");
  await page.fill('#li-ce .ce-card [data-k="title"]', "Hid-Go Flights");
  assert.equal(await ce('.pf-case [data-k="title"]').innerText(), "Hid-Go Flights", "one title, shown in both places");
  await page.fill('#li-ce .ce-card [data-k="cardDesc"]', "Book a domestic flight in four steps.");

  // Comparison table: tap a mark to change it, add a row and a column, remove a column.
  const mark = ce('[data-act="mark"][data-path="competitive.rows.0.values.0"]');
  assert.match(await mark.getAttribute("aria-label"), /: yes\./);
  await mark.click();
  assert.match(await ce('[data-act="mark"][data-path="competitive.rows.0.values.0"]').getAttribute("aria-label"), /: partial\./, "yes → partly");
  await ce('[data-act="row"]').click();
  await page.keyboard.type("Works offline");
  await ce('[data-act="col"]').click();
  await page.keyboard.type("Bus app");
  assert.equal(await ce(".ce-compare thead th").count(), 5);
  await ce('[data-act="del"][data-path="competitive.columns.3"]').click(); // Generic OTA app
  assert.equal(await ce(".ce-compare thead th").count(), 4);

  // Information architecture: a section with an item; remove an item.
  await ce('[data-act="iasection"]').click();
  await page.keyboard.type("Help");
  const last = (await ce(".pf-ia__sections > .ce-item").count()) - 1;
  await ce(`[data-act="item"][data-path="ia.sections.${last}.items"]`).click();
  await page.keyboard.type("FAQ");
  await ce('[data-act="del"][data-path="ia.sections.0.items.0"]').click(); // Splash

  // Style guide: a colour typed as hex (the swatch follows), one picked, the button colour.
  await ce('[data-act="color"]').click();
  await page.keyboard.type("Accent");
  const n = (await ce(".ce-swatch").count()) - 1;
  await page.fill(`#li-ce [data-k="style.colors.${n}.hex"]`, "#FF8800");
  assert.equal(await ce(`[data-swatch="${n}"]`).evaluate((e) => getComputedStyle(e).backgroundColor), "rgb(255, 136, 0)");
  await ce('[data-color="style.colors.0.hex"]').evaluate((e) => { e.value = "#112233"; e.dispatchEvent(new Event("change", { bubbles: true })); });
  assert.equal(await ce('[data-k="style.colors.0.hex"]').innerText(), "#112233");
  await page.fill('#li-ce [data-k="style.button"]', "#00AA55");
  assert.equal(await ce("[data-btn-sample]").evaluate((e) => getComputedStyle(e).backgroundColor), "rgb(0, 170, 85)");
  await ce('[data-act="save"]').click();
  await page.waitForSelector("#li-ce", { state: "detached" });

  // What a hiring manager sees.
  const card = page.locator("#li-pf-preview .pf-card", { hasText: "Hid-Go Flights" });
  assert.match(await card.innerText(), /Hid-Go Flights[\s\S]*Flights · UX[\s\S]*Phone[\s\S]*Book a domestic flight in four steps/i);
  await page.locator('#li-pf-preview [data-case="hidgo"]').first().click();
  await page.locator("#li-pf-preview .pf-case__title").waitFor();
  const table = page.locator("#li-pf-preview .pf-compare");
  assert.deepEqual(await table.locator("thead th").allInnerTexts(), ["Feature", "Hid-Go", "Typical airline app", "Bus app"]);
  assert.equal(await table.locator("tbody tr").first().locator("td").nth(1).getAttribute("class"), "partial");
  assert.match(await table.locator("tbody tr").last().innerText(), /Works offline/);
  const ia = await page.locator("#li-pf-preview .pf-ia").innerText();
  assert.match(ia, /Help[\s\S]*FAQ/);
  assert.doesNotMatch(ia, /Splash/);
  const swatches = await page.locator("#li-pf-preview .pf-swatches").innerText();
  assert.match(swatches, /#112233[\s\S]*Accent[\s\S]*#FF8800/);
  assert.match(await page.locator("#li-pf-preview .pf-s-actions .pf-btn--solid").getAttribute("style"), /#00AA55/);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("portfolio: edit the home page on the page (intro, photo, numbers, skills, contact, sections), save, cancel, case studies", async () => {
  const page = await open("portfolio", { width: 1280, height: 900 });
  await seedPortfolio(page);
  const ce = (sel) => page.locator(`#li-ce ${sel}`);
  await page.click("#li-pf-onpage");
  await page.waitForSelector("#li-ce.ce-site");
  assert.equal(await ce('[data-k="hero.name"]').innerText(), "Ayenew Shiferaw");

  // Introduction: text in place, Open to chips, Looking for.
  await page.fill('#li-ce [data-k="hero.role"]', "Senior Product Designer");
  await page.fill('#li-ce [data-k="hero.description"]', "I design calm, fast booking flows.");
  await ce('[data-act="open"][data-path="relocation"]').click();
  assert.equal(await ce('[data-act="open"][data-path="relocation"]').getAttribute("aria-pressed"), "true");
  await page.fill('#li-ce [data-k="hero.roles"]', "Lead UX");
  // The picture: the illustration by default; choose My photo, then tap to replace it.
  assert.equal(await page.locator("#li-ce .pf-s-figure svg.pf-ill").count(), 1);
  await ce('[data-act="picture"][data-path="photo"]').click();
  assert.equal(await ce('[data-act="picture"][data-path="photo"]').getAttribute("aria-pressed"), "true");
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  const chooser = page.waitForEvent("filechooser");
  await ce('[data-act="img"][data-path="portrait"]').click();
  await (await chooser).setFiles({ name: "me.png", mimeType: "image/png", buffer: png });
  await page.waitForFunction(() => /^blob:/.test(document.querySelector('#li-ce [data-path="portrait"] img')?.src || ""));
  // Numbers: edit one, add a fourth (then no more + Number).
  await page.fill('#li-ce [data-k="stats.0.num"]', "4+");
  await ce('[data-act="stat"]').click();
  await page.keyboard.type("12");
  await page.fill('#li-ce [data-k="stats.3.label"]', "Awards");
  assert.equal(await ce('[data-act="stat"]').count(), 0, "up to four numbers");
  // Key skills: remove one, add a group with a skill.
  const skill0 = await ce('[data-k="skills.0.items.0"]').innerText();
  await ce('[data-act="del"][data-path="skills.0.items.0"]').click();
  await ce('[data-act="group"]').click();
  await page.keyboard.type("Languages");
  const g = (await ce(".pf-s-skill").count()) - 1;
  await ce(`[data-act="item"][data-path="skills.${g}.items"]`).click();
  await page.keyboard.type("Amharic");
  // Contact: add one with a link (it shows as a social icon too); hide Milestones.
  await ce('.ce-sec [data-act="contact"]').click();
  await page.keyboard.type("GitHub");
  const ci = (await ce(".pf-cc").count()) - 1;
  await page.fill(`#li-ce [data-k="contact.${ci}.value"]`, "Ayenew-Tadesse");
  await page.fill(`#li-ce [data-k="contact.${ci}.href"]`, "https://github.com/Ayenew-Tadesse");
  await ce('[data-act="toggle"][data-path="milestones"]').click();
  assert.equal(await ce('[data-act="toggle"][data-path="milestones"]').getAttribute("aria-pressed"), "false");
  // Settings: the resume link.
  await ce('[data-act="settings"]').click();
  await page.fill("#li-modal [name=resume]", "https://example.com/cv.pdf");
  await page.click("#li-modal button[type=submit]");
  await page.waitForSelector("#li-modal", { state: "detached" });
  await ce('[data-act="save"]').click();
  await page.waitForSelector("#li-ce", { state: "detached" });

  // What a hiring manager sees.
  await page.waitForFunction(() => /Senior Product Designer/.test(document.querySelector("#li-pf-preview")?.textContent || ""));
  const pv = page.locator("#li-pf-preview");
  const text = await pv.innerText();
  assert.match(text, /Senior Product Designer[\s\S]*I design calm, fast booking flows\.[\s\S]*Open to relocation[\s\S]*Looking for: Lead UX/i);
  assert.match(text, /4\+[\s\S]*12[\s\S]*Awards/);
  assert.match(text, /Languages[\s\S]*Amharic/);
  assert.ok(!text.includes(skill0), "the removed skill is gone");
  assert.equal(await pv.locator('.pf-cc[data-icon="github"]').getAttribute("href"), "https://github.com/Ayenew-Tadesse");
  assert.equal(await pv.locator('.pf-socials .pf-social[aria-label="GitHub"]').count(), 1, "web links show as social icons");
  assert.equal(await pv.locator("#pf-milestones").count(), 0, "hidden section");
  assert.match(await pv.locator(".pf-s-portrait").getAttribute("src"), /^blob:/);
  assert.equal(await pv.locator(".pf-resume-btn").getAttribute("href"), "https://example.com/cv.pdf");
  // The form shows the saved values too.
  assert.equal(await page.inputValue("#li-pf-form [name=role]"), "Senior Product Designer");

  // Cancel with changes asks; discarding keeps what was saved.
  await page.click("#li-pf-onpage");
  await page.fill('#li-ce [data-k="hero.role"]', "Not saved");
  await ce('[data-act="cancel"]').click();
  await page.click("#li-modal button[type=submit]"); // Discard
  await page.waitForSelector("#li-ce", { state: "detached" });
  assert.equal(await page.inputValue("#li-pf-form [name=role]"), "Senior Product Designer");

  // A case-study card opens the case-study editor; cancelling it comes back here.
  await page.click("#li-pf-onpage");
  await ce('[data-act="case"][data-path="hidgo"]').click();
  await page.waitForSelector("#li-ce:not(.ce-site)");
  assert.equal(await ce('.pf-case [data-k="title"]').innerText(), "Hid-Go Flight Booking App");
  await ce('[data-act="cancel"]').click();
  await page.waitForSelector("#li-ce.ce-site");
  await ce('[data-act="cancel"]').click();
  await page.waitForSelector("#li-ce", { state: "detached" });
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("menu: Case studies dropdown opens each one to view (Preview) and edit; saving updates the portfolio", async () => {
  const page = await open("portfolio", { width: 1280, height: 900 });
  await seedPortfolio(page);
  const ce = (sel) => page.locator(`#li-ce ${sel}`);
  const menuCases = async () => {
    const btn = (await page.locator("#li-menu-btn").isVisible()) ? "#li-menu-btn" : (await page.locator("#li-menu-btn-desk").isVisible()) ? "#li-menu-btn-desk" : null;
    if (btn) await page.click(btn);
    else await page.evaluate(async () => (await import(new URL("app/ui/menu.js", location.href).href)).openMenu()); // a page without the tab row
    await page.waitForSelector("#li-menu:not([hidden])");
    if (await page.locator("#li-menu-cases[hidden]").count()) await page.click("#li-menu [data-cases-toggle]");
    return page.locator("#li-menu .li-menu-case").allInnerTexts();
  };
  // The dropdown lists every case study (Live / In progress) and + New.
  const items = await menuCases();
  assert.deepEqual(items.map((t) => t.replace(/\s+/g, " ").trim()), ["Hid-Go Flight Booking App Live", "Guxo Bus Booking App Live", "Modern Hotel Booking App In progress", "+ New case study"]);
  assert.equal(await page.getAttribute("#li-menu [data-cases-toggle]", "aria-expanded"), "true");

  // Tap one: it opens on the page. Preview shows it clean (nothing editable); Edit goes back.
  await page.click('#li-menu [data-case-open="guxo"]');
  await page.waitForSelector("#li-ce");
  assert.equal(await page.locator("#li-menu").isHidden(), true);
  await ce('[data-act="preview"]').click();
  assert.equal(await ce('.pf-case [data-k="title"]').getAttribute("contenteditable"), "false");
  assert.equal(await ce(".ce-add").first().isVisible(), false, "no + buttons in Preview");
  assert.equal(await ce(".ce-del").first().isVisible(), false, "no ✕ in Preview");
  await ce('[data-act="preview"]').click();
  assert.equal(await ce('[data-act="preview"]').innerText(), "Preview");
  await page.fill('#li-ce .pf-case [data-k="title"]', "Guxo Bus, from the menu");
  await ce('[data-act="save"]').click();
  await page.waitForSelector("#li-ce", { state: "detached" });
  // Linked: the Portfolio page (open behind) and its hiring-manager preview show it at once.
  await page.waitForFunction(() => [...document.querySelectorAll("#li-pf-cases [data-case-card]")].some((c) => /Guxo Bus, from the menu/.test(c.textContent)));
  await page.locator('#li-pf-preview [data-case="guxo"]').first().click();
  assert.equal(await page.locator("#li-pf-preview .pf-case__title").innerText(), "Guxo Bus, from the menu");

  // From another page: + New case study, saved, shows in the menu and on the portfolio.
  await page.evaluate(() => { location.hash = "#/"; });
  await page.waitForSelector("#li-nav .li-nav-link");
  const before = await menuCases();
  assert.ok(before.some((t) => /Guxo Bus, from the menu/.test(t)), "the dropdown has the new title");
  await page.click('#li-menu [data-case-open=""]');
  await page.waitForSelector("#li-ce");
  await page.fill('#li-ce .pf-case [data-k="title"]', "Menu-made case study");
  await ce('[data-act="save"]').click();
  await page.waitForSelector("#li-ce", { state: "detached" });
  const after = await menuCases();
  assert.ok(after.some((t) => /Menu-made case study/.test(t)));
  await page.keyboard.press("Escape");
  await page.evaluate(() => { location.hash = "#/portfolio"; });
  await pfEdit(page);
  await page.waitForFunction(() => [...document.querySelectorAll("#li-pf-cases [data-case-card]")].some((c) => /Menu-made case study/.test(c.textContent)));
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("import a project file: project, milestones, tasks and case study, never twice", async () => {
  const page = await open("projects");
  const file = new URL("../../docs/project-files/ethio-school-platform.json", import.meta.url).pathname;
  await page.click("#li-project-import");
  await page.setInputFiles("[data-pack-file]", file);
  const preview = page.locator("[data-pack-preview]");
  await preview.getByText("This will add:").waitFor();
  const text = await preview.innerText();
  assert.match(text, /Project Ethio School Platform with 7 checklist items/);
  assert.match(text, /7 milestones with 32 tasks/);
  assert.match(text, /Case study Ethio School Platform with 7 auto-updating pictures, on your portfolio/);
  await page.click('#li-modal button[type="submit"]');
  await page.waitForSelector("#li-modal", { state: "detached" });
  await page.locator('[data-project] .li-project-row-name', { hasText: "Ethio School Platform" }).waitFor();

  // Milestones and their tasks are in; the finished ones count as done.
  const counts = await page.evaluate(async () => {
    const { state } = await import(new URL("app/state.js", location.href).href);
    const ms = state.milestones.filter((m) => m.title.startsWith("ESP "));
    const c = (state.settings.preferences?.portfolio?.site?.cases || []).find((x) => x.id === "ethio-school-platform");
    return { ms: ms.length, done: ms.filter((m) => m.status === "completed").length,
      tasks: state.tasks.filter((t) => ms.some((m) => m.id === t.milestone_id)).length,
      caseTitle: c?.title, flow: c?.flow?.steps?.length, dataLeft: JSON.stringify(c || {}).includes("data:image") };
  });
  assert.deepEqual(counts, { ms: 7, done: 4, tasks: 32, caseTitle: "Ethio School Platform", flow: 4, dataLeft: false });

  // A second import adds nothing.
  await page.click("#li-project-import");
  await page.setInputFiles("[data-pack-file]", file);
  await preview.getByText("Everything in this file is already in your dashboard.").waitFor();

  // …unless you choose to replace the case study: it keeps its place, nothing else is added.
  await preview.getByLabel('Replace my "Ethio School Platform" case study with the one in this file').check();
  await page.evaluate(async () => {
    const { state } = await import(new URL("app/state.js", location.href).href);
    const prefs = state.settings.preferences;
    prefs.portfolio.site.cases.find((x) => x.id === "ethio-school-platform").subtitle = "an older version";
  });
  await page.click('#li-modal button[type="submit"]');
  await page.waitForSelector("#li-modal", { state: "detached" });
  const after = await page.evaluate(async () => {
    const { state } = await import(new URL("app/state.js", location.href).href);
    const cases = state.settings.preferences.portfolio.site.cases;
    const c = cases.find((x) => x.id === "ethio-school-platform");
    return { n: cases.filter((x) => x.title === "Ethio School Platform").length, older: c.subtitle === "an older version",
      ms: state.milestones.filter((m) => m.title.startsWith("ESP ")).length, device: c.device, live: c.liveUrl };
  });
  assert.deepEqual(after, { n: 1, older: false, ms: 7, device: "both", live: "https://ethio-school-platform.vercel.app/login" });

  // A phone and computer app: phone screenshots on the case study; the card's laptop shows the computer picture, its phone the phone one.
  await page.evaluate(async () => (await import(new URL("app/views/portfolio-site.js", location.href).href)).openCaseStudy("ethio-school-platform"));
  await page.waitForSelector("#li-ce .ce-card .pf-card__both");
  assert.equal(await page.locator("#li-ce .pf-shots--wide, #li-ce .pf-flow--wide").count(), 0, "phone screenshots, not wide");
  assert.equal(await page.locator("#li-ce .pf-flow li").count(), 4);
  const pictures = await page.locator("#li-ce .pf-shots img, #li-ce .pf-flow img").evaluateAll((els) => els.map((e) => e.getAttribute("src")));
  assert.equal(pictures.length, 7);
  assert.ok(pictures.every((src) => src.includes("/screenshots/phone/")), "every case study picture is a phone screenshot");
  assert.match(await page.locator("#li-ce .ce-card .pf-laptop img").getAttribute("src"), /\/screenshots\/computer\/landing\.jpg$/);
  assert.match(await page.locator("#li-ce .ce-card .pf-card__both > .pf-mini-phone img").getAttribute("src"), /\/screenshots\/phone\/admin-dashboard\.jpg$/);

  // The phone preview also shows a tablet: a landscape 1180 × 820 screen.
  await page.keyboard.press("Escape");
  const tab = await page.evaluate(async () => {
    const { openPhone, closePhone } = await import(new URL("app/portfolio/phone.js", location.href).href);
    openPhone("about:blank", "Ethio School Platform", null, "tablet");
    const scr = document.querySelector(".pf-phone--tablet .pf-phone__screen");
    const out = { tablet: !!scr, size: scr && `${scr.style.width} × ${scr.style.height}`, island: getComputedStyle(document.querySelector(".pf-phone__island")).display !== "none" };
    closePhone();
    return out;
  });
  assert.deepEqual(tab, { tablet: true, size: "1180px × 820px", island: false });
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("import the Awaa Braids project file: project, milestones and a live case study with phone screens", async () => {
  const page = await open("projects", { width: 1280, height: 900 });
  await seedPortfolio(page);
  await page.evaluate(() => { location.hash = "#/projects"; });
  await page.click("#li-project-import");
  await page.setInputFiles("[data-pack-file]", new URL("../../docs/project-files/awaa-braids.json", import.meta.url).pathname);
  const preview = page.locator("[data-pack-preview]");
  await preview.getByText("This will add:").waitFor();
  assert.match(await preview.innerText(), /Project Awaa Braids with 7 checklist items/);
  assert.match(await preview.innerText(), /7 milestones with 39 tasks/);
  assert.match(await preview.innerText(), /Case study Awaa Braids with 14 auto-updating pictures/);
  await page.click('#li-modal button[type="submit"]');
  await page.waitForSelector("#li-modal", { state: "detached" });
  await page.locator("[data-project] .li-project-row-name", { hasText: "Awaa Braids" }).waitFor();
  const c = await page.evaluate(async () => {
    const { state } = await import(new URL("app/state.js", location.href).href);
    const x = state.settings.preferences.portfolio.site.cases.find((y) => y.id === "awaa-braids");
    const ms = state.milestones.filter((m) => m.title.startsWith("AWB "));
    return { status: x.status, device: x.device, project: x.project, button: x.style.button, flow: x.flow.steps.length, ms: ms.length, done: ms.filter((m) => m.status === "completed").length };
  });
  assert.deepEqual(c, { status: "live", device: "phone", project: "Awaa Braids", button: "#6d2e5b", flow: 7, ms: 7, done: 6 });
  // On the portfolio: three phones with the app's screens, Try the app and the case study, and no status.
  await page.evaluate(() => { location.hash = "#/portfolio"; });
  const card = page.locator("#li-pf-preview .pf-rail__item:not([data-rail-copy]) .pf-card", { hasText: "Awaa Braids" });
  await card.waitFor();
  assert.deepEqual(await card.locator(".pf-mini-phone img").evaluateAll((els) => els.map((e) => e.getAttribute("src").split("/").pop())), ["customer-home.jpg", "book-3-time.jpg", "admin-today.jpg"]);
  assert.match(await card.innerText(), /Phone/);
  assert.match(await card.innerText(), /Try the app/);
  assert.match(await card.innerText(), /View case study/);
  assert.doesNotMatch(await card.innerText(), /In progress/);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("import: a file that isn't a project file is refused before anything is saved", async () => {
  const page = await open("settings");
  await page.click("#li-import-pack");
  await page.setInputFiles("[data-pack-file]", { name: "notes.json", mimeType: "application/json", buffer: Buffer.from('{"hello":1}') });
  await page.locator("[data-pack-preview]").getByText("This file isn't a Locked-in project file.").waitFor();
  await page.click('#li-modal button[type="submit"]');
  await page.locator("#li-modal .li-form-error").getByText("Choose a project file first.").waitFor();
  await page.close();
});

test("tablet case study: screenshots in a line with a slider; Try the app switches between tablet and phone", async () => {
  const page = await open("projects", { width: 1280, height: 800 });
  await page.route("https://ethio-school-platform.vercel.app/**", (r) => r.fulfill({ contentType: "text/html", body: "<!doctype html><title>School</title><h1>School app</h1><input id='x'>" }));
  await page.click("#li-project-import");
  await page.setInputFiles("[data-pack-file]", new URL("../../docs/project-files/ethio-school-platform.json", import.meta.url).pathname);
  await page.locator("[data-pack-preview]").getByText("This will add:").waitFor();
  await page.click('#li-modal button[type="submit"]');
  await page.waitForSelector("#li-modal", { state: "detached" });
  // Shown as a tablet app.
  await page.evaluate(async () => {
    const { saveSite, currentSite, portfolioChanged } = await import(new URL("app/views/portfolio-site.js", location.href).href);
    const site = currentSite();
    site.cases.find((c) => c.id === "ethio-school-platform").device = "tablet";
    await saveSite(site);
    portfolioChanged();
  });
  await page.goto(page.url().replace(/#.*$/, "#/portfolio"));
  await page.locator('#li-pf-preview [data-case="ethio-school-platform"]').first().click();
  const slider = page.locator("#li-pf-preview [data-slider]");
  await slider.waitFor();
  assert.equal(await slider.locator(".pf-slider__item .pf-tablet").count(), 3, "three tablets in a line");
  assert.equal(await slider.locator(".pf-slider__btn--prev").isDisabled(), true, "at the start: no back arrow");
  await slider.locator(".pf-slider__btn--next").click();
  await page.waitForFunction(() => document.querySelector("#li-pf-preview [data-slide-to='1']").hasAttribute("aria-current"));
  await slider.locator("[data-slide-to='2']").click();
  await page.waitForFunction(() => document.querySelector("#li-pf-preview .pf-slider__btn--next").disabled);

  // Try the app: opens on a tablet; switching to the phone keeps the app (no reload).
  await page.locator("#li-pf-preview .pf-case a[data-try]").click();
  await page.waitForSelector(".pf-phone--tablet");
  const app = page.frameLocator(".pf-phone-overlay iframe");
  await app.locator("#x").fill("kept");
  await page.click(".pf-device-switch [data-device=phone]");
  await page.waitForFunction(() => !document.querySelector(".pf-phone--tablet"));
  const screen = await page.locator(".pf-phone__screen").evaluate((el) => `${el.style.width} × ${el.style.height}`);
  assert.equal(screen, "390px × 844px");
  assert.equal(await app.locator("#x").inputValue(), "kept", "the app wasn't reloaded");
  assert.equal(await page.locator(".pf-device-switch [data-device=phone]").getAttribute("aria-pressed"), "true");
  await page.click(".pf-device-switch [data-device=tablet]");
  await page.waitForSelector(".pf-phone--tablet");
  await page.keyboard.press("Escape");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("projects: case study, milestones and tasks follow the project (rename, link, delete)", async () => {
  const page = await open("projects", { width: 1280, height: 900 });
  await page.click("#li-project-import");
  await page.setInputFiles("[data-pack-file]", new URL("../../docs/project-files/ethio-school-platform.json", import.meta.url).pathname);
  await page.locator("[data-pack-preview]").getByText("This will add:").waitFor();
  await page.click('#li-modal button[type="submit"]');
  await page.waitForSelector("#li-modal", { state: "detached" });
  const row = page.locator("[data-project]", { hasText: "Ethio School Platform" });
  await row.locator("[data-open-case]").waitFor();
  assert.match(await row.locator(".li-project-links").innerText(), /7 milestones · 32 tasks/);

  // Rename it and move its web app: everything linked follows.
  await row.locator("[data-edit]").click();
  await page.fill("#li-modal [name=name]", "Ethio School");
  await page.fill("#li-modal [name=link_web]", "https://school.example.com");
  await page.click("#li-modal button[type=submit]");
  await page.waitForSelector("#li-modal", { state: "detached" });
  await page.getByText("Project saved · 1 case study, 7 milestones and 32 tasks updated").waitFor();
  const after = await page.evaluate(async () => {
    const { state } = await import(new URL("app/state.js", location.href).href);
    const c = state.settings.preferences.portfolio.site.cases.find((x) => x.id === "ethio-school-platform");
    return { project: c.project, live: c.liveUrl, ms: state.milestones.filter((m) => m.category === "Ethio School").length,
      tasks: state.tasks.filter((t) => t.category === "Ethio School").length };
  });
  assert.deepEqual(after, { project: "Ethio School", live: "https://school.example.com/login", ms: 7, tasks: 32 });
  await page.locator("[data-project]", { hasText: "Ethio School" }).locator("[data-open-case]").waitFor();

  // Delete it: the case study stays on the portfolio, unlinked.
  await page.locator("[data-project]", { hasText: "Ethio School" }).locator("[data-delete]").click();
  await page.locator("#li-modal button[type=submit], #li-modal [data-confirm]").first().click();
  await page.getByText("Ethio School deleted · 1 case study unlinked").waitFor();
  const left = await page.evaluate(async () => {
    const { state } = await import(new URL("app/state.js", location.href).href);
    const c = state.settings.preferences.portfolio.site.cases.find((x) => x.id === "ethio-school-platform");
    return { kept: !!c, project: c?.project };
  });
  assert.deepEqual(left, { kept: true, project: "" });
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("projects: one order for the Projects page, case studies and portfolio (both ways)", async () => {
  const page = await open("projects", { width: 1280, height: 900 });
  await seedPortfolio(page); // leaves you on the Portfolio page
  await page.evaluate(() => { location.hash = "#/projects"; });
  await page.click("#li-project-import");
  await page.setInputFiles("[data-pack-file]", new URL("../../docs/project-files/ethio-school-platform.json", import.meta.url).pathname);
  await page.locator("[data-pack-preview]").getByText("This will add:").waitFor();
  await page.click('#li-modal button[type="submit"]');
  await page.waitForSelector("#li-modal", { state: "detached" });
  const orders = () => page.evaluate(async () => {
    const { state } = await import(new URL("app/state.js", location.href).href);
    return { projects: state.projects.map((p) => p.name).join(), cases: state.settings.preferences.portfolio.site.cases.map((c) => c.id).join() };
  });
  const names = () => page.locator(".li-project-list .li-project-row-name").allInnerTexts();
  assert.deepEqual(await names(), ["Guxo Flights", "Guxo", "Gexi", "Ethio School Platform"]);
  assert.deepEqual(await page.locator(".li-project-list .li-project-place").allInnerTexts(), ["1", "2", "3", "4"]);
  const esp = () => page.locator("[data-project]", { hasText: "Ethio School Platform" });

  // To the top: its case study moves ahead of Guxo's; the unlinked ones stay where they are.
  await esp().locator('[title="Move to the top"]').click();
  await page.getByText("Order saved · case studies follow").waitFor();
  assert.deepEqual(await orders(), { projects: "Ethio School Platform,Guxo Flights,Guxo,Gexi", cases: "hidgo,ethio-school-platform,hotel,guxo" });
  assert.equal(await esp().locator('[title="Move to the top"]').isDisabled(), true);
  // To the bottom: it goes back behind Guxo's.
  await esp().locator('[title="Move to the bottom"]').click();
  await page.waitForFunction(() => document.querySelector(".li-project-list > li:last-child .li-project-row-name")?.textContent === "Ethio School Platform");
  await page.waitForFunction(async () => {
    const { state } = await import(new URL("app/state.js", location.href).href);
    return state.settings.preferences.portfolio.site.cases.map((c) => c.id).join() === "hidgo,guxo,hotel,ethio-school-platform";
  });

  // The other way: drag its case study to the front on the Portfolio page; the projects follow.
  await page.evaluate(() => { location.hash = "#/portfolio"; });
  await pfEdit(page);
  await page.waitForSelector("#li-pf-cases [data-case-card]", { state: "attached" });
  await openAllSections(page);
  await page.locator("#li-pf-cases").scrollIntoViewIfNeeded();
  const from = await page.locator('#li-pf-cases [data-case-card="ethio-school-platform"]').boundingBox();
  const to = await page.locator('#li-pf-cases [data-case-card="hidgo"]').boundingBox();
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2 + 20, from.y + from.height / 2, { steps: 3 });
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 8 });
  await page.mouse.up();
  await page.getByText("Order saved · projects reordered to match").waitFor();
  assert.deepEqual(await orders(), { projects: "Guxo Flights,Ethio School Platform,Gexi,Guxo", cases: "ethio-school-platform,guxo,hotel,hidgo" });
  // The portfolio's Featured projects show the same order.
  assert.deepEqual((await page.locator("#li-pf-preview .pf-rail__item:not([data-rail-copy]) .pf-card h3").allInnerTexts()).slice(0, 2), ["Ethio School Platform", "Guxo Bus Booking App"]);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("portfolio cards: title, type of app, devices, then two lines of description at most (public page)", async () => {
  const site = structuredClone(PORTFOLIO_SITE);
  site.cases[0] = { ...site.cases[0], device: "both", cardDesc: "A long description. ".repeat(20).trim(), style: { ...site.cases[0].style, button: "#0f6b4c" } };
  site.cases[1] = { ...site.cases[1], device: "tablet", cardDesc: "Short.", style: { ...site.cases[1].style, button: "" } };
  for (const width of [1280, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
    await page.route(/\/config\.js(\?|$)/, (r) => r.fulfill({ contentType: "application/javascript", body: "window.LOCKEDIN_CONFIG = {};" }));
    await page.goto(BASE + "portfolio.html?demo=1");
    await page.waitForSelector("#pf-root:not([aria-busy])");
    const cards = await page.evaluate(async (site) => {
      const { renderPortfolio } = await import(new URL("app/portfolio/render.js", location.href).href);
      const root = document.getElementById("pf-root");
      root.innerHTML = renderPortfolio({ site, about: { name: "Test" }, projects: [], tasks: [] }, {});
      return [...document.querySelectorAll(".pf-rail__item:not([data-rail-copy]) .pf-card")].slice(0, 3).map((card) => {
        const body = card.querySelector(".pf-card__body"), desc = card.querySelector(".pf-card__desc");
        const line = parseFloat(getComputedStyle(desc).lineHeight) || parseFloat(getComputedStyle(desc).fontSize) * 1.5;
        return { order: [...body.children].map((e) => e.className || e.tagName.toLowerCase()).filter((x) => x !== "pf-card__cta"),
          devices: card.querySelector(".pf-card__devices").textContent, lines: Math.round(desc.getBoundingClientRect().height / line), cut: desc.scrollHeight > desc.clientHeight + 1,
          below: card.querySelector(".pf-card__thumb").getBoundingClientRect().bottom <= card.querySelector("h3").getBoundingClientRect().top };
      });
    }, site);
    // Behind the screens: a gradient of the app's main button colour (full strength to 10%); without one, of the page's main button colour.
    const tints = await page.evaluate(() => {
      const bg = (el) => getComputedStyle(el).backgroundImage;
      const probe = (c) => { const d = document.createElement("div"); d.style.background = `linear-gradient(135deg, ${c}, color-mix(in srgb, ${c} 10%, transparent))`; document.querySelector(".pf").append(d); const v = bg(d); d.remove(); return v; };
      const thumbs = [...document.querySelectorAll(".pf-rail__item:not([data-rail-copy]) .pf-card__thumb")];
      const accent = getComputedStyle(document.querySelector(".pf-btn--solid")).backgroundColor;
      return { app: bg(thumbs[0]) === probe("#0f6b4c"), page: bg(thumbs[1]) === probe(accent), sample: bg(thumbs[0]) };
    });
    assert.deepEqual({ app: tints.app, page: tints.page }, { app: true, page: true }, tints.sample);
    const order = ["h3", "pf-card__tag", "pf-card__devices", "pf-card__desc"];
    assert.deepEqual(cards[0], { order, devices: "Phone and computer", lines: 2, cut: true, below: true }, `long description, ${width}px`);
    assert.deepEqual(cards[1], { order, devices: "Tablet", lines: 1, cut: false, below: true }, `short description, ${width}px`);
    assert.equal(cards[2].devices, "Phone");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await page.close();
  }
});

test("portfolio cards: phone apps show three phones, tablet apps their tablet, none the name", async () => {
  const page = await open("portfolio", { width: 1280, height: 900 });
  await seedPortfolio(page);
  const preview = page.locator("#li-pf-preview");
  await preview.locator(".pf-card").first().waitFor();
  const thumbs = () => preview.locator(".pf-card__thumb").evaluateAll((els) => els.map((t) => ({
    phones: t.querySelectorAll(".pf-mini-phone img").length, tablet: t.querySelectorAll(".pf-tablet img").length, word: t.classList.contains("has-img") ? "" : t.textContent.trim(),
  })));
  assert.deepEqual(await thumbs(), [{ phones: 3, tablet: 0, word: "" }, { phones: 3, tablet: 0, word: "" }, { phones: 0, tablet: 0, word: "" }]);
  // A project without pictures yet still gets its phones, with placeholder screens.
  assert.equal(await preview.locator(".pf-card").nth(2).locator(".pf-mini-phone .pf-screen-ph").count(), 3);
  assert.match(await preview.locator(".pf-card").nth(2).locator(".pf-card__thumb").innerText(), /Screens coming soon/);
  // Each phone has a status bar above the screenshot (nothing under the island), and no bar below it.
  const first = preview.locator(".pf-card").first().locator(".pf-mini-phone").first();
  const [bar, shot] = await Promise.all([".pf-mini-phone__status", "img"].map((q) => first.locator(q).boundingBox()));
  assert.ok(bar.y + bar.height <= shot.y + 0.5, "the screenshot starts below the status bar");
  assert.equal(await first.locator(".pf-mini-phone__home").count(), 0);
  // The first screenshot sits in front, in the middle.
  const mid = await preview.locator(".pf-card").first().locator(".pf-mini-phone").evaluateAll((els) => els.map((e) => ({ order: getComputedStyle(e).order, z: getComputedStyle(e).zIndex })));
  assert.deepEqual(mid[0], { order: "2", z: "2" });
  // A tablet app: its first screenshot in a tablet frame; with one screenshot, one phone.
  await page.evaluate(async () => {
    const { saveSite, currentSite, portfolioChanged } = await import(new URL("app/views/portfolio-site.js", location.href).href);
    const site = currentSite();
    site.cases[0] = { ...site.cases[0], device: "tablet" };
    site.cases[1] = { ...site.cases[1], shots: site.cases[1].shots.slice(0, 1) };
    await saveSite(site);
    portfolioChanged();
  });
  await page.waitForFunction(() => document.querySelectorAll("#li-pf-preview .pf-card .pf-tablet").length === 1);
  assert.deepEqual((await thumbs()).slice(0, 2), [{ phones: 0, tablet: 1, word: "" }, { phones: 1, tablet: 0, word: "" }]);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("portfolio: an illustration beside your intro by default; your photo or nothing when you choose", async () => {
  const page = await open("portfolio", { width: 1280, height: 900 });
  await seedPortfolio(page);
  const preview = page.locator("#li-pf-preview");
  await preview.locator(".pf-s-hero").waitFor();
  assert.equal(await preview.locator(".pf-s-figure svg.pf-ill").count(), 1, "the illustration by default");
  assert.equal(await preview.locator(".pf-s-figure img").count(), 0, "not the photo");
  assert.match(await preview.locator(".pf-ill").getAttribute("aria-label"), /Illustration/);
  assert.ok((await preview.locator(".pf-s-figure .pf-social").count()) > 0, "social icons stay under the picture");
  // The form: My photo shows the photo; No picture shows none.
  await openAllSections(page);
  await page.selectOption("#li-pf-form [name=picture]", "photo");
  await page.waitForFunction(() => document.querySelector("#li-pf-preview .pf-s-figure img.pf-s-portrait"));
  await page.selectOption("#li-pf-form [name=picture]", "none");
  await page.waitForFunction(() => !document.querySelector("#li-pf-preview .pf-s-figure"));
  await page.selectOption("#li-pf-form [name=picture]", "illustration");
  await page.waitForFunction(() => document.querySelector("#li-pf-preview .pf-s-figure svg.pf-ill"));
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("case study editor: choose each card screen (a screenshot, an address, an upload) or leave it a placeholder", async () => {
  const page = await open("portfolio", { width: 1280, height: 900 });
  await seedPortfolio(page);
  await page.evaluate(async () => (await import(new URL("app/views/portfolio-site.js", location.href).href)).openCaseStudy("hotel"));
  const card = page.locator("#li-ce .ce-card");
  await card.waitFor();
  assert.equal(await card.locator(".pf-screen-ph").count(), 3, "placeholders until you choose");
  // The front screen: the page editor has no screenshots for this one, so paste an address.
  await card.locator('[data-slot="0"]').click();
  await page.fill("#li-modal [name=url]", "http://not-secure.example/a.png");
  await page.click("#li-modal button[type=submit]");
  assert.match(await page.locator("#li-modal .li-form-error").innerText(), /https/);
  await page.fill("#li-modal [name=url]", "https://raw.githubusercontent.com/example/app/screenshots/phone/home.jpg");
  await page.click("#li-modal button[type=submit]");
  await page.waitForSelector("#li-modal", { state: "detached" });
  // The left screen: an upload (Enter opens it too).
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  await card.locator('[data-slot="1"]').focus();
  await page.keyboard.press("Enter");
  await page.setInputFiles("#li-modal [data-pick-file]", { name: "left.png", mimeType: "image/png", buffer: png });
  await page.waitForSelector("#li-modal", { state: "detached" });
  const srcs = () => card.locator(".pf-mini-phone").evaluateAll((els) => els.map((e) => e.querySelector("img")?.getAttribute("src") || "placeholder"));
  const s1 = await srcs();
  assert.equal(s1[0], "https://raw.githubusercontent.com/example/app/screenshots/phone/home.jpg");
  assert.match(s1[1], /^blob:/);
  assert.equal(s1[2], "placeholder");
  assert.deepEqual(await page.locator("#li-ce .ce-cardslots .ce-chiptoggle.on").allInnerTexts(), ["Front (middle)", "Left"]);
  // Leave the front one empty again: it's a placeholder.
  await page.locator('#li-ce .ce-cardslots [data-path="0"]').click();
  await page.click("#li-modal [data-pick-clear]");
  await page.waitForSelector("#li-modal", { state: "detached" });
  assert.equal((await srcs())[0], "placeholder");
  // Save: the portfolio's card shows the same screens.
  await page.click('#li-ce [data-act="save"]');
  await page.waitForSelector("#li-ce", { state: "detached" });
  const saved = await page.evaluate(async () => {
    const { state } = await import(new URL("app/state.js", location.href).href);
    return state.settings.preferences.portfolio.site.cases.find((c) => c.id === "hotel").cardShots;
  });
  assert.equal(saved.length, 3);
  assert.equal(saved[0], "");
  assert.match(saved[1], /^blob:/);
  const hotel = page.locator("#li-pf-preview .pf-card").nth(2);
  await page.waitForFunction(() => document.querySelectorAll("#li-pf-preview .pf-card")[2]?.querySelectorAll(".pf-mini-phone img").length === 1);
  assert.equal(await hotel.locator(".pf-mini-phone .pf-screen-ph").count(), 2);
  // A project with screenshots: pick one of them for the right screen; the others become placeholders until chosen.
  await page.evaluate(async () => (await import(new URL("app/views/portfolio-site.js", location.href).href)).openCaseStudy("guxo"));
  await card.waitFor();
  const third = await page.locator("#li-ce .pf-shots .ce-shot img").nth(2).getAttribute("src");
  await card.locator('[data-slot="2"]').click();
  await page.locator("#li-modal .ce-pick__shot").nth(2).click();
  await page.waitForSelector("#li-modal", { state: "detached" });
  assert.deepEqual(await srcs(), ["placeholder", "placeholder", third]);
  await page.click('#li-ce [data-act="cancel"]');
  await page.click("#li-modal button[type=submit]"); // discard
  await page.waitForSelector("#li-ce", { state: "detached" });
  // A tablet project without pictures: one tablet with a placeholder screen.
  await page.evaluate(async () => {
    const { saveSite, currentSite, portfolioChanged } = await import(new URL("app/views/portfolio-site.js", location.href).href);
    const site = currentSite();
    site.cases[2] = { ...site.cases[2], device: "tablet", cardShots: undefined };
    await saveSite(site);
    portfolioChanged();
  });
  await page.waitForFunction(() => document.querySelectorAll("#li-pf-preview .pf-card")[2]?.querySelector(".pf-tablet .pf-screen-ph"));
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("projects: a new project gets its case study, in progress, in the project's place", async () => {
  const page = await open("projects", { width: 1280, height: 900 });
  await seedPortfolio(page);
  await page.evaluate(() => { location.hash = "#/projects"; });
  await page.click("#li-project-add");
  await page.fill("#li-modal [name=name]", "Gexi Wallet");
  await page.fill("#li-modal [name=category]", "Mobile app · payments");
  await page.fill("#li-modal [name=description]", "Pay and get paid inside Gexi.");
  await page.fill("#li-modal [name=link_web]", "https://gexi.example/wallet");
  await page.fill("#li-modal [name=facts]", "Telebirr first\nWorks offline");
  await page.click("#li-modal button[type=submit]");
  await page.getByText("Project added · case study created").waitFor();
  const c = await page.evaluate(async () => {
    const { state } = await import(new URL("app/state.js", location.href).href);
    const cases = state.settings.preferences.portfolio.site.cases;
    const x = cases.find((y) => y.project === "Gexi Wallet");
    return x && { title: x.title, status: x.status, tag: x.tag, cardDesc: x.cardDesc, liveUrl: x.liveUrl, overview: x.overview, last: cases.at(-1).id === x.id };
  });
  assert.deepEqual(c, { title: "Gexi Wallet", status: "progress", tag: "Mobile app · payments", cardDesc: "Pay and get paid inside Gexi.",
    liveUrl: "https://gexi.example/wallet", overview: "Key facts:\n\nTelebirr first\n\nWorks offline", last: true });
  // On the Projects page it's linked; on the portfolio its card has placeholder phones.
  await page.locator("[data-project]", { hasText: "Gexi Wallet" }).locator("[data-open-case]").waitFor();
  await page.evaluate(() => { location.hash = "#/portfolio"; });
  const card = page.locator("#li-pf-preview .pf-rail__item:not([data-rail-copy]) .pf-card", { hasText: "Gexi Wallet" });
  await card.waitFor();
  assert.equal(await card.locator(".pf-mini-phone .pf-screen-ph").count(), 3);
  // Hiring managers don't see its status: no "In progress", no percentage; no case study button until it's live.
  assert.doesNotMatch(await card.innerText(), /In progress|%|live from my dashboard/i);
  assert.equal(await card.locator("[data-case]").count(), 0);
  assert.match(await card.innerText(), /Try the app/);
  // Adding a project whose case study already exists links it instead of making a second one.
  await page.evaluate(() => { location.hash = "#/projects"; });
  await page.click("#li-project-add");
  await page.fill("#li-modal [name=name]", "Modern Hotel Booking App");
  await page.click("#li-modal button[type=submit]");
  await page.getByText("Project added · linked to its case study").waitFor();
  const hotels = await page.evaluate(async () => {
    const { state } = await import(new URL("app/state.js", location.href).href);
    return state.settings.preferences.portfolio.site.cases.filter((y) => /hotel/i.test(y.title)).map((y) => [y.id, y.project]);
  });
  assert.deepEqual(hotels, [["hotel", "Modern Hotel Booking App"]]);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("phone and computer: chosen on the project form, the card shows a laptop with a phone in front", async () => {
  const page = await open("projects", { width: 1280, height: 900 });
  await seedPortfolio(page);
  await page.evaluate(() => { location.hash = "#/projects"; });
  await page.click("#li-project-add");
  await page.fill("#li-modal [name=name]", "Gexi Desk");
  await page.selectOption("#li-modal [name=device]", "both");
  await page.click("#li-modal button[type=submit]");
  await page.getByText("Project added · case study created").waitFor();
  const deviceOf = () => page.evaluate(async () => {
    const { state } = await import(new URL("app/state.js", location.href).href);
    const c = state.settings.preferences.portfolio.site.cases.find((y) => y.project === "Gexi Desk");
    return c && [c.device, c.phone];
  });
  assert.deepEqual(await deviceOf(), ["both", true]);
  // The card: one laptop and one phone (placeholders for now); the phone stands in front, at the lower right, inside the picture.
  await page.evaluate(() => { location.hash = "#/portfolio"; });
  const card = page.locator("#li-pf-preview .pf-rail__item:not([data-rail-copy]) .pf-card", { hasText: "Gexi Desk" });
  await card.waitFor();
  assert.equal(await card.locator(".pf-card__both .pf-laptop").count(), 1);
  assert.equal(await card.locator(".pf-card__both > .pf-mini-phone").count(), 1);
  assert.equal(await card.locator(".pf-screen-ph").count(), 2);
  await card.scrollIntoViewIfNeeded();
  const [thumb, pc, ph] = await Promise.all([".pf-card__thumb", ".pf-laptop", ".pf-mini-phone"].map((q) => card.locator(q).boundingBox()));
  assert.ok(ph.x > pc.x + pc.width / 2 && ph.x < pc.x + pc.width, "the phone overlaps the laptop's right half");
  for (const b of [pc, ph]) assert.ok(b.x >= thumb.x && b.y >= thumb.y && b.x + b.width <= thumb.x + thumb.width + 0.5 && b.y + b.height <= thumb.y + thumb.height + 0.5, "nothing cut off");
  // The case study editor: two card screens to choose, Computer and Phone.
  await page.evaluate(async () => {
    const { state } = await import(new URL("app/state.js", location.href).href);
    const c = state.settings.preferences.portfolio.site.cases.find((y) => y.project === "Gexi Desk");
    (await import(new URL("app/views/portfolio-site.js", location.href).href)).openCaseStudy(c.id);
  });
  await page.locator("#li-ce .ce-card").waitFor();
  assert.deepEqual(await page.locator("#li-ce .ce-cardslots button").allInnerTexts(), ["Computer", "Phone"]);
  assert.equal(await page.locator("#li-ce .ce-card [data-slot]").count(), 2);
  await page.locator("#li-ce .ce-card [data-slot='1']").click();
  await page.getByText("Choose the phone screen").waitFor();
  await page.click("#li-modal .modal-close");
  await page.waitForSelector("#li-modal", { state: "detached" });
  await page.click('#li-ce [data-act="cancel"]');
  await page.waitForSelector("#li-ce", { state: "detached" });
  // Back on the project form: it shows the case study's device; changing it updates the case study.
  await page.evaluate(() => { location.hash = "#/projects"; });
  await page.locator("[data-project]", { hasText: "Gexi Desk" }).locator("[data-edit]").click();
  assert.equal(await page.locator("#li-modal [name=device]").inputValue(), "both");
  await page.selectOption("#li-modal [name=device]", "phone");
  await page.click("#li-modal button[type=submit]");
  await page.getByText("Project saved · 1 case study updated").waitFor();
  assert.deepEqual(await deviceOf(), ["phone", true]);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("portfolio: once, every project without a case study gets one (in order, no duplicates, deleted ones stay deleted)", async () => {
  const page = await open("projects", { width: 1280, height: 900 });
  await seedPortfolio(page);
  const run = () => page.evaluate(async () => {
    const { fillMissingCases } = await import(new URL("app/project-sync.js", location.href).href);
    const { state } = await import(new URL("app/state.js", location.href).href);
    const made = await fillMissingCases();
    return { made, cases: state.settings.preferences.portfolio.site.cases.map((c) => `${c.id}:${c.status || "live"}:${c.project || ""}`) };
  });
  const first = await run();
  assert.equal(first.made, 2);
  assert.deepEqual(first.cases, ["hidgo:live:", "guxo-flights:progress:Guxo Flights", "hotel:progress:", "guxo:live:Guxo", "gexi:progress:Gexi"]);
  await page.getByText("2 case studies created for your projects").waitFor();
  assert.equal((await run()).made, 0, "only once");
  // Delete one: it doesn't come back.
  await page.evaluate(async () => {
    const { saveSite, currentSite } = await import(new URL("app/views/portfolio-site.js", location.href).href);
    const site = currentSite();
    site.cases = site.cases.filter((c) => c.id !== "gexi");
    await saveSite(site);
  });
  const again = await run();
  assert.equal(again.made, 0);
  assert.ok(!again.cases.some((c) => c.startsWith("gexi:")));
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("portfolio: reorder case studies with top / up / down / bottom, on the page and in the form; projects follow", async () => {
  const page = await open("portfolio", { width: 1280, height: 900 });
  await seedPortfolio(page);
  const saved = () => page.evaluate(async () => {
    const { state } = await import(new URL("app/state.js", location.href).href);
    return { cases: state.settings.preferences.portfolio.site.cases.map((c) => c.id).join(), projects: state.projects.map((p) => p.name).join() };
  });
  assert.equal((await saved()).cases, "hidgo,guxo,hotel");
  // On the page: moves show at once; Cancel keeps the saved order; Save keeps the new one.
  await page.click("#li-pf-onpage");
  const ce = (sel) => page.locator(`#li-ce ${sel}`);
  await ce(".ce-casewrap").first().waitFor();
  const onPage = () => ce(".ce-casecard__title").allInnerTexts();
  assert.deepEqual(await ce(".ce-place").allInnerTexts(), ["1", "2", "3"]);
  assert.equal(await ce('[data-act="casemove"][data-path="hidgo|up"]').isDisabled(), true);
  await ce('[data-act="casemove"][data-path="hotel|top"]').click();
  assert.deepEqual(await onPage(), ["Modern Hotel Booking App", "Hid-Go Flight Booking App", "Guxo Bus Booking App"]);
  await ce('[data-act="cancel"]').click();
  await page.click("#li-modal button[type=submit]"); // discard
  await page.waitForSelector("#li-ce", { state: "detached" });
  assert.equal((await saved()).cases, "hidgo,guxo,hotel");
  await page.click("#li-pf-onpage");
  await ce('[data-act="casemove"][data-path="guxo|top"]').click();
  await ce('[data-act="casemove"][data-path="hidgo|bottom"]').click();
  assert.deepEqual(await onPage(), ["Guxo Bus Booking App", "Modern Hotel Booking App", "Hid-Go Flight Booking App"]);
  await ce('[data-act="save"]').click();
  await page.waitForSelector("#li-ce", { state: "detached" });
  const s1 = await saved();
  assert.equal(s1.cases, "guxo,hotel,hidgo");
  assert.equal(s1.projects, "Guxo Flights,Guxo,Gexi", "Guxo is the only project with a case study, so nothing else moves");
  assert.deepEqual((await page.locator("#li-pf-preview .pf-card h3").allInnerTexts()), ["Guxo Bus Booking App", "Modern Hotel Booking App", "Hid-Go Flight Booking App"]);
  // In the form: the same buttons save straight away.
  await openAllSections(page);
  const form = (id, k) => page.locator(`#li-pf-cases [data-case-card="${id}"] [data-case-move="${k}"]`);
  await form("hidgo", "up").click();
  await page.getByText("Order saved").first().waitFor();
  await page.waitForFunction(async () => {
    const { state } = await import(new URL("app/state.js", location.href).href);
    return state.settings.preferences.portfolio.site.cases.map((c) => c.id).join() === "guxo,hidgo,hotel";
  });
  assert.deepEqual(await page.locator("#li-pf-cases .li-pf-place").allInnerTexts(), ["1", "2", "3"]);
  assert.equal(await form("guxo", "top").isDisabled(), true);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("import: update only the screenshots also brings the device, card screens and user-flow pictures", async () => {
  const page = await open("projects", { width: 1280, height: 900 });
  const file = new URL("../../docs/project-files/ethio-school-platform.json", import.meta.url).pathname;
  await page.click("#li-project-import");
  await page.setInputFiles("[data-pack-file]", file);
  await page.locator("[data-pack-preview]").getByText("This will add:").waitFor();
  await page.click('#li-modal button[type="submit"]');
  await page.waitForSelector("#li-modal", { state: "detached" });
  // An older case study: a tablet app with tablet pictures, your own step names and words.
  await page.evaluate(async () => {
    const { saveSite, currentSite } = await import(new URL("app/views/portfolio-site.js", location.href).href);
    const site = currentSite(), c = site.cases.find((x) => x.id === "ethio-school-platform");
    const tablet = (src) => src.replace("/screenshots/phone/", "/screenshots/tablet/");
    Object.assign(c, { device: "tablet", phone: false, cardShots: [], cardDesc: "My words",
      shots: c.shots.map((x) => ({ ...x, src: tablet(x.src) })), flow: { ...c.flow, steps: c.flow.steps.map((x, i) => ({ label: `My step ${i + 1}`, src: tablet(x.src) })) } });
    await saveSite(site);
  });
  await page.click("#li-project-import");
  await page.setInputFiles("[data-pack-file]", file);
  await page.locator("[data-shots-only]").check();
  await page.click('#li-modal button[type="submit"]');
  await page.getByText("Imported: screenshots updated").waitFor();
  const c = await page.evaluate(async () => {
    const { state } = await import(new URL("app/state.js", location.href).href);
    const x = state.settings.preferences.portfolio.site.cases.find((y) => y.id === "ethio-school-platform");
    return { device: x.device, cardDesc: x.cardDesc, card: x.cardShots.map((u) => u.split("/screenshots/")[1] || ""),
      shots: x.shots.every((y) => y.src.includes("/screenshots/phone/")), steps: x.flow.steps.map((y) => `${y.label}: ${y.src.split("/screenshots/")[1]}`) };
  });
  assert.deepEqual(c, { device: "both", cardDesc: "My words", card: ["computer/landing.jpg", "phone/admin-dashboard.jpg", ""], shots: true,
    steps: ["My step 1: phone/flow-1-post.jpg", "My step 2: phone/flow-2-submit.jpg", "My step 3: phone/flow-3-grade.jpg", "My step 4: phone/flow-4-parent.jpg"] });
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("import a project file: update only a case study's screenshots, keeping its text", async () => {
  const page = await open("projects", { width: 1280, height: 900 });
  await seedPortfolio(page);
  await page.evaluate(() => { location.hash = "#/projects"; });
  const before = await page.evaluate(async () => {
    const { state } = await import(new URL("app/state.js", location.href).href);
    const c = state.settings.preferences.portfolio.site.cases.find((x) => x.id === "guxo");
    return { title: c.title, cardDesc: c.cardDesc, overview: c.overview, shots: c.shots.length };
  });
  await page.click("#li-project-import");
  await page.setInputFiles("[data-pack-file]", new URL("../../docs/project-files/guxo-bus.json", import.meta.url).pathname);
  const only = page.locator("[data-shots-only]"), replace = page.locator("[data-replace-case]");
  await only.waitFor();
  assert.match(await page.locator("[data-pack-preview]").innerText(), /Update only the screenshots of my "Guxo Bus Booking App" case study \(keep my text\)/);
  // The two choices exclude each other.
  await replace.check();
  await only.check();
  assert.equal(await replace.isChecked(), false);
  await page.click('#li-modal button[type="submit"]');
  await page.waitForSelector("#li-modal", { state: "detached" });
  await page.getByText("Imported: screenshots updated").waitFor();
  const after = await page.evaluate(async () => {
    const { state } = await import(new URL("app/state.js", location.href).href);
    const cases = state.settings.preferences.portfolio.site.cases;
    const c = cases.find((x) => x.id === "guxo");
    return { title: c.title, cardDesc: c.cardDesc, overview: c.overview, shots: c.shots.map((s) => s.src), cardShots: c.cardShots, n: cases.length };
  });
  assert.deepEqual({ title: after.title, cardDesc: after.cardDesc, overview: after.overview }, { title: before.title, cardDesc: before.cardDesc, overview: before.overview });
  assert.equal(after.n, 3, "no second case study");
  assert.equal(after.shots.length, 7);
  assert.ok(after.shots.every((s) => s.startsWith("https://raw.githubusercontent.com/Ayenew-Tadesse/Guxo/screenshots/phone/")));
  assert.deepEqual(after.cardShots.map((s) => s.split("/").pop()), ["home.jpg", "results.jpg", "confirm.jpg"]);
  assert.deepEqual(page.errors, []);
  await page.close();
});

