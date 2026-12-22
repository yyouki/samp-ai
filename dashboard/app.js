import { addTextDrawElement, assessTextDrawViewport, createTextDrawHistory, drawTextDrawLayout, getTextDrawResizeHandle, hitTestTextDrawElement, moveTextDrawElement, removeTextDrawElement, resizeTextDrawElement, serializeTextDrawLayout, updateTextDrawElement, validateTextDrawPreviewLayout } from "./textdraw-preview.js";

const csrfCookieName = document.querySelector('meta[name="samp-ai-csrf-cookie"]')?.content || "__Host-samp-ai-csrf";
const csrfHeaderName = document.querySelector('meta[name="samp-ai-csrf-header"]')?.content || "x-samp-ai-csrf";
const identifierPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const byId = (id) => document.getElementById(id);
const state = {
  scope: null,
  overview: null,
  loading: false,
  scopes: [],
  conversations: [],
  conversationError: null,
  selectedConversationId: null,
  selectedConversation: null,
  conversationRequestId: 0,
  revisions: [],
  revisionError: null,
  selectedRevisionId: null,
  selectedRevision: null,
  revisionRequestId: 0,
  scenes: [],
  sceneError: null,
  selectedSceneDraftId: null,
  selectedScene: null,
  sceneRequestId: 0,
  textDrawLayout: null,
  textDrawWarnings: [],
  selectedTextDrawElementId: null,
  textDrawGesture: null,
  textDrawHistory: null,
  textDrawLayouts: [],
  textDrawRevisions: [],
  textDrawSelectedLayoutId: null,
  textDrawSelectedRevisionId: null,
  textDrawSelectedRevision: null,
  textDrawBaseRevisionId: null,
  textDrawConflictLatestRevision: null,
  textDrawPersistenceStatus: "Choose an authorized project to check TextDraw storage access.",
  textDrawPersistenceKind: "info",
  textDrawAccessible: false,
  textDrawPersistenceBusy: false,
  textDrawProjectRequestId: 0
};

class ApiError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}

function node(tag, className, value) {
  const item = document.createElement(tag);
  if (className) item.className = className;
  if (value !== undefined && value !== null) item.textContent = String(value);
  return item;
}

function setStatus(message, kind = "info") {
  const target = byId("status-message");
  target.className = "status-message status-message--" + kind;
  target.textContent = message;
}

function cookie(name) {
  const prefix = name + "=";
  const part = document.cookie.split(";").map((value) => value.trim()).find((value) => value.startsWith(prefix));
  return part ? part.slice(prefix.length) : "";
}

async function api(path, options = {}) {
  const headers = new Headers(options.headers || {});
  if (options.body !== undefined) headers.set("content-type", "application/json");
  if (options.method && options.method !== "GET") {
    const token = cookie(csrfCookieName);
    if (!token) throw new ApiError("CSRF cookie is missing. Refresh the session before retrying.", 403);
    headers.set(csrfHeaderName, token);
  }
  const response = await fetch(path, { ...options, headers, credentials: "same-origin", cache: "no-store" });
  const raw = await response.text();
  let payload = {};
  if (raw) {
    try { payload = JSON.parse(raw); }
    catch { throw new ApiError("The host returned an unreadable response.", response.status); }
  }
  if (!response.ok) throw new ApiError(payload.error?.message || "Request failed with HTTP " + response.status + ".", response.status);
  return payload.data;
}

function date(value) {
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(parsed) : "—";
}
function status(value) { return String(value || "unknown").replaceAll("_", " "); }
function number(value) { return typeof value === "number" && Number.isFinite(value) ? value.toFixed(3) : "—"; }
function field(label, value, mono = false) {
  const wrapper = node("div", "detail-field");
  wrapper.append(node("dt", "", label), node("dd", mono ? "mono" : "", value ?? "—"));
  return wrapper;
}
function empty(message) { return node("p", "empty-state", message); }
function basePath() {
  if (!state.scope) throw new Error("Select a server and project first.");
  return "/v1/host-admin/servers/" + encodeURIComponent(state.scope.server) + "/projects/" + encodeURIComponent(state.scope.project);
}

