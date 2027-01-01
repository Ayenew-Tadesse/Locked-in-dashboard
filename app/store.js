// Data layer. Two stores share one interface:
//   createSupabaseStore: the real database (Supabase Auth + RLS).
//   createMemoryStore:   demo mode (?demo=1), in memory only, nothing is saved.
import { computeMilestone, computeGoal } from "./core/insights.js";
import { displayName } from "./core/people.js";

const TASK_FIELDS = ["title", "description", "date", "due_date", "priority", "status", "category", "estimated_minutes",
  "actual_minutes", "completion_percentage", "notes", "milestone_id", "learning_changed", "learning_how", "learning_solved", "group_id", "project_id"];
const MILESTONE_FIELDS = ["title", "description", "category", "start_date", "deadline", "target", "current_progress",
  "progress_mode", "status", "priority", "notes", "goal_id", "team_id"];
const PROJECT_FIELDS = ["name", "code", "description", "category", "stage", "status", "facts", "links", "checklist", "position"];
const GOAL_FIELDS = ["title", "description", "quarter", "year", "deadline", "target", "current_progress", "progress_mode",
  "status", "notes", "team_id"];
// A task's user_id is who does it: the team owner can set it to assign work.
const taskRow = (t) => ({ ...pick(t, TASK_FIELDS), ...(t.user_id ? { user_id: t.user_id } : {}) });

const pick = (obj, fields) => Object.fromEntries(fields.filter((f) => f in obj).map((f) => [f, obj[f] === "" ? null : obj[f]]));
const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : "id-" + Date.now().toString(36) + Math.random().toString(36).slice(2));