const textDrawBasePath = (layoutId) => basePath() + "/textdraw/layouts/" + encodeURIComponent(layoutId);
function currentTextDrawScopeMatches(scope) {
  return Boolean(state.scope && state.scope.server === scope.server && state.scope.project === scope.project);
}
function setTextDrawPersistenceStatus(message, kind = "info") {
  state.textDrawPersistenceStatus = message;
  state.textDrawPersistenceKind = kind;
  renderTextDrawPersistence();
}
function textDrawRevisionLabel(revision) {
  const created = date(revision.createdAt);
  return created + " · " + revision.revisionId.slice(0, 8);
}
function renderTextDrawPersistence() {
  const layoutSelect = byId("textdraw-server-layout-select");
  const revisionSelect = byId("textdraw-revision-select");
  const layoutIds = new Set(state.textDrawLayouts.map((item) => item.layout?.layoutId).filter(Boolean));
  const currentLayoutId = state.textDrawLayout?.layoutId;
  const preferredLayoutId = state.textDrawSelectedLayoutId || currentLayoutId || state.textDrawLayouts[0]?.layout?.layoutId || "";
  layoutSelect.replaceChildren();
  if (!state.scope) {
    layoutSelect.append(new Option("Load a project first", ""));
  } else if (state.textDrawLayouts.length === 0 && !currentLayoutId) {
    layoutSelect.append(new Option(state.textDrawAccessible ? "No saved layouts yet" : "TextDraw storage unavailable", ""));
  } else {
    for (const item of state.textDrawLayouts) {
      layoutSelect.append(new Option(item.layout.layoutId + " · " + date(item.createdAt), item.layout.layoutId));
    }
    if (currentLayoutId && !layoutIds.has(currentLayoutId)) {
      layoutSelect.append(new Option(currentLayoutId + " · local draft", currentLayoutId));
    }
  }
  if (preferredLayoutId) layoutSelect.value = preferredLayoutId;
  state.textDrawSelectedLayoutId = layoutSelect.value || null;

  revisionSelect.replaceChildren();
  if (state.textDrawRevisions.length === 0) {
    revisionSelect.append(new Option("No revisions loaded", ""));
  } else {
    for (const revision of state.textDrawRevisions) {
      revisionSelect.append(new Option(textDrawRevisionLabel(revision), revision.revisionId));
    }
    revisionSelect.value = state.textDrawSelectedRevisionId || state.textDrawRevisions[0].revisionId;
    state.textDrawSelectedRevisionId = revisionSelect.value || null;
  }

  const scoped = Boolean(state.scope);
  const accessible = state.textDrawAccessible;
  const busy = state.textDrawPersistenceBusy;
  byId("textdraw-refresh-server-layouts").disabled = !scoped || busy;
  byId("textdraw-server-layout-select").disabled = !scoped || !accessible || busy || (state.textDrawLayouts.length === 0 && !currentLayoutId);
  byId("textdraw-load-server-layout").disabled = !accessible || !state.textDrawSelectedLayoutId || !layoutIds.has(state.textDrawSelectedLayoutId) || busy;
  byId("textdraw-save-server-layout").disabled = !accessible || !state.textDrawLayout || !state.textDrawSelectedLayoutId ||
    state.textDrawLayout.layoutId !== state.textDrawSelectedLayoutId || state.textDrawLayout.projectId !== state.scope?.project || busy;
  byId("textdraw-revision-select").disabled = !accessible || state.textDrawRevisions.length === 0 || busy;
  byId("textdraw-refresh-revisions").disabled = !accessible || !state.textDrawSelectedLayoutId || busy;
  byId("textdraw-load-revision").disabled = !accessible || !state.textDrawSelectedRevisionId || busy;
  byId("textdraw-compare-revision").disabled = !accessible || !state.textDrawSelectedRevisionId || busy;
  byId("textdraw-restore-revision").disabled = !accessible || !state.textDrawSelectedRevisionId || busy;
  byId("textdraw-rebase-save").hidden = !state.textDrawConflictLatestRevision;
  byId("textdraw-rebase-save").disabled = !accessible || !state.textDrawLayout || !state.textDrawConflictLatestRevision || busy;
  const status = byId("textdraw-persistence-status");
  status.className = "textdraw-persistence-status textdraw-import-status--" + state.textDrawPersistenceKind;
  status.textContent = state.textDrawPersistenceStatus;
}
async function refreshTextDrawLayouts(quiet = false) {
  if (!state.scope) return;
  const scope = { ...state.scope };
  const requestId = state.textDrawProjectRequestId;
  state.textDrawPersistenceBusy = true;
  renderTextDrawPersistence();
  try {
    const layouts = await api(basePath() + "/textdraw/layouts?limit=100");
    if (!currentTextDrawScopeMatches(scope) || requestId !== state.textDrawProjectRequestId) return;
    if (!Array.isArray(layouts) || layouts.length > 100 || layouts.some((item) =>
      !item || !item.layout || typeof item.layout.layoutId !== "string" ||
      item.layout.projectId !== scope.project || typeof item.revisionId !== "string"
    )) throw new Error("The host returned an invalid TextDraw layout list.");
    state.textDrawLayouts = layouts;
    state.textDrawAccessible = true;
    const available = new Set(layouts.map((item) => item.layout.layoutId));
    if (!available.has(state.textDrawSelectedLayoutId)) {
      state.textDrawSelectedLayoutId = state.textDrawLayout?.layoutId ||
        layouts[0]?.layout?.layoutId || null;
    }
    state.textDrawPersistenceStatus = quiet
      ? layouts.length + " saved TextDraw layout(s) available."
      : "Loaded " + layouts.length + " saved TextDraw layout(s) for this project.";
    state.textDrawPersistenceKind = "success";
    renderTextDrawPersistence();
    if (state.textDrawSelectedLayoutId) await refreshTextDrawHistory(true);
  } catch (error) {
    if (!currentTextDrawScopeMatches(scope) || requestId !== state.textDrawProjectRequestId) return;
    state.textDrawAccessible = false;
    state.textDrawLayouts = [];
    state.textDrawRevisions = [];
    state.textDrawSelectedRevision = null;
    state.textDrawPersistenceStatus = error.message || "TextDraw storage access is unavailable.";
    state.textDrawPersistenceKind = "error";
  } finally {
    if (currentTextDrawScopeMatches(scope) && requestId === state.textDrawProjectRequestId) {
      state.textDrawPersistenceBusy = false;
      renderTextDrawPersistence();
    }
  }
}
async function refreshTextDrawHistory(quiet = false) {
  const layoutId = state.textDrawSelectedLayoutId;
  if (!state.scope || !layoutId || !state.textDrawAccessible) return;
  const scope = { ...state.scope };
  const requestId = state.textDrawProjectRequestId;
  try {
    const revisions = await api(textDrawBasePath(layoutId) + "/revisions?limit=100");
    if (!currentTextDrawScopeMatches(scope) || requestId !== state.textDrawProjectRequestId ||
      state.textDrawSelectedLayoutId !== layoutId) return;
    if (!Array.isArray(revisions) || revisions.length > 100 ||
      revisions.some((item) => !item || item.layout?.layoutId !== layoutId || item.layout?.projectId !== scope.project)) {
      throw new Error("The host returned invalid TextDraw revision history.");
    }
    state.textDrawRevisions = revisions;
    if (!revisions.some((item) => item.revisionId === state.textDrawSelectedRevisionId)) {
      state.textDrawSelectedRevisionId = revisions[0]?.revisionId || null;
      state.textDrawSelectedRevision = null;
    }
    if (!quiet) setTextDrawPersistenceStatus("Loaded " + revisions.length + " revision(s) for " + layoutId + ".", "success");
    else renderTextDrawPersistence();
  } catch (error) {
    if (!currentTextDrawScopeMatches(scope) || requestId !== state.textDrawProjectRequestId) return;
    state.textDrawRevisions = [];
    state.textDrawSelectedRevision = null;
    setTextDrawPersistenceStatus(error.message || "Unable to load TextDraw revision history.", "error");
  }
}
function installServerTextDrawRevision(revision, message) {
  if (!revision || !revision.layout || typeof revision.revisionId !== "string") {
    throw new Error("The host returned an invalid TextDraw revision.");
  }
  const validated = validateTextDrawPreviewLayout(revision.layout);
  state.textDrawLayout = validated.layout;
  state.textDrawWarnings = validated.warnings;
  state.selectedTextDrawElementId = validated.layout.elements[0]?.elementId || null;
  state.textDrawBaseRevisionId = revision.revisionId;
  state.textDrawConflictLatestRevision = null;
  byId("textdraw-revision-comparison").hidden = true;
  resetTextDrawHistory(validated.layout, state.selectedTextDrawElementId);
  byId("textdraw-json-input").value = serializeTextDrawLayout(validated.layout);
  byId("textdraw-import-status").className = validated.warnings.length
    ? "textdraw-import-status textdraw-import-status--warning"
    : "textdraw-import-status textdraw-import-status--success";
  byId("textdraw-import-status").textContent = message;
  renderTextDrawPreview();
}
async function loadLatestTextDrawLayout() {
  const layoutId = state.textDrawSelectedLayoutId;
  if (!layoutId || !state.textDrawAccessible) return;
  state.textDrawPersistenceBusy = true;
  renderTextDrawPersistence();
  try {
    const revision = await api(textDrawBasePath(layoutId));
    if (revision.layout?.layoutId !== layoutId || revision.layout?.projectId !== state.scope?.project) {
      throw new Error("The host returned a TextDraw layout outside the selected project.");
    }
    installServerTextDrawRevision(revision, "Loaded latest server revision " + revision.revisionId + ".");
    state.textDrawSelectedRevisionId = revision.revisionId;
    await refreshTextDrawHistory(true);
    setTextDrawPersistenceStatus("Loaded latest revision for " + layoutId + ". Your edits can now be saved as a new revision.", "success");
  } catch (error) {
    setTextDrawPersistenceStatus(error.message || "Unable to load the latest TextDraw layout.", "error");
  } finally {
    state.textDrawPersistenceBusy = false;
    renderTextDrawPersistence();
  }
}
async function getSelectedTextDrawRevision() {
  const revisionId = state.textDrawSelectedRevisionId;
  const layoutId = state.textDrawSelectedLayoutId;
  const scope = state.scope ? { ...state.scope } : null;
  const requestId = state.textDrawProjectRequestId;
  if (!revisionId || !layoutId || !scope || !state.textDrawAccessible) return null;
  if (state.textDrawSelectedRevision?.revision?.revisionId === revisionId) return state.textDrawSelectedRevision;
  const result = await api(basePath() + "/textdraw/revisions/" + encodeURIComponent(revisionId));
  if (!currentTextDrawScopeMatches(scope) || requestId !== state.textDrawProjectRequestId ||
    state.textDrawSelectedRevisionId !== revisionId || state.textDrawSelectedLayoutId !== layoutId) return null;
  if (!result || result.revision?.revisionId !== revisionId ||
    result.revision.layout?.projectId !== scope.project ||
    result.revision.layout?.layoutId !== layoutId) {
    throw new Error("The host returned a TextDraw revision outside the selected layout/project scope.");
  }
  state.textDrawSelectedRevision = result;
  return result;
}
async function loadSelectedTextDrawRevision() {
  state.textDrawPersistenceBusy = true;
  renderTextDrawPersistence();
  try {
    const detail = await getSelectedTextDrawRevision();
    if (!detail) return;
    const latest = state.textDrawLayouts.find((item) => item.layout.layoutId === detail.revision.layout.layoutId);
    const isLatest = latest?.revisionId === detail.revision.revisionId;
    installServerTextDrawRevision(detail.revision, isLatest
      ? "Loaded the latest saved revision."
      : "Loaded a historical snapshot for inspection. Use Restore as new revision to restore it without rewriting history.");
    if (!isLatest) state.textDrawBaseRevisionId = null;
    state.textDrawSelectedLayoutId = detail.revision.layout.layoutId;
    renderTextDrawPersistence();
  } catch (error) {
    setTextDrawPersistenceStatus(error.message || "Unable to load the selected TextDraw revision.", "error");
  } finally {
    state.textDrawPersistenceBusy = false;
    renderTextDrawPersistence();
  }
}
async function compareSelectedTextDrawRevision() {
  state.textDrawPersistenceBusy = true;
  renderTextDrawPersistence();
  try {
    const detail = await getSelectedTextDrawRevision();
    if (!detail) return;
    if (!detail.parentRevision) {
      byId("textdraw-revision-comparison").hidden = true;
      setTextDrawPersistenceStatus("This is the first revision; it has no parent to compare.", "info");
      return;
    }
    const headings = byId("textdraw-revision-comparison").querySelectorAll("h5");
    if (headings[0]) headings[0].textContent = "Parent revision";
    if (headings[1]) headings[1].textContent = "Selected revision";
    byId("textdraw-parent-revision-json").textContent = JSON.stringify(detail.parentRevision.layout, null, 2);
    byId("textdraw-selected-revision-json").textContent = JSON.stringify(detail.revision.layout, null, 2);
    byId("textdraw-revision-comparison").hidden = false;
    setTextDrawPersistenceStatus("Showing the immutable selected revision beside its parent.", "success");
  } catch (error) {
    setTextDrawPersistenceStatus(error.message || "Unable to compare TextDraw revisions.", "error");
  } finally {
    state.textDrawPersistenceBusy = false;
    renderTextDrawPersistence();
  }
}
function newTextDrawRequestId() {
  return "textdraw-" + crypto.randomUUID();
}
async function appendTextDrawRevision(layout, parentRevisionId) {
  return api(textDrawBasePath(layout.layoutId) + "/revisions", {
    method: "POST",
    body: JSON.stringify({
      sourceRequestId: newTextDrawRequestId(),
      ...(parentRevisionId ? { parentRevisionId } : {}),
      layout
    })
  });
}
async function refreshConflictLatest(layoutId) {
  try {
    const latest = await api(textDrawBasePath(layoutId));
    state.textDrawConflictLatestRevision = latest;
    if (state.textDrawLayout && latest.layout?.layoutId === state.textDrawLayout.layoutId) {
      const headings = byId("textdraw-revision-comparison").querySelectorAll("h5");
      if (headings[0]) headings[0].textContent = "Latest server head";
      if (headings[1]) headings[1].textContent = "Local draft (not saved)";
      byId("textdraw-parent-revision-json").textContent = JSON.stringify(latest.layout, null, 2);
      byId("textdraw-selected-revision-json").textContent = JSON.stringify(state.textDrawLayout, null, 2);
      byId("textdraw-revision-comparison").hidden = false;
    }
    state.textDrawPersistenceStatus = "The server head changed. Compare the latest server version with your local draft, then explicitly rebase before saving.";
  } catch (error) {
    if (error.status === 404) {
      state.textDrawConflictLatestRevision = null;
      state.textDrawPersistenceStatus = "The server reports a revision conflict. Refresh the layout list before retrying.";
    } else {
      state.textDrawPersistenceStatus = error.message || "The latest server revision could not be loaded.";
    }
  }
  state.textDrawPersistenceKind = "error";
  await refreshTextDrawHistory(true);
  renderTextDrawPersistence();
}
async function saveTextDrawDraft(rebase = false) {
  const layout = state.textDrawLayout;
  const layoutId = state.textDrawSelectedLayoutId;
  if (!layout || !layoutId || layout.layoutId !== layoutId || layout.projectId !== state.scope?.project) {
    setTextDrawPersistenceStatus("The editor layout must match the selected server layout and project.", "error");
    return;
  }
  if (state.textDrawPersistenceBusy || !state.textDrawAccessible) return;
  state.textDrawPersistenceBusy = true;
  renderTextDrawPersistence();
  try {
    let parentRevisionId = state.textDrawBaseRevisionId;
    if (rebase) {
      const latest = state.textDrawConflictLatestRevision || await api(textDrawBasePath(layoutId));
      if (!latest?.revisionId || latest.layout?.layoutId !== layoutId) {
        throw new Error("Reload the latest server revision before rebasing this draft.");
      }
      if (!window.confirm("Save your current local draft as a new revision after server revision " + latest.revisionId + "? The server layout will not be overwritten.")) return;
      parentRevisionId = latest.revisionId;
    } else if (!parentRevisionId) {
      try {
        const latest = await api(textDrawBasePath(layoutId));
        if (latest?.revisionId) {
          state.textDrawConflictLatestRevision = latest;
          await refreshTextDrawHistory(true);
          throw new ApiError("This layout already has server history. Load the latest revision, compare your draft, or explicitly rebase before saving.", 409);
        }
      } catch (error) {
        if (error.status !== 404) throw error;
      }
    }
    const created = await appendTextDrawRevision(layout, parentRevisionId);
    installServerTextDrawRevision(created, "Saved new immutable revision " + created.revisionId + ".");
    state.textDrawSelectedLayoutId = layoutId;
    state.textDrawConflictLatestRevision = null;
    await refreshTextDrawLayouts(true);
    state.textDrawSelectedLayoutId = layoutId;
    await refreshTextDrawHistory(true);
    state.textDrawSelectedRevisionId = created.revisionId;
    setTextDrawPersistenceStatus("Saved revision " + created.revisionId + ". The game server has not been changed.", "success");
  } catch (error) {
    if (error.status === 409) {
      await refreshConflictLatest(layoutId);
      setTextDrawPersistenceStatus("Save rejected because the stored head is newer. Your local draft is preserved; inspect the latest revision and explicitly rebase to append it.", "error");
    } else {
      setTextDrawPersistenceStatus(error.message || "Unable to save the TextDraw revision.", "error");
    }
  } finally {
    state.textDrawPersistenceBusy = false;
    renderTextDrawPersistence();
  }
}
async function restoreSelectedTextDrawRevision() {
  if (!state.textDrawSelectedRevisionId || !state.textDrawAccessible || state.textDrawPersistenceBusy) return;
  state.textDrawPersistenceBusy = true;
  renderTextDrawPersistence();
  try {
    const detail = await getSelectedTextDrawRevision();
    if (!detail) return;
    const layout = detail.revision.layout;
    const latest = await api(textDrawBasePath(layout.layoutId));
    if (!latest?.revisionId || latest.layout?.layoutId !== layout.layoutId) {
      throw new Error("The latest server head could not be verified. No restore was written.");
    }
    if (!window.confirm("Restore revision " + detail.revision.revisionId + " as a new revision after " + latest.revisionId + "? Existing revision history will remain unchanged.")) return;
    const created = await appendTextDrawRevision(layout, latest.revisionId);
    installServerTextDrawRevision(created, "Restored " + detail.revision.revisionId + " as new revision " + created.revisionId + ".");
    state.textDrawSelectedLayoutId = layout.layoutId;
    state.textDrawSelectedRevisionId = created.revisionId;
    await refreshTextDrawLayouts(true);
    state.textDrawSelectedLayoutId = layout.layoutId;
    await refreshTextDrawHistory(true);
    state.textDrawSelectedRevisionId = created.revisionId;
    setTextDrawPersistenceStatus("Restore appended as revision " + created.revisionId + ". The live game server is unchanged.", "success");
  } catch (error) {
    if (error.status === 409) {
      await refreshConflictLatest(state.textDrawSelectedLayoutId || "");
      setTextDrawPersistenceStatus("Restore was not written because the server head changed. Refresh history and retry against the current head.", "error");
    } else {
      setTextDrawPersistenceStatus(error.message || "Unable to restore the selected TextDraw revision.", "error");
    }
  } finally {
    state.textDrawPersistenceBusy = false;
    renderTextDrawPersistence();
  }
}

function renderApprovals() {
  const host = byId("approvals-list");
  host.replaceChildren();
  const requests = state.overview?.approvals?.requests || [];
  byId("approval-count").textContent = String(requests.filter((item) => item.status === "pending").length);
  if (!requests.length) { host.append(empty("No pending approval requests for this project.")); return; }
  for (const request of requests) {
    const card = node("article", "review-card");
    const header = node("div", "card-header");
    header.append(node("span", "status-pill status-pill--" + request.status, status(request.status)), node("time", "muted", date(request.createdAt)));
    card.append(header, node("h4", "", request.toolId));
    const metadata = node("dl", "metadata-grid");
    metadata.append(field("Requested by", request.requestedBy), field("Request ID", request.approvalRequestId, true), field("Revision ID", request.revisionId, true), field("Draft hash", request.draftHash, true));
    card.append(metadata);
    if (request.status === "pending") {
      const actions = node("div", "card-actions");
      const approve = node("button", "button button--primary", "Approve draft");
      approve.type = "button";
      approve.addEventListener("click", () => decide(request, "approve"));
      const reject = node("button", "button button--danger", "Reject");
      reject.type = "button";
      reject.addEventListener("click", () => decide(request, "reject"));
      actions.append(approve, reject);
      card.append(actions);
    }
    host.append(card);
  }
}

async function decide(request, decision) {
  if (state.loading) return;
  let body = {};
  if (decision === "approve") {
    if (!window.confirm("Approve this exact draft revision? This issues an approval receipt; it does not apply the mapping to the server.")) return;
  } else {
    const reason = window.prompt("Enter a reason for rejecting this draft:");
    if (reason === null) return;
    if (!reason.trim()) { setStatus("A rejection reason is required.", "error"); return; }
    body = { reason: reason.trim() };
  }
  try {
    setStatus("Submitting reviewer decision…");
    await api(basePath() + "/approvals/" + encodeURIComponent(request.approvalRequestId) + "/" + decision, { method: "POST", body: JSON.stringify(body) });
    setStatus(decision === "approve" ? "Approval receipt issued." : "Approval request rejected.", "success");
    await loadProject(false);
  } catch (error) { setStatus(error.message, "error"); }
}

function renderObjects() {
  const host = byId("objects-list");
  host.replaceChildren();
  const records = state.overview?.objects || [];
  const filter = byId("object-filter").value;
  const objects = filter === "all" ? records : records.filter((item) => item.status === filter);
  byId("object-count").textContent = String(records.length);
  if (!objects.length) { host.append(empty("No objects match this status filter.")); return; }
  for (const record of objects) {
    const card = node("article", "object-card");
    const header = node("div", "card-header");
    header.append(node("span", "status-pill status-pill--" + record.status, status(record.status)), node("span", "muted", "Updated " + date(record.updatedAt)));
    const position = record.snapshot?.position || {};
    card.append(header, node("h4", "", "Model " + record.snapshot?.modelId), node("p", "mono object-id", record.objectId), node("p", "muted", "Position: " + [position.x, position.y, position.z].map(number).join(", ")));
    const inspect = node("button", "button button--quiet", "Inspect object");
    inspect.type = "button";
    inspect.addEventListener("click", () => inspectObject(record.objectId));
    card.append(inspect);
    host.append(card);
  }
}

function renderDecisions() {
  const host = byId("decisions-list");
  host.replaceChildren();
  const decisions = state.overview?.approvals?.decisions || [];
  if (!decisions.length) { host.append(empty("No approval decisions have been recorded for this project.")); return; }
  for (const decision of decisions) {
    const card = node("article", "review-card");
    const header = node("div", "card-header");
    header.append(node("span", "status-pill status-pill--" + decision.decision, status(decision.decision)), node("time", "muted", date(decision.decidedAt)));
    const metadata = node("dl", "metadata-grid");
    metadata.append(field("Decided by", decision.decidedBy), field("Approval request", decision.approvalRequestId, true), field("Revision ID", decision.revisionId, true));
    if (decision.rejectionReason) metadata.append(field("Reason", decision.rejectionReason));
    if (decision.approvalId) metadata.append(field("Approval receipt ID", decision.approvalId, true));
    card.append(header, node("h4", "", decision.toolId), metadata);
    host.append(card);
  }
}