async function sha256Hex(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function newTokenString(prefix = "lki_") {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return prefix + btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

// ---------------------------------------------------------------------------
// Supabase
// ---------------------------------------------------------------------------

/** Sign-ins saved on this device by earlier versions, which kept you signed in. */
function forgetSavedSignIns() {
  try { Object.keys(localStorage).filter((k) => /^sb-.+-auth-token/.test(k)).forEach((k) => localStorage.removeItem(k)); } catch { /* storage is blocked */ }
}

export async function createSupabaseStore({ supabaseUrl, supabaseAnonKey }) {
  const { createClient } = await import("https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.117.2/+esm");
  // Ask for the login each time the dashboard is opened: the sign-in is kept for
  // this tab only (a refresh keeps it; closing the tab ends it).
  forgetSavedSignIns();
  const sb = createClient(supabaseUrl, supabaseAnonKey, { auth: { storage: window.sessionStorage, persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } });
  return supabaseStoreFromClient(sb);
}

/** Exported separately so tests can pass their own client. */
export function supabaseStoreFromClient(sb) {
  const check = ({ data, error }) => { if (error) throw new Error(error.message); return data; };
  // PostgREST returns at most 1,000 rows per request: page through.
  async function all(table, order = "created_at") {
    const out = [];
    for (let from = 0; ; from += 1000) {
      const rows = check(await sb.from(table).select("*").order(order).order("id").range(from, from + 999));
      out.push(...rows);
      if (rows.length < 1000) return out;
    }
  }
  let userId = null;

  return {
    mode: "supabase",
    auth: {
      async session() { const { data } = await sb.auth.getSession(); userId = data.session?.user?.id || null; return data.session; },
      onChange(cb) { sb.auth.onAuthStateChange((event, s) => { userId = s?.user?.id || null; setTimeout(() => cb(s, event), 0); }); },
      async signIn(email, password) { check(await sb.auth.signInWithPassword({ email, password })); },
      async signUp(email, password, name, greeting) {
        const data = check(await sb.auth.signUp({ email, password, options: { data: { name, greeting }, emailRedirectTo: location.origin + location.pathname } }));
        return { needsConfirmation: !data.session };
      },
      async magicLink(email) { check(await sb.auth.signInWithOtp({ email, options: { emailRedirectTo: location.origin + location.pathname } })); },
      async resetPassword(email) { check(await sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname })); },
      async updatePassword(password) { check(await sb.auth.updateUser({ password })); },
      async signOut() { await sb.auth.signOut(); },
      /** Not invited yet: ask the team owner for access (20261011000000_access_requests.sql). 'requested' or 'invited'. */
      async requestAccess(email, name, note) {
        const { data, error } = await sb.rpc("request_access", { p_email: email, p_name: name || null, p_note: note || null });
        if (error && /request_access|schema cache/.test(error.message)) throw new Error("Access requests aren't switched on yet. Ask the team owner to invite you.");
        if (error) throw new Error(error.message);
        return data;
      },
    },

    async load() {
      const [profile, settings, tasks, milestones, goals, daily, weekly] = await Promise.all([
        sb.from("profiles").select("*").eq("id", userId).maybeSingle().then(check),
        sb.from("user_settings").select("*").eq("user_id", userId).maybeSingle().then(check),
        all("tasks"), all("milestones"), all("quarterly_goals"), all("daily_scores", "date"), all("weekly_scores", "week_start"),
      ]);
      const team = await this.loadTeam();
      team.projects = team.team ? await this.loadProjects(team.team.id) : null;
      team.files = await this.loadFiles();
      team.messages = team.team ? await this.loadMessages(team.team.id) : null;
      return { profile, settings, tasks, milestones, goals, daily, weekly, me: userId, ...team };
    },

    /** Your team, its members (names from profiles) and, for the owner, open invitations. */
    async loadTeam() {
      // permissions: admin permissions (20261012000000_admin_permissions.sql); load without them until it's run.
      let own = await sb.from("team_members").select("team_id, role, permissions, teams(name)").eq("user_id", userId);
      const noPerms = !!(own.error && /permissions/.test(own.error.message));
      if (noPerms) own = await sb.from("team_members").select("team_id, role, teams(name)").eq("user_id", userId);
      const mine = check(own);
      if (!mine.length) return { team: null, members: [], invites: [] };
      const m = mine[0];
      const team = { id: m.team_id, name: m.teams?.name || "My team", role: m.role, permissions: m.permissions || {}, permissionsReady: !noPerms };
      // profiles.greeting comes from migration 20260927000000_greeting.sql; until
      // it has been run, load names without it rather than failing.
      const perms = noPerms ? "" : ", permissions";
      let res = await sb.from("team_members").select(`user_id, role, joined_at${perms}, profiles(name, email, greeting)`).eq("team_id", team.id);
      if (res.error && /greeting/.test(res.error.message)) res = await sb.from("team_members").select(`user_id, role, joined_at${perms}, profiles(name, email)`).eq("team_id", team.id);
      const members = check(res)
        .map((r) => ({ user_id: r.user_id, role: r.role, joined_at: r.joined_at, permissions: r.permissions || {}, name: displayName(r.profiles) || "Member", greeting: r.profiles?.greeting || null, email: r.profiles?.email || "" }));
      const invites = team.role === "owner" || team.role === "admin"
        ? check(await sb.from("team_invites").select("*").eq("team_id", team.id).is("accepted_at", null).is("revoked_at", null).order("created_at"))
        : [];
      return { team, members, invites };
    },
    /** The team's projects, or null when the projects table isn't there yet (20260929000000_projects.sql). */
    async loadProjects(teamId) {
      const { data, error } = await sb.from("projects").select("*").eq("team_id", teamId).order("position").order("created_at");
      if (error && /projects/.test(error.message)) return null;
      return check({ data, error });
    },
    async saveProject(teamId, p) {
      const write = (row) => p.id ? sb.from("projects").update(row).eq("id", p.id).select().single()
        : sb.from("projects").insert({ ...row, team_id: teamId }).select().single();
      const row = pick(p, PROJECT_FIELDS);
      let res = await write(row);
      // Before 20260930000000_project_description.sql, save without the description.
      if (res.error && "description" in row && /description/.test(res.error.message)) {
        const { description, ...rest } = row;
        res = await write(rest);
      }
      return check(res);
    },
    async deleteProject(id) { check(await sb.from("projects").delete().eq("id", id)); },

    /** The team chat's latest messages (oldest first), or null before 20261004000000_team_chat.sql is run. */
    async loadMessages(teamId) {
      const { data, error } = await sb.from("messages").select("*").eq("team_id", teamId).order("created_at", { ascending: false }).limit(400);
      if (error && /messages/.test(error.message)) return null;
      return check({ data, error }).reverse();
    },
    async sendMessage(m) {
      return check(await sb.from("messages").insert({ team_id: m.team_id, recipient_id: m.recipient_id || null, body: m.body, ...(m.group_id ? { group_id: m.group_id } : {}) }).select().single());
    },
    async deleteMessage(id) { check(await sb.from("messages").delete().eq("id", id)); },
    /** New and deleted messages as they happen (Supabase Realtime). Returns a stop function. */
    subscribeMessages(teamId, { onInsert, onDelete }) {
      if (typeof sb.channel !== "function") return () => {};
      const ch = sb.channel(`chat-${teamId}`)
        .on("postgres_changes", { event: "INSERT", schema: "public", table: "messages", filter: `team_id=eq.${teamId}` }, (p) => onInsert(p.new))
        .on("postgres_changes", { event: "DELETE", schema: "public", table: "messages" }, (p) => p.old?.id && onDelete(p.old.id))
        .subscribe();
      return () => sb.removeChannel(ch);
    },

    /** Files shared on tasks, or null before 20261001000000_task_files.sql is run. */
    async loadFiles() {
      const { data, error } = await sb.from("task_files").select("*").order("created_at");
      if (error && /task_files/.test(error.message)) return null;
      return check({ data, error });
    },
    /** Uploads into your own folder (<you>/<task>/...) and lists it on the task. */
    async uploadTaskFile(task, file) {
      const safe = (file.name || "file").replace(/[^\w.\-]+/g, "_").slice(-120);
      const path = `${userId}/${task.id}/${uuid().slice(0, 8)}-${safe}`;
      const up = await sb.storage.from("task-files").upload(path, file, { contentType: file.type || undefined, upsert: false });
      if (up.error) throw new Error(up.error.message);
      return check(await sb.from("task_files").insert({ task_id: task.id, path, name: (file.name || safe).slice(0, 255), size: file.size, mime: (file.type || "").slice(0, 150) || null }).select().single());
    },
    /** A short-lived link to open or download a file. */
    async fileUrl(f) {
      const { data, error } = await sb.storage.from("task-files").createSignedUrl(f.path, 600);
      if (error) throw new Error(error.message);
      return data.signedUrl;
    },
    async deleteTaskFile(f) {
      await sb.storage.from("task-files").remove([f.path]);
      check(await sb.from("task_files").delete().eq("id", f.id));
    },
    async inviteMember(teamId, email, role = "member") {
      const res = await sb.from("team_invites").insert({ team_id: teamId, email: email.trim().toLowerCase(), invited_by: userId, ...(role === "admin" ? { role } : {}) }).select().single();
      if (res.error && role === "admin" && /role_check|violates check/.test(res.error.message)) throw new Error("run the latest SQL update in Supabase first (20261007000000_team_admins.sql)");
      return check(res);
    },
    /** Owner only: what an admin may do (memberId null: every admin). 20261012000000_admin_permissions.sql. */
    async setAdminPermissions(memberId, permissions) {
      const { error } = await sb.rpc("set_admin_permissions", { p_member: memberId, p_permissions: permissions });
      if (error && /set_admin_permissions|schema cache/.test(error.message)) throw new Error("run the latest SQL update in Supabase first (20261012000000_admin_permissions.sql)");
      if (error) throw new Error(error.message);
    },
    /** Owner only: make someone an admin, or a colleague again (20261007000000_team_admins.sql). */
    async setMemberRole(memberId, role) {
      const { error } = await sb.rpc("set_member_role", { member: memberId, new_role: role });
      if (error && /set_member_role|schema cache/.test(error.message)) throw new Error("run the latest SQL update in Supabase first (20261007000000_team_admins.sql)");
      if (error) throw new Error(error.message);
    },
    async revokeInvite(id) { check(await sb.from("team_invites").update({ revoked_at: new Date().toISOString() }).eq("id", id)); },
    /** Project groups and extra project access; null until 20261013000000_project_groups.sql has been run. */
    async loadGroups(teamId) {
      const g = await sb.from("project_groups").select("id, team_id, project_id, name, lead_id, created_at, project_group_members(user_id)").eq("team_id", teamId).order("created_at");
      if (g.error) { if (/project_groups|schema cache|does not exist/.test(g.error.message)) return null; throw new Error(g.error.message); }
      const a = await sb.from("project_access").select("project_id, user_id");
      return {
        groups: g.data.map(({ project_group_members: m, ...x }) => ({ ...x, members: (m || []).map((r) => r.user_id) })),
        access: a.error ? [] : a.data,
      };
    },
    async saveGroup(teamId, g) {
      const row = { team_id: teamId, project_id: g.project_id, name: g.name, lead_id: g.lead_id || null };
      const saved = check(g.id ? await sb.from("project_groups").update(row).eq("id", g.id).select().single()
        : await sb.from("project_groups").insert({ ...row, created_by: userId }).select().single());
      const had = g.id ? check(await sb.from("project_group_members").select("user_id").eq("group_id", saved.id)).map((r) => r.user_id) : [];
      const gone = had.filter((u) => !g.members.includes(u)), added = g.members.filter((u) => !had.includes(u));
      if (gone.length) check(await sb.from("project_group_members").delete().eq("group_id", saved.id).in("user_id", gone));
      if (added.length) check(await sb.from("project_group_members").insert(added.map((user_id) => ({ group_id: saved.id, user_id }))));
      return { ...saved, members: [...g.members] };
    },
    async deleteGroup(id) { check(await sb.from("project_groups").delete().eq("id", id)); },
    /** Every task you can see on a project (yours, the people you manage, your group's). */
    async loadProjectTasks(projectId) { return check(await sb.from("tasks").select("*").eq("project_id", projectId).order("date")); },
    /** The extra projects someone works on (beyond their groups'), replaced by projectIds. */
    async setProjectAccess(memberId, projectIds) {
      const had = check(await sb.from("project_access").select("project_id").eq("user_id", memberId)).map((r) => r.project_id);
      const gone = had.filter((p) => !projectIds.includes(p)), added = projectIds.filter((p) => !had.includes(p));
      if (gone.length) check(await sb.from("project_access").delete().eq("user_id", memberId).in("project_id", gone));
      if (added.length) check(await sb.from("project_access").insert(added.map((project_id) => ({ project_id, user_id: memberId, granted_by: userId }))));
    },
    /** Owner: people who asked for access, waiting for an answer; null until 20261011000000_access_requests.sql has been run. */
    async loadAccessRequests() {
      const { data, error } = await sb.from("access_requests").select("id, email, name, note, created_at").is("decided_at", null).order("created_at");
      if (error) { if (/access_requests|schema cache|does not exist/.test(error.message)) return null; throw new Error(error.message); }
      return data;
    },
    /** Owner: approve (they're invited as a colleague) or decline. */
    async decideAccessRequest(id, approve) { check(await sb.rpc("decide_access_request", { p_id: id, p_approve: !!approve })); },
    /** Deletes the member's account and all their data (owner only; see 20260928000000_remove_member.sql). */
    async removeMember(teamId, memberId) {
      // Their shared files go too (the owner may delete members' files).
      const files = await sb.from("task_files").select("path").eq("user_id", memberId);
      if (!files.error && files.data?.length) await sb.storage.from("task-files").remove(files.data.map((f) => f.path));
      const { error } = await sb.rpc("remove_member_completely", { member: memberId });
      if (error && /remove_member_completely|schema cache/.test(error.message)) throw new Error("run the latest SQL update in Supabase first (20260928000000_remove_member.sql)");
      if (error) throw new Error(error.message);
    },
    async renameTeam(teamId, name) { return check(await sb.from("teams").update({ name }).eq("id", teamId).select().single()); },

    async saveTask(t) {
      const write = (row) => t.id ? sb.from("tasks").update(row).eq("id", t.id).select().single()
        : sb.from("tasks").insert(row).select().single();
      const row = taskRow(t);
      let res = await write(row);
      // Before 20261003000000_task_groups.sql, save without linking copies of an assignment.
      if (res.error && "group_id" in row && /group_id/.test(res.error.message)) {
        const { group_id, ...rest } = row;
        res = await write(rest);
      }
      // Before 20261013000000_project_groups.sql, save without the project.
      if (res.error && "project_id" in row && /project_id/.test(res.error.message) && !/work on that project/.test(res.error.message)) {
        const { project_id, ...rest } = row;
        res = await write(rest);
      }
      return check(res);
    },
    async deleteTask(id) { check(await sb.from("tasks").delete().eq("id", id)); },
    /** Every task of the signed-in person (never a teammate's), in one step. `paths`: their files in storage. */
    async deleteMyTasks(paths = []) {
      if (!userId) throw new Error("Sign in again first.");
      check(await sb.from("tasks").delete().eq("user_id", userId));
      for (let i = 0; i < paths.length; i += 100) {
        const { error } = await sb.storage.from("task-files").remove(paths.slice(i, i + 100));
        if (error) console.warn("Task files not removed:", error.message);
      }
    },

    async saveMilestone(m) {
      const row = pick(m, MILESTONE_FIELDS);
      if (row.progress_mode === "tasks") { delete row.target; delete row.current_progress; }
      return m.id ? check(await sb.from("milestones").update(row).eq("id", m.id).select().single())
        : check(await sb.from("milestones").insert(row).select().single());
    },
    async deleteMilestone(id) { check(await sb.from("milestones").delete().eq("id", id)); },

    async saveGoal(g) {
      const row = pick(g, GOAL_FIELDS);
      return g.id ? check(await sb.from("quarterly_goals").update(row).eq("id", g.id).select().single())
        : check(await sb.from("quarterly_goals").insert(row).select().single());
    },
    async deleteGoal(id) { check(await sb.from("quarterly_goals").delete().eq("id", id)); },

    /** Progress is recalculated by database triggers; fetch the results. */
    async refreshProgress() {
      const [milestones, goals] = await Promise.all([all("milestones"), all("quarterly_goals")]);
      return { milestones, goals };
    },

    async upsertDailyScores(rows) {
      if (rows.length) check(await sb.from("daily_scores").upsert(rows, { onConflict: "user_id,date" }));
    },
    async upsertWeeklyScores(rows) {
      if (rows.length) check(await sb.from("weekly_scores").upsert(rows, { onConflict: "user_id,week_start" }));
    },
    async saveDailyNote(date, notes) {
      return check(await sb.from("daily_scores").upsert({ date, notes: notes || null }, { onConflict: "user_id,date" }).select().single());
    },
    async saveWeeklyNote(week_start, week_end, notes) {
      return check(await sb.from("weekly_scores").upsert({ week_start, week_end, notes: notes || null }, { onConflict: "user_id,week_start" }).select().single());
    },

    async saveSettings(scoring) {
      return check(await sb.from("user_settings").upsert({ user_id: userId, scoring }).select().single());
    },
    async saveProfile(p) {
      return check(await sb.from("profiles").update(pick(p, ["name", "timezone", "greeting"])).eq("id", userId).select().single());
    },
    async markLegacyImported() {
      check(await sb.from("user_settings").upsert({ user_id: userId, legacy_imported_at: new Date().toISOString() }));
    },
    async markPlanLoaded() {
      check(await sb.from("user_settings").upsert({ user_id: userId, plan_loaded_at: new Date().toISOString() }));
    },
    async savePreferences(preferences) {
      return check(await sb.from("user_settings").upsert({ user_id: userId, preferences }).select().single());
    },

    async listTokens() {
      return check(await sb.from("api_tokens").select("id,name,token_prefix,scopes,created_at,last_used_at,expires_at,revoked_at").order("created_at", { ascending: false }));
    },
    /** The token itself is returned once and never stored; only its SHA-256 hash is saved. */
    async createToken({ name, scopes, expires_at }) {
      const token = newTokenString();
      const token_hash = await sha256Hex(token);
      const row = check(await sb.from("api_tokens").insert({ name, scopes, expires_at: expires_at || null, token_hash, token_prefix: token.slice(0, 10) })
        .select("id,name,token_prefix,scopes,created_at,last_used_at,expires_at,revoked_at").single());
      return { token, row };
    },
    async revokeToken(id) { check(await sb.from("api_tokens").update({ revoked_at: new Date().toISOString() }).eq("id", id)); },

    // Portfolio share links (20261005000000_portfolio.sql). null: not set up yet.
    async listPortfolioLinks() {
      const { data, error } = await sb.from("portfolio_links").select("id,name,token_prefix,created_at,expires_at,revoked_at,last_viewed_at,views").order("created_at", { ascending: false });
      if (error && /portfolio_links/.test(error.message)) return null;
      return check({ data, error });
    },
    /** The link's secret is returned once and never stored; only its SHA-256 hash is saved. */
    async createPortfolioLink({ name, expires_at }) {
      const token = newTokenString("lip_");
      const token_hash = await sha256Hex(token);
      const row = check(await sb.from("portfolio_links").insert({ name, expires_at: expires_at || null, token_hash, token_prefix: token.slice(0, 10) })
        .select("id,name,token_prefix,created_at,expires_at,revoked_at,last_viewed_at,views").single());
      return { token, row };
    },
    async revokePortfolioLink(id) { check(await sb.from("portfolio_links").update({ revoked_at: new Date().toISOString() }).eq("id", id)); },
    /** Uploads a portfolio image (portrait, screenshot) into your own folder; returns its public address. */
    async uploadPortfolioImage(blob, name) {
      const safe = String(name || "image").toLowerCase().replace(/[^a-z0-9.]+/g, "-").slice(-80);
      const path = `${userId}/${uuid().slice(0, 8)}-${safe}`;
      const up = await sb.storage.from("portfolio-media").upload(path, blob, { contentType: blob.type || undefined, upsert: false });
      if (up.error && /bucket not found|not found/i.test(up.error.message)) throw new Error("run the latest SQL update in Supabase first (20261008000000_portfolio_site.sql)");
      if (up.error) throw new Error(up.error.message);
      return sb.storage.from("portfolio-media").getPublicUrl(path).data.publicUrl;
    },

    /** Bulk import (ids generated here so rows can reference each other). */
    async importData({ goals = [], milestones = [], tasks = [], dailyNotes = [] }) {
      for (const [table, rows] of [["quarterly_goals", goals], ["milestones", milestones], ["tasks", tasks]]) {
        for (let i = 0; i < rows.length; i += 500) check(await sb.from(table).insert(rows.slice(i, i + 500)));
      }
      if (dailyNotes.length) check(await sb.from("daily_scores").upsert(dailyNotes, { onConflict: "user_id,date" }));
    },
    newId: uuid,
  };
}