async function inspectObject(objectId) {
  const inspector = byId("object-inspector");
  const detail = byId("object-detail");
  const eventsHost = byId("object-events");
  inspector.hidden = false;
  detail.replaceChildren(node("p", "muted", "Loading object details…"));
  eventsHost.replaceChildren();
  try {
    const id = encodeURIComponent(objectId);
    const [record, events] = await Promise.all([api(basePath() + "/objects/" + id), api(basePath() + "/objects/" + id + "/events?limit=100")]);
    const position = record.snapshot?.position || {};
    const details = node("dl", "metadata-grid metadata-grid--detail");
    details.append(field("Object ID", record.objectId, true), field("Status", status(record.status)), field("Model ID", record.snapshot?.modelId), field("Revision ID", record.revisionId, true), field("Runtime object ID", record.runtimeObjectId), field("Generation", record.generation), field("Created by", record.createdBy), field("Created at", date(record.createdAt)), field("Position", [position.x, position.y, position.z].map(number).join(", ")));
    detail.replaceChildren(details);
    if (!Array.isArray(events) || !events.length) eventsHost.append(empty("No lifecycle events are recorded."));
    else for (const event of events) {
      const item = node("article", "event-item");
      item.append(node("strong", "", status(event.operationKind)), node("time", "muted", date(event.occurredAt)), node("p", "", event.reason || "No reason recorded."), node("small", "mono muted", event.operationId));
      eventsHost.append(item);
    }
    inspector.scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (error) { detail.replaceChildren(node("p", "error-text", error.message)); }
}

async function loadAccessibleProjects() {
  const select = byId("project-scope-select");
  const refresh = byId("discover-projects-button");
  const message = byId("scope-discovery-message");
  refresh.disabled = true;
  select.replaceChildren(node("option", "", "Loading authorized project scopes…"));

  try {
    const result = await api("/v1/host-admin/scopes?limit=200");
    if (!Array.isArray(result)) throw new Error("The host returned an invalid project-scope list.");
    state.scopes = result.filter((scope) =>
      scope &&
      typeof scope.serverInstanceId === "string" &&
      identifierPattern.test(scope.serverInstanceId) &&
      typeof scope.projectId === "string" &&
      identifierPattern.test(scope.projectId)
    );

    const placeholder = node("option", "", "Choose an authorized project…");
    placeholder.value = "";
    select.replaceChildren(placeholder);
    state.scopes.forEach((scope, index) => {
      const option = node("option", "", scope.serverInstanceId + " / " + scope.projectId);
      option.value = String(index);
      select.append(option);
    });

    const server = byId("server-input").value.trim();
    const project = byId("project-input").value.trim();
    const selectedIndex = state.scopes.findIndex((scope) =>
      scope.serverInstanceId === server && scope.projectId === project
    );
    if (selectedIndex >= 0) select.value = String(selectedIndex);

    message.textContent = state.scopes.length
      ? state.scopes.length + " exact project scope(s) are available. Server-wide grants are not expanded; enter their project IDs manually."
      : "No exact project scopes found. Server-wide grants are not expanded; enter the server and project IDs manually.";
  } catch (error) {
    state.scopes = [];
    const placeholder = node("option", "", "Project discovery unavailable");
    placeholder.value = "";
    select.replaceChildren(placeholder);
    message.textContent = error.message + " Manual server/project entry remains available.";
  } finally {
    refresh.disabled = false;
  }
}

function selectAccessibleProject() {
  const selectedValue = byId("project-scope-select").value;
  if (selectedValue === "") return; // Keep manual IDs unchanged when the placeholder is selected.
  const index = Number(selectedValue);
  if (!Number.isInteger(index)) return;
  const scope = state.scopes[index];
  if (!scope) return;
  byId("server-input").value = scope.serverInstanceId;
  byId("project-input").value = scope.projectId;
}

function renderConversations() {
  const list = byId("conversation-list");
  const detail = byId("conversation-detail");
  list.replaceChildren();
  byId("conversation-count").textContent = String(state.conversations.length);

  if (state.conversationError) {
    list.append(node("p", "empty-state", "Conversation history is unavailable: " + state.conversationError));
  } else if (!state.conversations.length) {
    list.append(empty("No conversations were found for this actor in the selected project."));
  } else {
    for (const conversation of state.conversations) {
      const button = node("button", "conversation-card" + (
        state.selectedConversationId === conversation.sessionId ? " is-selected" : ""
      ));
      button.type = "button";
      button.setAttribute("aria-pressed", String(state.selectedConversationId === conversation.sessionId));
      const heading = node("div", "conversation-card__heading");
      heading.append(
        node("strong", "", conversation.title || "Untitled conversation"),
        node("time", "muted", date(conversation.updatedAt))
      );
      button.append(
        heading,
        node("p", "conversation-card__preview", conversation.preview || "No preview text."),
        node("small", "muted", conversation.messageCount + " messages · " + conversation.sessionId)
      );
      button.addEventListener("click", () => void openConversation(conversation.sessionId));
      list.append(button);
    }
  }

  detail.replaceChildren();
  if (state.selectedConversationId && !state.selectedConversation) {
    detail.append(node("p", "muted", "Loading conversation…"));
    return;
  }
  const messages = state.selectedConversation?.messages;
  if (!Array.isArray(messages)) {
    detail.append(node("p", "empty-state", "Select a conversation to inspect its read-only message history."));
    return;
  }
  if (!messages.length) {
    detail.append(node("p", "empty-state", "This conversation has no retained messages."));
    return;
  }

  const heading = node("div", "conversation-detail__heading");
  const summary = state.conversations.find((item) => item.sessionId === state.selectedConversationId);
  heading.append(
    node("h3", "", summary?.title || "Conversation"),
    node("p", "muted mono", "Session " + state.selectedConversationId)
  );
  const transcript = node("div", "conversation-transcript");
  for (const message of messages) {
    const item = node("article", "conversation-message conversation-message--" + message.role);
    const role = message.role === "tool"
      ? "Tool · " + String(message.name || "unknown")
      : message.role === "assistant" ? "Assistant" : "User";
    item.append(node("div", "conversation-message__role", role));
    item.append(node("p", "conversation-message__content", message.content));
    if (message.role === "assistant" && Array.isArray(message.toolCalls) && message.toolCalls.length) {
      const names = message.toolCalls.map((call) => String(call.name || "unnamed tool"));
      item.append(node("small", "muted", "Tool calls: " + names.join(", ")));
    }
    transcript.append(item);
  }
  detail.append(heading, transcript);
}

async function openConversation(sessionId) {
  const requestId = ++state.conversationRequestId;
  state.selectedConversationId = sessionId;
  state.selectedConversation = null;
  renderConversations();
  try {
    const result = await api(
      basePath() + "/conversations?sessionId=" + encodeURIComponent(sessionId) + "&limit=100"
    );
    if (requestId !== state.conversationRequestId) return;
    if (
      !result ||
      result.sessionId !== sessionId ||
      !Array.isArray(result.messages)
    ) {
      throw new Error("The host returned an invalid conversation response.");
    }
    state.selectedConversation = result;
    renderConversations();
  } catch (error) {
    if (requestId !== state.conversationRequestId) return;
    state.selectedConversation = null;
    const detail = byId("conversation-detail");
    detail.replaceChildren(node("p", "error-text", error.message));
  }
}


function formatVector(value) {
  return [value.x, value.y, value.z].map((part) => Number(part).toFixed(3)).join(", ");
}

function drawMappingPreview(canvas, revision, parentRevision) {
  const bounds = canvas.getBoundingClientRect();
  const width = Math.max(320, Math.floor(bounds.width || 640));
  const height = Math.max(260, Math.floor(bounds.height || 360));
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, width, height);
  const entries = [
    ...(parentRevision ? [{ value: parentRevision, label: "Previous", previous: true }] : []),
    { value: revision, label: "Selected", previous: false }
  ];
  const center = {
    x: entries.reduce((sum, item) => sum + item.value.position.x, 0) / entries.length,
    y: entries.reduce((sum, item) => sum + item.value.position.y, 0) / entries.length,
    z: entries.reduce((sum, item) => sum + item.value.position.z, 0) / entries.length
  };
  const span = Math.max(4, ...entries.flatMap((item) => [
    Math.abs(item.value.position.x - center.x),
    Math.abs(item.value.position.y - center.y),
    Math.abs(item.value.position.z - center.z)
  ]));
  const scale = Math.max(0.08, Math.min(30, width * 0.27 / span, height * 0.25 / span));
  const project = (x, y, z) => ({
    x: width / 2 + ((x - center.x) - (y - center.y)) * scale * 0.72,
    y: height / 2 + ((x - center.x) + (y - center.y)) * scale * 0.36 - (z - center.z) * scale * 0.82
  });

  // Ground grid is relative to the selected revision pair.
  ctx.save();
  ctx.strokeStyle = "rgba(145, 163, 190, 0.18)";
  ctx.lineWidth = 1;
  ctx.setLineDash([3, 5]);
  for (let offset = -5; offset <= 5; offset += 1) {
    const a = project(center.x + offset, center.y - 5, center.z);
    const b = project(center.x + offset, center.y + 5, center.z);
    const c = project(center.x - 5, center.y + offset, center.z);
    const d = project(center.x + 5, center.y + offset, center.z);
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(c.x, c.y); ctx.lineTo(d.x, d.y); ctx.stroke();
  }
  ctx.restore();

  // Wireframe boxes are schematic placeholders, not GTA model geometry.
  const edges = [[4,5],[5,6],[6,7],[7,4],[0,4],[1,5],[2,6],[3,7]];
  for (const entry of entries) {
    const item = entry.value, angle = item.rotation.z * Math.PI / 180;
    const cos = Math.cos(angle), sin = Math.sin(angle);
    const local = [
      [-0.65,-0.4,0],[0.65,-0.4,0],[0.65,0.4,0],[-0.65,0.4,0],
      [-0.65,-0.4,1],[0.65,-0.4,1],[0.65,0.4,1],[-0.65,0.4,1]
    ];
    const points = local.map(([lx,ly,lz]) => project(
      item.position.x + lx*cos - ly*sin,
      item.position.y + lx*sin + ly*cos,
      item.position.z + lz
    ));
    ctx.save();
    ctx.strokeStyle = entry.previous ? "#8d9aaf" : "#75baff";
    ctx.fillStyle = entry.previous ? "rgba(141,154,175,.07)" : "rgba(117,186,255,.13)";
    ctx.lineWidth = entry.previous ? 1.5 : 2.2;
    ctx.setLineDash(entry.previous ? [5,4] : []);
    ctx.beginPath();
    ctx.moveTo(points[0].x,points[0].y); ctx.lineTo(points[1].x,points[1].y);
    ctx.lineTo(points[2].x,points[2].y); ctx.lineTo(points[3].x,points[3].y);
    ctx.closePath(); ctx.fill(); ctx.stroke();
    for (const [from,to] of edges) {
      ctx.beginPath(); ctx.moveTo(points[from].x,points[from].y);
      ctx.lineTo(points[to].x,points[to].y); ctx.stroke();
    }
    ctx.setLineDash([]);
    const origin = project(item.position.x,item.position.y,item.position.z+1.15);
    const heading = project(item.position.x+Math.cos(angle)*1.65,item.position.y+Math.sin(angle)*1.65,item.position.z+1.15);
    ctx.strokeStyle = entry.previous ? "#8d9aaf" : "#f0c36a";
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(origin.x,origin.y); ctx.lineTo(heading.x,heading.y); ctx.stroke();
    ctx.fillStyle = entry.previous ? "#aab5c5" : "#d8eaff";
    ctx.font = "600 11px system-ui, sans-serif";
    ctx.fillText(entry.label + " · model " + item.modelId,points[4].x+8,points[4].y-8);
    ctx.restore();
  }
  ctx.fillStyle = "#91a0b5";
  ctx.font = "11px system-ui, sans-serif";
  ctx.fillText("X / Y ground plane · Z elevation",14,height-14);
  canvas.setAttribute("aria-label","Isometric schematic for model "+revision.modelId+" at "+formatVector(revision.position));
}

function renderRevisions() {
  const list = byId("revision-list");
  const placeholder = byId("revision-placeholder");
  const inspector = byId("revision-inspector");
  list.replaceChildren();
  byId("revision-count").textContent = String(state.revisions.length);
  if (state.revisionError) {
    list.append(node("p","empty-state","Mapping revision history is unavailable: "+state.revisionError));
  } else if (!state.revisions.length) {
    list.append(empty("No mapping revisions were found in this project."));
  } else {
    for (const revision of state.revisions) {
      const button = node("button","revision-card"+(state.selectedRevisionId===revision.revisionId?" is-selected":""));
      button.type = "button";
      button.setAttribute("aria-pressed",String(state.selectedRevisionId===revision.revisionId));
      button.append(
        node("strong","","Model "+revision.modelId+" · "+revision.objectId),
        node("span","muted",date(revision.createdAt)),
        node("small","muted","Revision "+revision.revisionId)
      );
      button.addEventListener("click",()=>void openMappingRevision(revision.revisionId));
      list.append(button);
    }
  }
  const selected = state.selectedRevision;
  placeholder.hidden = Boolean(selected);
  inspector.hidden = !selected;
  if (!selected) {
    placeholder.textContent = state.selectedRevisionId
      ? "Loading mapping revision…"
      : "Select an immutable revision to preview its position and rotation.";
    return;
  }
  const revision = selected.revision, meta = byId("revision-meta");
  meta.replaceChildren();
  const fields = [
    ["Object ID",revision.objectId],["Model ID",revision.modelId],
    ["Position (X, Y, Z)",formatVector(revision.position)],
    ["Rotation (X, Y, Z)",formatVector(revision.rotation)],
    ["Interior ID",revision.interiorId],["Virtual world ID",revision.virtualWorldId],
    ["Created by",revision.createdBy],["Created at",date(revision.createdAt)],
    ["Content SHA-256",revision.contentHash],["Parent revision",revision.parentRevisionId||"None"]
  ];
  for (const [label,value] of fields) {
    const item=node("div","revision-meta__item");
    item.append(node("dt","muted",label),node("dd","",value));
    meta.append(item);
  }
  byId("revision-preview-caption").textContent = selected.parentRevision
    ? "Dashed outline: parent revision. Solid outline: selected revision."
    : "No parent revision is recorded. Only the selected immutable revision is shown.";
  drawMappingPreview(byId("revision-preview-canvas"),revision,selected.parentRevision);
}