// ---------------------------------------------------------------------------
// Demo (memory only)
// ---------------------------------------------------------------------------

export function createMemoryStore(seed) {
  const db = JSON.parse(JSON.stringify(seed));
  // A preview account owns a team (sample colleagues come from the seed).
  db.me = db.me || db.profile?.id || "demo";
  db.team = { id: "team-preview", name: "My team", role: "owner", ...db.team, permissionsReady: true };
  db.members = db.members || [{ user_id: db.me, role: "owner", name: db.profile?.name || "You", email: db.profile?.email || "" }];
  db.invites = db.invites || [];
  db.requests = db.requests || [];
  db.groups = db.groups || [];
  db.access = db.access || [];
  db.projects = db.projects || [];
  db.files = db.files || [];
  db.messages = db.messages || [];
  db.tasks.forEach((t) => { t.user_id = t.user_id || db.me; });
  const now = () => new Date().toISOString();
  const recalc = () => {
    db.milestones = db.milestones.map((m) => computeMilestone(m, db.tasks));
    db.goals = db.goals.map((g) => computeGoal(g, db.milestones));
  };
  function save(list, fields, obj) {
    let row;
    if (obj.id) {
      row = db[list].find((r) => r.id === obj.id);
      if (!row) throw new Error("Not found");
      Object.assign(row, pick(obj, fields), { updated_at: now() });
    } else {
      row = { id: uuid(), created_at: now(), updated_at: now(), ...pick(obj, fields) };
      db[list].push(row);
    }
    if (list === "tasks") { // same rule as the database trigger
      if (row.status === "completed") { row.completion_percentage = 100; row.completed_at = row.completed_at || now(); }
      else row.completed_at = null;
    }
    recalc();
    return { ...db[list].find((r) => r.id === row.id) };
  }
  const upsertBy = (list, key) => (row) => {
    const i = db[list].findIndex((r) => r[key] === row[key]);
    if (i < 0) db[list].push({ id: uuid(), ...row }); else db[list][i] = { ...db[list][i], ...row };
    return db[list].find((r) => r[key] === row[key]);
  };
  const tokens = [];
  const portfolioLinks = [];

  return {
    mode: "demo",
    auth: {
      async session() { return { user: { id: "demo", email: "demo@example.com" } }; },
      onChange() {}, async signIn() {}, async signUp() { return {}; }, async magicLink() {}, async resetPassword() {},
      async updatePassword() {}, async signOut() { location.search = ""; }, async requestAccess() { return "requested"; },
    },
    async load() { recalc(); return JSON.parse(JSON.stringify({ ...db })); },
    async sendMessage(m) {
      const row = { id: uuid(), team_id: db.team.id, sender_id: db.me, recipient_id: m.recipient_id || null, group_id: m.group_id || null, body: m.body, created_at: now() };
      db.messages.push(row);
      return { ...row };
    },
    async deleteMessage(id) { db.messages = db.messages.filter((x) => x.id !== id); },
    subscribeMessages() { return () => {}; },
    async saveTask(t) {
      const saved = save("tasks", [...TASK_FIELDS, "user_id"], t);
      const row = db.tasks.find((r) => r.id === saved.id);
      row.user_id = row.user_id || db.me;
      if (!t.id && row.user_id !== db.me) row.assigned_by = db.me; // as the database stamps it
      return { ...row };
    },
    async loadTeam() { return JSON.parse(JSON.stringify({ team: db.team, members: db.members, invites: db.invites })); },
    async loadProjects() { return JSON.parse(JSON.stringify([...db.projects].sort((a, b) => a.position - b.position))); },
    async saveProject(teamId, p) {
      const row = { ...pick(p, PROJECT_FIELDS), team_id: teamId };
      if (p.id) { const i = db.projects.findIndex((x) => x.id === p.id); db.projects[i] = { ...db.projects[i], ...row, updated_at: now() }; return { ...db.projects[i] }; }
      const saved = { id: uuid(), facts: [], links: {}, checklist: [], status: "idle", position: db.projects.length, ...row, created_at: now(), updated_at: now() };
      db.projects.push(saved);
      return { ...saved };
    },
    async deleteProject(id) {
      db.projects = db.projects.filter((x) => x.id !== id);
      db.groups = db.groups.filter((g) => g.project_id !== id);
      db.access = db.access.filter((a) => a.project_id !== id);
    },
    async loadFiles() { return db.files.map((f) => ({ ...f })); },
    async uploadTaskFile(task, file) {
      const f = { id: uuid(), task_id: task.id, user_id: db.me, path: `${db.me}/${task.id}/${file.name}`, name: file.name, size: file.size, mime: file.type || null,
        url: URL.createObjectURL(file), created_at: now() };
      db.files.push(f);
      return { ...f };
    },
    async fileUrl(f) { return f.url || "about:blank"; },
    async deleteTaskFile(f) { db.files = db.files.filter((x) => x.id !== f.id); },
    async setAdminPermissions(memberId, permissions) {
      const admins = db.members.filter((x) => x.role === "admin" && (memberId == null || x.user_id === memberId));
      if (!admins.length) throw new Error("That person isn't an admin on your team.");
      admins.forEach((x) => { x.permissions = { ...permissions }; });
    },
    async setMemberRole(memberId, role) {
      const m = db.members.find((x) => x.user_id === memberId);
      if (!m || m.role === "owner") throw new Error("Only the team owner can change this person's role.");
      m.role = role;
    },
    async inviteMember(teamId, email, role = "member") {
      const e = email.trim().toLowerCase();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) throw new Error("Enter a valid email address.");
      if (db.invites.some((i) => i.email === e) || db.members.some((m) => m.email === e)) throw new Error("That email is already invited or in the team.");
      const inv = { id: uuid(), team_id: teamId, email: e, role, created_at: now() };
      db.invites.push(inv);
      return { ...inv };
    },
    async revokeInvite(id) { db.invites = db.invites.filter((i) => i.id !== id); },
    async loadAccessRequests() { return db.requests.map((r) => ({ ...r })); },
    async loadGroups() { return JSON.parse(JSON.stringify({ groups: db.groups, access: db.access })); },
    async saveGroup(teamId, g) {
      const row = { team_id: teamId, project_id: g.project_id, name: g.name, lead_id: g.lead_id || null, members: [...g.members] };
      if (g.id) { const i = db.groups.findIndex((x) => x.id === g.id); db.groups[i] = { ...db.groups[i], ...row }; return { ...db.groups[i] }; }
      const saved = { id: uuid(), created_at: now(), ...row };
      db.groups.push(saved);
      return { ...saved };
    },
    async deleteGroup(id) { db.groups = db.groups.filter((g) => g.id !== id); },
    async loadProjectTasks(projectId) { return db.tasks.filter((t) => t.project_id === projectId).map((t) => ({ ...t })); },
    async setProjectAccess(memberId, projectIds) {
      db.access = db.access.filter((a) => a.user_id !== memberId).concat(projectIds.map((project_id) => ({ project_id, user_id: memberId })));
    },
    async decideAccessRequest(id, approve) {
      const r = db.requests.find((x) => x.id === id);
      if (!r) throw new Error("That request was already answered.");
      db.requests = db.requests.filter((x) => x !== r);
      if (approve && !db.invites.some((i) => i.email === r.email)) db.invites.push({ id: uuid(), team_id: db.team.id, email: r.email, role: "member", created_at: now() });
    },
    async removeMember(teamId, memberId) {
      db.members = db.members.filter((m) => m.user_id !== memberId);
      db.tasks = db.tasks.filter((t) => t.user_id !== memberId); // their data is deleted
      recalc();
    },
    async renameTeam(teamId, name) { db.team = { ...db.team, name }; return { id: teamId, name }; },
    async deleteTask(id) { db.tasks = db.tasks.filter((t) => t.id !== id); recalc(); },
    async deleteMyTasks() {
      const gone = new Set(db.tasks.filter((t) => !t.user_id || t.user_id === db.me).map((t) => t.id));
      db.tasks = db.tasks.filter((t) => !gone.has(t.id));
      db.files = (db.files || []).filter((f) => !gone.has(f.task_id));
      recalc();
    },
    async saveMilestone(m) { return save("milestones", MILESTONE_FIELDS, m); },
    async deleteMilestone(id) {
      db.milestones = db.milestones.filter((m) => m.id !== id);
      db.tasks.forEach((t) => { if (t.milestone_id === id) t.milestone_id = null; });
      recalc();
    },
    async saveGoal(g) { return save("goals", GOAL_FIELDS, g); },
    async deleteGoal(id) {
      db.goals = db.goals.filter((g) => g.id !== id);
      db.milestones.forEach((m) => { if (m.goal_id === id) m.goal_id = null; });
      recalc();
    },
    async refreshProgress() { recalc(); return JSON.parse(JSON.stringify({ milestones: db.milestones, goals: db.goals })); },
    async upsertDailyScores(rows) { rows.forEach(upsertBy("daily", "date")); },
    async upsertWeeklyScores(rows) { rows.forEach(upsertBy("weekly", "week_start")); },
    async saveDailyNote(date, notes) { return { ...upsertBy("daily", "date")({ date, notes: notes || null }) }; },
    async saveWeeklyNote(week_start, week_end, notes) { return { ...upsertBy("weekly", "week_start")({ week_start, week_end, notes: notes || null }) }; },
    async saveSettings(scoring) { db.settings = { ...db.settings, scoring }; return db.settings; },
    async saveProfile(p) { db.profile = { ...db.profile, ...pick(p, ["name", "timezone", "greeting"]) }; return db.profile; },
    async markLegacyImported() { db.settings.legacy_imported_at = now(); },
    async markPlanLoaded() { db.settings.plan_loaded_at = now(); },
    async savePreferences(preferences) { db.settings = { ...db.settings, preferences }; return db.settings; },
    async listTokens() { return tokens.slice(); },
    async createToken({ name, scopes, expires_at }) {
      const token = newTokenString();
      const row = { id: uuid(), name, scopes, expires_at: expires_at || null, token_prefix: token.slice(0, 10), created_at: now(), last_used_at: null, revoked_at: null };
      tokens.unshift(row);
      return { token, row };
    },
    async revokeToken(id) { const t = tokens.find((x) => x.id === id); if (t) t.revoked_at = now(); },
    async listPortfolioLinks() { return portfolioLinks.slice(); },
    async createPortfolioLink({ name, expires_at }) {
      const token = newTokenString("lip_");
      const row = { id: uuid(), name, token_prefix: token.slice(0, 10), created_at: now(), expires_at: expires_at || null, revoked_at: null, last_viewed_at: null, views: 0 };
      portfolioLinks.unshift(row);
      return { token, row: { ...row } };
    },
    async revokePortfolioLink(id) { const l = portfolioLinks.find((x) => x.id === id); if (l) l.revoked_at = now(); },
    async uploadPortfolioImage(blob) { return URL.createObjectURL(blob); },
    async importData({ goals = [], milestones = [], tasks = [], dailyNotes = [] }) {
      db.goals.push(...goals); db.milestones.push(...milestones);
      db.tasks.push(...tasks.map((t) => ({ created_at: now(), ...t })));
      dailyNotes.forEach(upsertBy("daily", "date"));
      recalc();
    },
    newId: uuid,
  };
}