async function openMappingRevision(revisionId) {
  const requestId=++state.revisionRequestId;
  state.selectedRevisionId=revisionId;
  state.selectedRevision=null;
  renderRevisions();
  try {
    const result=await api(basePath()+"/revisions/"+encodeURIComponent(revisionId));
    if (requestId!==state.revisionRequestId) return;
    if (!result || result.revision?.revisionId!==revisionId) throw new Error("The host returned an invalid mapping revision response.");
    state.selectedRevision=result;
    renderRevisions();
  } catch(error) {
    if (requestId!==state.revisionRequestId) return;
    state.selectedRevision=null;
    byId("revision-placeholder").hidden=false;
    byId("revision-inspector").hidden=true;
    byId("revision-placeholder").textContent=error.message||"Unable to load mapping revision.";
  }
}


function drawMappingScenePreview(canvas, scene) {
  const bounds = canvas.getBoundingClientRect();
  const width = Math.max(320, Math.floor(bounds.width || 720));
  const height = Math.max(320, Math.floor(bounds.height || 520));
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, width, height);

  const placements = scene.objects.flatMap((item) => [
    ...(item.parentRevision ? [{ value: item.parentRevision, previous: true, objectId: item.revision.objectId }] : []),
    { value: item.revision, previous: false, objectId: item.revision.objectId }
  ]);
  const xs = placements.map((item) => item.value.position.x);
  const ys = placements.map((item) => item.value.position.y);
  const zs = placements.map((item) => item.value.position.z);
  const center = {
    x: (Math.min(...xs) + Math.max(...xs)) / 2,
    y: (Math.min(...ys) + Math.max(...ys)) / 2,
    z: (Math.min(...zs) + Math.max(...zs)) / 2
  };
  const span = Math.max(
    12,
    Math.max(...xs) - Math.min(...xs),
    Math.max(...ys) - Math.min(...ys),
    Math.max(...zs) - Math.min(...zs)
  );
  const scale = Math.max(0.035, Math.min(24, width * 0.42 / span, height * 0.31 / span));
  const project = (x, y, z) => ({
    x: width / 2 + ((x - center.x) - (y - center.y)) * scale * 0.72,
    y: height / 2 + ((x - center.x) + (y - center.y)) * scale * 0.36 - (z - center.z) * scale * 0.82
  });

  // Draw a bounded isometric grid around the selected scene extent.
  ctx.save();
  ctx.strokeStyle = "rgba(145, 163, 190, 0.17)";
  ctx.lineWidth = 1;
  ctx.setLineDash([3, 5]);
  for (let offset = -5; offset <= 5; offset += 1) {
    const a = project(center.x + offset * span / 10, center.y - span / 2, center.z);
    const b = project(center.x + offset * span / 10, center.y + span / 2, center.z);
    const c = project(center.x - span / 2, center.y + offset * span / 10, center.z);
    const d = project(center.x + span / 2, center.y + offset * span / 10, center.z);
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(c.x, c.y); ctx.lineTo(d.x, d.y); ctx.stroke();
  }
  ctx.restore();

  // Each object is a schematic cuboid. Parent transforms are drawn as ghosts.
  const corners = [
    [-0.65,-0.4,0],[0.65,-0.4,0],[0.65,0.4,0],[-0.65,0.4,0],
    [-0.65,-0.4,1],[0.65,-0.4,1],[0.65,0.4,1],[-0.65,0.4,1]
  ];
  const edges = [[0,1],[1,2],[2,3],[3,0],[4,5],[5,6],[6,7],[7,4],[0,4],[1,5],[2,6],[3,7]];
  function drawObject(item, objectId, previous) {
    const angle = item.rotation.z * Math.PI / 180;
    const cos = Math.cos(angle), sin = Math.sin(angle);
    const points = corners.map(([lx,ly,lz]) => project(
      item.position.x + lx*cos - ly*sin,
      item.position.y + lx*sin + ly*cos,
      item.position.z + lz
    ));
    ctx.save();
    ctx.strokeStyle = previous ? "#8d9aaf" : "#75baff";
    ctx.fillStyle = previous ? "rgba(141,154,175,.035)" : "rgba(117,186,255,.11)";
    ctx.lineWidth = previous ? 1.1 : 1.8;
    ctx.setLineDash(previous ? [4,4] : []);
    ctx.beginPath();
    for (const [from,to] of edges) {
      ctx.moveTo(points[from].x,points[from].y);
      ctx.lineTo(points[to].x,points[to].y);
    }
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(points[0].x,points[0].y);
    ctx.lineTo(points[1].x,points[1].y);
    ctx.lineTo(points[2].x,points[2].y);
    ctx.lineTo(points[3].x,points[3].y);
    ctx.closePath(); ctx.fill();
    ctx.setLineDash([]);

    const origin = project(item.position.x,item.position.y,item.position.z+1.1);
    const heading = project(item.position.x+Math.cos(angle)*1.55,item.position.y+Math.sin(angle)*1.55,item.position.z+1.1);
    ctx.strokeStyle = previous ? "#8d9aaf" : "#f0c36a";
    ctx.lineWidth = 1.8;
    ctx.beginPath(); ctx.moveTo(origin.x,origin.y); ctx.lineTo(heading.x,heading.y); ctx.stroke();
    if (!previous) {
      ctx.fillStyle = "#d8eaff";
      ctx.font = "600 10px system-ui, sans-serif";
      ctx.fillText(objectId,points[4].x+6,points[4].y-5);
    }
    ctx.restore();
  }

  for (const object of scene.objects) {
    if (object.parentRevision) drawObject(object.parentRevision,object.revision.objectId,true);
    drawObject(object.revision,object.revision.objectId,false);
  }
  ctx.fillStyle = "#91a0b5";
  ctx.font = "11px system-ui, sans-serif";
  ctx.fillText("Dashed: per-object parent transform · Solid: latest revision",14,height-14);
  canvas.setAttribute("aria-label",
    "Multi-object isometric schematic for draft " + scene.draftId +
    ", showing " + scene.objects.length + " object revisions."
  );
}

function renderScenes() {
  const list = byId("scene-list");
  const placeholder = byId("scene-placeholder");
  const inspector = byId("scene-inspector");
  list.replaceChildren();
  byId("scene-count").textContent = String(state.scenes.length);

  if (state.sceneError) {
    list.append(node("p","empty-state","Mapping scenes are unavailable: "+state.sceneError));
  } else if (!state.scenes.length) {
    list.append(empty("No multi-object mapping draft groups were found in this project."));
  } else {
    for (const scene of state.scenes) {
      const button=node("button","scene-card"+(state.selectedSceneDraftId===scene.draftId?" is-selected":""));
      button.type="button";
      button.setAttribute("aria-pressed",String(state.selectedSceneDraftId===scene.draftId));
      button.append(
        node("strong","","Draft "+scene.draftId),
        node("span","muted",scene.objectCount+" objects"),
        node("small","muted","Updated "+date(scene.updatedAt))
      );
      button.addEventListener("click",()=>void openMappingScene(scene.draftId));
      list.append(button);
    }
  }

  const selected=state.selectedScene;
  placeholder.hidden=Boolean(selected);
  inspector.hidden=!selected;
  if (!selected) {
    placeholder.textContent=state.selectedSceneDraftId
      ? "Loading mapping scene…"
      : "Select a draft group to inspect its objects together.";
    return;
  }

  const scene=selected;
  byId("scene-summary").textContent =
    scene.objects.length+" of "+scene.objectCount+" objects · draft "+scene.draftId+
    (scene.truncated?" · showing the first bounded set":"");
  const entries=byId("scene-object-list");
  entries.replaceChildren();
  for (const item of scene.objects) {
    const revision=item.revision;
    const row=node("article","scene-object");
    row.append(
      node("strong",""," "+revision.objectId+" · model "+revision.modelId),
      node("span","muted","Position "+formatVector(revision.position)),
      node("span","muted","Rotation "+formatVector(revision.rotation)),
      node("small","muted","Interior "+revision.interiorId+" · virtual world "+revision.virtualWorldId)
    );
    if (item.parentRevision) {
      row.append(node("small","muted","Compared with parent "+item.parentRevision.revisionId));
    } else {
      row.append(node("small","muted","No parent revision recorded"));
    }
    entries.append(row);
  }
  drawMappingScenePreview(byId("scene-preview-canvas"),scene);
}

async function openMappingScene(draftId) {
  const requestId=++state.sceneRequestId;
  state.selectedSceneDraftId=draftId;
  state.selectedScene=null;
  renderScenes();
  try {
    const result=await api(basePath()+"/scenes/"+encodeURIComponent(draftId)+"?limit=200");
    if (requestId!==state.sceneRequestId) return;
    if (!result || result.draftId!==draftId || !Array.isArray(result.objects)) {
      throw new Error("The host returned an invalid mapping scene response.");
    }
    state.selectedScene=result;
    renderScenes();
  } catch(error) {
    if (requestId!==state.sceneRequestId) return;
    state.selectedScene=null;
    byId("scene-placeholder").hidden=false;
    byId("scene-inspector").hidden=true;
    byId("scene-placeholder").textContent=error.message||"Unable to load mapping scene.";
  }
}

async function loadProject(showLoading = true) {
  const server = byId("server-input").value.trim();
  const project = byId("project-input").value.trim();
  if (!identifierPattern.test(server) || !identifierPattern.test(project)) { setStatus("Server and project IDs must be valid identifiers (1–128 characters).", "error"); return; }
  if (state.loading) return;
  if (state.textDrawPersistenceBusy) {
    setStatus("Finish the current TextDraw server operation before switching project scope.", "error");
    return;
  }
  const scopeChanged = !state.scope || state.scope.server !== server || state.scope.project !== project;
  state.loading = true;
  state.scope = { server, project };
  if (scopeChanged) {
    state.textDrawProjectRequestId += 1;
    state.textDrawLayouts = [];
    state.textDrawRevisions = [];
    state.textDrawSelectedLayoutId = null;
    state.textDrawSelectedRevisionId = null;
    state.textDrawSelectedRevision = null;
    state.textDrawBaseRevisionId = null;
    state.textDrawConflictLatestRevision = null;
    state.textDrawAccessible = false;
    state.textDrawLayout = null;
    state.textDrawWarnings = [];
    state.selectedTextDrawElementId = null;
    state.textDrawHistory = null;
    state.textDrawPersistenceStatus = "Checking TextDraw storage permission for this project…";
    state.textDrawPersistenceKind = "info";
    byId("textdraw-revision-comparison").hidden = true;
    renderTextDrawPreview();
    renderTextDrawPersistence();
  }
  byId("scope-label").textContent = server + " / " + project;
  byId("refresh-button").disabled = true;
  if (showLoading) setStatus("Loading project overview…");
  const query = new URLSearchParams({ approvalStatus: "pending", approvalLimit: "100", objectLimit: "100" });
  try {
    state.overview = await api(basePath() + "/overview?" + query.toString());
    state.conversationRequestId += 1;
    state.selectedConversationId = null;
    state.selectedConversation = null;
    state.conversations = [];
    state.conversationError = null;
    state.revisionRequestId += 1;
    state.selectedRevisionId = null;
    state.selectedRevision = null;
    state.revisions = [];
    state.revisionError = null;
    state.sceneRequestId += 1;
    state.scenes = [];
    state.sceneError = null;
    state.selectedSceneDraftId = null;
    state.selectedScene = null;
    try {
      const conversations = await api(basePath() + "/conversations?limit=50");
      if (!Array.isArray(conversations)) throw new Error("The host returned an invalid conversation list.");
      state.conversations = conversations;
    } catch (conversationError) {
      state.conversationError = conversationError.message || "Conversation history could not be loaded.";
    }
    try {
      const revisions = await api(basePath() + "/revisions?limit=100");
      if (!Array.isArray(revisions)) throw new Error("The host returned an invalid mapping revision list.");
      state.revisions = revisions;
    } catch (revisionError) {
      state.revisionError = revisionError.message || "Mapping revision history could not be loaded.";
    }
    try {
      const scenes = await api(basePath() + "/scenes?limit=50");
      if (!Array.isArray(scenes)) throw new Error("The host returned an invalid mapping scene list.");
      state.scenes = scenes;
    } catch (sceneError) {
      state.sceneError = sceneError.message || "Mapping scenes could not be loaded.";
    }
    await refreshTextDrawLayouts(true);
    const url = new URL(window.location.href);
    url.searchParams.set("server", server);
    url.searchParams.set("project", project);
    window.history.replaceState({}, "", url);
    renderApprovals(); renderObjects(); renderDecisions(); renderConversations(); renderRevisions(); renderScenes(); renderTextDrawPersistence();
    setStatus("Project overview loaded. Mapping history and TextDraw persistence are separate from live game-world changes.", "success");
  } catch (error) {
    state.overview = null;
    state.conversationRequestId += 1;
    state.conversations = [];
    state.conversationError = error.message;
    state.selectedConversationId = null;
    state.selectedConversation = null;
    state.revisionRequestId += 1;
    state.revisions = [];
    state.revisionError = error.message;
    state.selectedRevisionId = null;
    state.selectedRevision = null;
    state.sceneRequestId += 1;
    state.scenes = [];
    state.sceneError = error.message;
    state.selectedSceneDraftId = null;
    state.selectedScene = null;
    renderApprovals(); renderObjects(); renderDecisions(); renderConversations(); renderRevisions(); renderScenes();
    setStatus(error.message, "error");
  } finally { state.loading = false; byId("refresh-button").disabled = false; }
}

async function signOut() {
  if (!window.confirm("Sign out of this SAMP.AI host-admin session?")) return;
  try {
    await api("/auth/logout", { method: "POST", body: "{}" });
    byId("app-shell").hidden = true;
    byId("auth-screen").hidden = false;
    byId("auth-message").textContent = "You have signed out.";
    byId("login-link").hidden = false;
  } catch (error) { setStatus(error.message, "error"); }
}


function textDrawEditorControl(label, name, value, type = "text", options = {}) {
  const wrapper = node("label", "textdraw-editor-field");
  wrapper.append(node("span", "", label));
  const control = document.createElement(type === "textarea" ? "textarea" : "input");
  if (type !== "textarea") control.type = type;
  control.name = name;
  control.value = value == null ? "" : String(value);
  if (options.min !== undefined) control.min = String(options.min);
  if (options.max !== undefined) control.max = String(options.max);
  if (options.step !== undefined) control.step = String(options.step);
  if (options.maxLength !== undefined) control.maxLength = options.maxLength;
  control.required = options.required !== false;
  wrapper.append(control);
  return wrapper;
}

function textDrawEditorSelect(label, name, value, options) {
  const wrapper = node("label", "textdraw-editor-field");
  wrapper.append(node("span", "", label));
  const select = document.createElement("select");
  select.name = name;
  for (const [optionValue, optionLabel] of options) {
    const option = document.createElement("option");
    option.value = String(optionValue);
    option.textContent = optionLabel;
    select.append(option);
  }
  select.value = String(value);
  wrapper.append(select);
  return wrapper;
}

function textDrawEditorCheckbox(label, name, checked) {
  const wrapper = node("label", "textdraw-editor-checkbox");
  const input = document.createElement("input");
  input.type = "checkbox";
  input.name = name;
  input.checked = Boolean(checked);
  wrapper.append(input, node("span", "", label));
  return wrapper;
}

function collectTextDrawEditorPatch(form, element) {
  const control = (name) => form.elements.namedItem(name);
  const number = (name) => Number(control(name)?.value);
  const style = {
    font: number("font"),
    alignment: control("alignment")?.value,
    letterSize: { width: number("letterWidth"), height: number("letterHeight") },
    textColor: control("textColor")?.value.trim(),
    backgroundColor: control("backgroundColor")?.value.trim(),
    boxColor: control("boxColor")?.value.trim(),
    useBox: Boolean(control("useBox")?.checked),
    proportional: Boolean(control("proportional")?.checked),
    outline: number("outline"),
    shadow: number("shadow")
  };
  return {
    ...(element.role === "text" ? { text: control("text")?.value ?? "" } : {}),
    rect: {
      x: number("x"), y: number("y"),
      width: number("width"), height: number("height")
    },
    style
  };
}

function renderTextDrawElementInspector(element) {
  const inspector = byId("textdraw-element-inspector");
  const details = byId("textdraw-element-details");
  details.replaceChildren();
  if (!element) {
    inspector.hidden = true;
    return;
  }
  inspector.hidden = false;
  const summary = node("dl", "metadata-grid textdraw-element-summary");
  summary.append(
    field("Element ID", element.elementId, true),
    field("Role", element.role),
    field("Design coordinate space", "640 × 480"),
    field("Text length", element.text.length)
  );
  const form = document.createElement("form");
  form.id = "textdraw-element-editor";
  form.className = "textdraw-element-editor";
  form.noValidate = true;
  if (element.role === "text") {
    form.append(textDrawEditorControl("Text", "text", element.text, "textarea", { required: true, maxLength: 2048 }));
  }
  const geometry = node("div", "textdraw-editor-grid");
  geometry.append(
    textDrawEditorControl("X", "x", element.rect.x, "number", { min: 0, max: 639.99, step: 0.1 }),
    textDrawEditorControl("Y", "y", element.rect.y, "number", { min: 0, max: 479.99, step: 0.1 }),
    textDrawEditorControl("Width", "width", element.rect.width, "number", { min: 0.01, max: 640, step: 0.1 }),
    textDrawEditorControl("Height", "height", element.rect.height, "number", { min: 0.01, max: 480, step: 0.1 })
  );
  form.append(node("h5", "", "Visual bounds"), geometry);
  const styles = node("div", "textdraw-editor-grid");
  styles.append(
    textDrawEditorSelect("Font", "font", element.style.font, [[0,"Font 0"],[1,"Font 1"],[2,"Font 2"],[3,"Font 3"]]),
    textDrawEditorSelect("Alignment", "alignment", element.style.alignment, [["left","Left"],["center","Center"],["right","Right"]]),
    textDrawEditorControl("Letter width", "letterWidth", element.style.letterSize.width, "number", { min: 0.001, max: 20, step: 0.01 }),
    textDrawEditorControl("Letter height", "letterHeight", element.style.letterSize.height, "number", { min: 0.001, max: 20, step: 0.01 }),
    textDrawEditorControl("Text color (#RRGGBBAA)", "textColor", element.style.textColor, "text", { maxLength: 9 }),
    textDrawEditorControl("Background color (#RRGGBBAA)", "backgroundColor", element.style.backgroundColor, "text", { maxLength: 9 }),
    textDrawEditorControl("Box color (#RRGGBBAA)", "boxColor", element.style.boxColor, "text", { maxLength: 9 }),
    textDrawEditorControl("Outline", "outline", element.style.outline, "number", { min: 0, max: 5, step: 1 }),
    textDrawEditorControl("Shadow", "shadow", element.style.shadow, "number", { min: 0, max: 5, step: 1 })
  );
  form.append(node("h5", "", "Text style"), styles);
  const flags = node("div", "textdraw-editor-flags");
  flags.append(
    textDrawEditorCheckbox("Use box", "useBox", element.style.useBox),
    textDrawEditorCheckbox("Proportional", "proportional", element.style.proportional)
  );
  form.append(flags);
  const status = node("p", "textdraw-editor-status", "Edit a property to validate a local draft, then save it.");
  status.id = "textdraw-editor-status";
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");
  const save = node("button", "button button--primary", "Save element changes");
  save.type = "submit";
  form.append(status, save);
  form.addEventListener("input", () => previewTextDrawEdits(form, element));
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    commitTextDrawEdits(form, element);
  });
  details.append(summary, form);
}

function renderTextDrawPreview() {
  const layout = state.textDrawLayout;
  const list = byId("textdraw-element-list");
  list.replaceChildren();
  const hasLayout = Boolean(layout);
  for (const id of ["textdraw-add-text", "textdraw-add-panel", "textdraw-export-json"]) byId(id).disabled = !hasLayout || layout.elements.length >= 256;
  byId("textdraw-remove-element").disabled = !hasLayout || layout.elements.length <= 1;
  if (!layout) {
    list.append(empty("No valid layout loaded."));
    renderTextDrawElementInspector(null);
    renderTextDrawPersistence();
    return;
  }
  for (const element of layout.elements) {
    const selected = state.selectedTextDrawElementId === element.elementId;
    const button = node("button", "textdraw-element-card" + (selected ? " is-selected" : ""));
    button.type = "button";
    button.setAttribute("aria-pressed", String(selected));
    button.append(
      node("strong", "", element.elementId),
      node("span", "muted", element.role + " · " + element.rect.width + " × " + element.rect.height),
      node("small", "muted", element.text || "Panel")
    );
    button.addEventListener("click", () => {
      state.selectedTextDrawElementId = element.elementId;
      renderTextDrawPreview();
    });
    list.append(button);
  }
  const selected = layout.elements.find((item) => item.elementId === state.selectedTextDrawElementId) || null;
  renderTextDrawElementInspector(selected);
  drawTextDrawLayout(byId("textdraw-preview-canvas"), layout, state.selectedTextDrawElementId);
  renderTextDrawPersistence();
}

function updateTextDrawHistoryButtons() {
  const history = state.textDrawHistory;
  byId("textdraw-undo").disabled = !history?.canUndo;
  byId("textdraw-redo").disabled = !history?.canRedo;
}

function resetTextDrawHistory(layout, selectedElementId) {
  state.textDrawHistory = createTextDrawHistory(layout, selectedElementId);
  updateTextDrawHistoryButtons();
}

function setTextDrawLayout(result, selectedElementId, message) {
  state.textDrawLayout = result.layout;
  state.textDrawWarnings = result.warnings;
  state.selectedTextDrawElementId = selectedElementId;
  if (!state.textDrawHistory) resetTextDrawHistory(result.layout, selectedElementId);
  else state.textDrawHistory.record(result.layout, selectedElementId);
  byId("textdraw-json-input").value = serializeTextDrawLayout(result.layout);
  byId("textdraw-import-status").className = result.warnings.length
    ? "textdraw-import-status textdraw-import-status--warning"
    : "textdraw-import-status textdraw-import-status--success";
  byId("textdraw-import-status").textContent = message + (result.warnings.length
    ? " " + result.warnings.length + " layout warning(s): " + result.warnings.map((item) => item.message).join(" ")
    : " Validation passed with no layout warnings.");
  updateTextDrawHistoryButtons();
  renderTextDrawPreview();
}

function restoreTextDrawHistory(direction) {
  if (!state.textDrawHistory || !state.textDrawLayout) return;
  const snapshot = state.textDrawHistory[direction]();
  if (!snapshot) return;
  const validation = validateTextDrawPreviewLayout(snapshot.layout);
  state.textDrawLayout = validation.layout;
  state.textDrawWarnings = validation.warnings;
  state.selectedTextDrawElementId = snapshot.selectedElementId;
  byId("textdraw-json-input").value = serializeTextDrawLayout(validation.layout);
  byId("textdraw-import-status").className = "textdraw-import-status textdraw-import-status--success";
  byId("textdraw-import-status").textContent = direction === "undo" ? "Undid the last TextDraw edit." : "Redid the TextDraw edit.";
  updateTextDrawHistoryButtons();
  renderTextDrawPreview();
}

function undoTextDrawEdit() { restoreTextDrawHistory("undo"); }
function redoTextDrawEdit() { restoreTextDrawHistory("redo"); }

function handleTextDrawHistoryShortcut(event) {
  if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
  if (byId("panel-textdraw").hidden || !state.textDrawHistory) return;
  if (event.target instanceof Element && event.target.closest("input, textarea, select, [contenteditable='true']")) return;
  const key = event.key.toLowerCase();
  const isUndo = key === "z" && !event.shiftKey;
  const isRedo = key === "y" || (key === "z" && event.shiftKey);
  if (!isUndo && !isRedo) return;
  event.preventDefault();
  if (isUndo) undoTextDrawEdit();
  else redoTextDrawEdit();
}

function previewTextDrawEdits(form, element) {
  try {
    const result = updateTextDrawElement(state.textDrawLayout, element.elementId, collectTextDrawEditorPatch(form, element));
    const status = byId("textdraw-editor-status");
    status.className = result.warnings.length ? "textdraw-editor-status textdraw-import-status--warning" : "textdraw-editor-status textdraw-import-status--success";
    status.textContent = result.warnings.length
      ? "Valid local draft; " + result.warnings.length + " warning(s): " + result.warnings.map((item) => item.message).join(" ")
      : "Valid local draft. Save element changes to keep this edit in the current layout.";
    drawTextDrawLayout(byId("textdraw-preview-canvas"), result.layout, element.elementId);
  } catch (error) {
    const status = byId("textdraw-editor-status");
    status.className = "textdraw-editor-status textdraw-import-status--error";
    status.textContent = error.message || "This edit is not valid yet.";
  }
}

function commitTextDrawEdits(form, element) {
  try {
    const result = updateTextDrawElement(state.textDrawLayout, element.elementId, collectTextDrawEditorPatch(form, element));
    setTextDrawLayout(result, element.elementId, "Updated " + element.elementId + ".");
  } catch (error) {
    byId("textdraw-editor-status").className = "textdraw-editor-status textdraw-import-status--error";
    byId("textdraw-editor-status").textContent = error.message || "Unable to save this element.";
  }
}

function addTextDrawElementFromDashboard(role) {
  try {
    const result = addTextDrawElement(state.textDrawLayout, role);
    const selected = result.layout.elements[result.layout.elements.length - 1];
    setTextDrawLayout(result, selected.elementId, "Added " + selected.role + " element " + selected.elementId + ".");
  } catch (error) {
    byId("textdraw-import-status").className = "textdraw-import-status textdraw-import-status--error";
    byId("textdraw-import-status").textContent = error.message || "Unable to add element.";
  }
}

function removeSelectedTextDrawElement() {
  try {
    const result = removeTextDrawElement(state.textDrawLayout, state.selectedTextDrawElementId);
    const selected = result.layout.elements[Math.max(0, result.layout.elements.length - 1)];
    setTextDrawLayout(result, selected.elementId, "Removed the selected element.");
  } catch (error) {
    byId("textdraw-import-status").className = "textdraw-import-status textdraw-import-status--error";
    byId("textdraw-import-status").textContent = error.message || "Unable to remove element.";
  }
}

function exportTextDrawJson() {
  if (!state.textDrawLayout) return;
  const blob = new Blob([serializeTextDrawLayout(state.textDrawLayout)], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "textdraw-" + state.textDrawLayout.layoutId + ".json";
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}


function textDrawCanvasPoint(event, canvas) {
  const bounds = canvas.getBoundingClientRect();
  if (!bounds.width || !bounds.height) return null;
  return {
    x: Math.max(0, Math.min(640, (event.clientX - bounds.left) * 640 / bounds.width)),
    y: Math.max(0, Math.min(480, (event.clientY - bounds.top) * 480 / bounds.height))
  };
}

function beginTextDrawCanvasGesture(event) {
  if (!state.textDrawLayout || !event.isPrimary || event.button !== 0) return;
  const canvas = byId("textdraw-preview-canvas");
  const point = textDrawCanvasPoint(event, canvas);
  if (!point) return;

  const selected = state.textDrawLayout.elements.find((item) => item.elementId === state.selectedTextDrawElementId);
  const selectedHandle = selected
    ? getTextDrawResizeHandle(selected.rect, point.x, point.y)
    : null;
  const hitId = selectedHandle
    ? selected.elementId
    : hitTestTextDrawElement(state.textDrawLayout, point.x, point.y);
  if (!hitId) {
    state.selectedTextDrawElementId = null;
    state.textDrawGesture = null;
    renderTextDrawPreview();
    return;
  }

  state.selectedTextDrawElementId = hitId;
  const mode = selectedHandle ? "resize" : "move";
  state.textDrawGesture = {
    pointerId: event.pointerId,
    elementId: hitId,
    mode,
    handle: selectedHandle,
    startX: point.x,
    startY: point.y,
    startLayout: state.textDrawLayout,
    changed: false
  };
  canvas.setPointerCapture(event.pointerId);
  canvas.focus({ preventScroll: true });
  drawTextDrawLayout(canvas, state.textDrawLayout, hitId);
  event.preventDefault();
}

function updateTextDrawCanvasGesture(event) {
  const gesture = state.textDrawGesture;
  if (!gesture || gesture.pointerId !== event.pointerId) return;
  const point = textDrawCanvasPoint(event, byId("textdraw-preview-canvas"));
  if (!point) return;
  const deltaX = point.x - gesture.startX;
  const deltaY = point.y - gesture.startY;
  try {
    const result = gesture.mode === "resize"
      ? resizeTextDrawElement(gesture.startLayout, gesture.elementId, gesture.handle, deltaX, deltaY)
      : moveTextDrawElement(gesture.startLayout, gesture.elementId, deltaX, deltaY);
    state.textDrawLayout = result.layout;
    state.textDrawWarnings = result.warnings;
    gesture.changed = Math.abs(deltaX) > 0.05 || Math.abs(deltaY) > 0.05;
    drawTextDrawLayout(byId("textdraw-preview-canvas"), state.textDrawLayout, gesture.elementId);
  } catch (error) {
    byId("textdraw-import-status").className = "textdraw-import-status textdraw-import-status--error";
    byId("textdraw-import-status").textContent = error.message || "Unable to update the selected element.";
  }
  event.preventDefault();
}

function finishTextDrawCanvasGesture(event, cancelled = false) {
  const gesture = state.textDrawGesture;
  if (!gesture || gesture.pointerId !== event.pointerId) return;
  state.textDrawGesture = null;
  const canvas = byId("textdraw-preview-canvas");
  if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);

  if (cancelled) {
    state.textDrawLayout = gesture.startLayout;
    state.textDrawWarnings = validateTextDrawPreviewLayout(gesture.startLayout).warnings;
    renderTextDrawPreview();
    byId("textdraw-import-status").textContent = "Canvas interaction cancelled; the previous element bounds were restored.";
    return;
  }
  if (gesture.changed) {
    setTextDrawLayout(
      {layout:state.textDrawLayout,warnings:state.textDrawWarnings},
      gesture.elementId,
      gesture.mode === "resize" ? "Resized " + gesture.elementId + "." : "Moved " + gesture.elementId + "."
    );
  } else {
    renderTextDrawPreview();
  }
}

function nudgeSelectedTextDrawElement(event) {
  if (!state.textDrawLayout || !state.selectedTextDrawElementId) return;
  const deltas = {
    ArrowLeft: [-1,0], ArrowRight: [1,0], ArrowUp: [0,-1], ArrowDown: [0,1]
  };
  const delta = deltas[event.key];
  if (!delta) return;
  event.preventDefault();
  const step = event.shiftKey ? 10 : 1;
  try {
    const result = moveTextDrawElement(
      state.textDrawLayout,
      state.selectedTextDrawElementId,
      delta[0] * step,
      delta[1] * step
    );
    setTextDrawLayout(result, state.selectedTextDrawElementId, "Moved " + state.selectedTextDrawElementId + " by keyboard.");
  } catch (error) {
    byId("textdraw-import-status").textContent = error.message || "Unable to move the selected element.";
  }
}

function updateTextDrawViewport() {
  const match=/^(\d{3,5})x(\d{3,5})$/.exec(byId("textdraw-viewport-select").value);
  if (!match) return;
  const width=Number(match[1]), height=Number(match[2]);
  try {
    const result=assessTextDrawViewport({width,height});
    byId("textdraw-viewport-shell").style.aspectRatio=width+" / "+height;
    byId("textdraw-viewport-assessment").className="textdraw-viewport-assessment textdraw-risk--"+result.risk;
    byId("textdraw-viewport-assessment").textContent="Target "+width+" × "+height+
      " · aspect-ratio difference "+result.aspectRatioDeltaPercent.toFixed(1)+"% · estimated risk: "+result.risk+
      " · design remains on the 640 × 480 reference canvas";
  } catch(error) { byId("textdraw-viewport-assessment").textContent=error.message; }
}
function previewTextDrawJson() {
  try {
    const source=byId("textdraw-json-input").value;
    if (!source.trim()) throw new Error("Paste a TextDraw layout JSON document first.");
    const result=validateTextDrawPreviewLayout(JSON.parse(source));
    state.textDrawLayout=result.layout;
    state.textDrawWarnings=result.warnings;
    state.selectedTextDrawElementId=result.layout.elements[0]?.elementId||null;
    state.textDrawBaseRevisionId = null;
    state.textDrawConflictLatestRevision = null;
    state.textDrawSelectedLayoutId = result.layout.layoutId;
    state.textDrawSelectedRevision = null;
    byId("textdraw-revision-comparison").hidden = true;
    resetTextDrawHistory(result.layout, state.selectedTextDrawElementId);
    byId("textdraw-json-input").value=serializeTextDrawLayout(result.layout);
    const warningText=result.warnings.length
      ? " Validated with "+result.warnings.length+" warning(s): "+result.warnings.map((item)=>item.message).join(" ")
      : " Validation passed with no layout warnings.";
    byId("textdraw-import-status").className=result.warnings.length?"textdraw-import-status textdraw-import-status--warning":"textdraw-import-status textdraw-import-status--success";
    byId("textdraw-import-status").textContent="Layout "+result.layout.layoutId+" · "+result.layout.elements.length+" elements."+warningText;
    renderTextDrawPreview();
    setTextDrawPersistenceStatus("Local draft ready. Save it as a new revision to persist it on the selected server.", "info");
  } catch(error) {
    byId("textdraw-import-status").className="textdraw-import-status textdraw-import-status--error";
    byId("textdraw-import-status").textContent=error.message||"Unable to validate this TextDraw layout.";
  }
}
async function readTextDrawFile(file) {
  if (!file) return;
  if (file.size>262144) {
    byId("textdraw-import-status").className="textdraw-import-status textdraw-import-status--error";
    byId("textdraw-import-status").textContent="Layout JSON file must be no larger than 256 KiB.";
    return;
  }
  try { byId("textdraw-json-input").value=await file.text(); previewTextDrawJson(); }
  catch {
    byId("textdraw-import-status").className="textdraw-import-status textdraw-import-status--error";
    byId("textdraw-import-status").textContent="Unable to read the selected file.";
  }
}
function activateTab(name) {
  for (const tab of document.querySelectorAll("[data-tab]")) {
    const active = tab.dataset.tab === name;
    tab.classList.toggle("is-active", active);
    tab.setAttribute("aria-selected", String(active));
  }
  for (const panel of ["approvals", "objects", "decisions", "conversations", "revisions", "scenes", "textdraw"]) {
    byId("panel-" + panel).hidden = panel !== name;
  }
}

async function bootstrap() {
  try {
    const session = await api("/auth/session");
    if (!session || typeof session.subject !== "string" || !session.subject) throw new Error("The host returned an invalid session response.");
    byId("subject-label").textContent = "Signed in · " + session.subject;
    byId("auth-screen").hidden = true;
    byId("app-shell").hidden = false;
    const params = new URLSearchParams(window.location.search);
    byId("server-input").value = params.get("server") || "";
    byId("project-input").value = params.get("project") || "";
    await loadAccessibleProjects();
    if (byId("server-input").value && byId("project-input").value) await loadProject();
  } catch (error) {
    byId("app-shell").hidden = true;
    byId("auth-screen").hidden = false;
    byId("auth-message").textContent = error instanceof ApiError && error.status === 401
      ? "A valid host-admin session is required to open the reviewer workspace."
      : error instanceof ApiError && error.status === 404
        ? "The host-admin session route is unavailable. Enable OIDC session routes and serve this dashboard on the same origin as the gateway."
        : error.message || "Unable to verify the host-admin session.";
    byId("login-link").hidden = false;
  }
}

byId("scope-form").addEventListener("submit", (event) => { event.preventDefault(); void loadProject(); });
byId("project-scope-select").addEventListener("change", selectAccessibleProject);
byId("discover-projects-button").addEventListener("click", () => void loadAccessibleProjects());
byId("refresh-button").addEventListener("click", () => void loadProject());
byId("logout-button").addEventListener("click", () => void signOut());
byId("object-filter").addEventListener("change", renderObjects);
byId("close-inspector").addEventListener("click", () => { byId("object-inspector").hidden = true; });
window.addEventListener("resize", () => {
  if (state.selectedRevision) drawMappingPreview(byId("revision-preview-canvas"),state.selectedRevision.revision,state.selectedRevision.parentRevision);
  if (state.selectedScene) drawMappingScenePreview(byId("scene-preview-canvas"),state.selectedScene);
});
const textDrawCanvas = byId("textdraw-preview-canvas");
textDrawCanvas.addEventListener("pointerdown", beginTextDrawCanvasGesture);
textDrawCanvas.addEventListener("pointermove", updateTextDrawCanvasGesture);
textDrawCanvas.addEventListener("pointerup", (event) => finishTextDrawCanvasGesture(event));
textDrawCanvas.addEventListener("pointercancel", (event) => finishTextDrawCanvasGesture(event, true));
textDrawCanvas.addEventListener("keydown", nudgeSelectedTextDrawElement);
byId("textdraw-undo").addEventListener("click", undoTextDrawEdit);
byId("textdraw-redo").addEventListener("click", redoTextDrawEdit);
document.addEventListener("keydown", handleTextDrawHistoryShortcut);
byId("textdraw-preview-button").addEventListener("click",previewTextDrawJson);
byId("textdraw-add-text").addEventListener("click",()=>addTextDrawElementFromDashboard("text"));
byId("textdraw-add-panel").addEventListener("click",()=>addTextDrawElementFromDashboard("panel"));
byId("textdraw-remove-element").addEventListener("click",removeSelectedTextDrawElement);
byId("textdraw-export-json").addEventListener("click",exportTextDrawJson);
byId("textdraw-refresh-server-layouts").addEventListener("click", () => void refreshTextDrawLayouts());
byId("textdraw-server-layout-select").addEventListener("change", (event) => {
  state.textDrawSelectedLayoutId = event.target.value || null;
  state.textDrawRevisions = [];
  state.textDrawSelectedRevisionId = null;
  state.textDrawSelectedRevision = null;
  state.textDrawConflictLatestRevision = null;
  byId("textdraw-revision-comparison").hidden = true;
  renderTextDrawPersistence();
  void refreshTextDrawHistory();
});
byId("textdraw-load-server-layout").addEventListener("click", () => void loadLatestTextDrawLayout());
byId("textdraw-save-server-layout").addEventListener("click", () => void saveTextDrawDraft(false));
byId("textdraw-rebase-save").addEventListener("click", () => void saveTextDrawDraft(true));
byId("textdraw-refresh-revisions").addEventListener("click", () => void refreshTextDrawHistory());
byId("textdraw-revision-select").addEventListener("change", (event) => {
  state.textDrawSelectedRevisionId = event.target.value || null;
  state.textDrawSelectedRevision = null;
  byId("textdraw-revision-comparison").hidden = true;
  renderTextDrawPersistence();
});
byId("textdraw-load-revision").addEventListener("click", () => void loadSelectedTextDrawRevision());
byId("textdraw-compare-revision").addEventListener("click", () => void compareSelectedTextDrawRevision());
byId("textdraw-restore-revision").addEventListener("click", () => void restoreSelectedTextDrawRevision());

byId("textdraw-file-input").addEventListener("change",(event)=>void readTextDrawFile(event.target.files?.[0]));
byId("textdraw-viewport-select").addEventListener("change",updateTextDrawViewport);
updateTextDrawViewport();
renderTextDrawPersistence();
for (const tab of document.querySelectorAll("[data-tab]")) tab.addEventListener("click", () => activateTab(tab.dataset.tab));
void bootstrap();
