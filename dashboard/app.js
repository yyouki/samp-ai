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
  conversationRequestId: 0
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

async function loadProject(showLoading = true) {
  const server = byId("server-input").value.trim();
  const project = byId("project-input").value.trim();
  if (!identifierPattern.test(server) || !identifierPattern.test(project)) { setStatus("Server and project IDs must be valid identifiers (1–128 characters).", "error"); return; }
  if (state.loading) return;
  state.loading = true;
  state.scope = { server, project };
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
    try {
      const conversations = await api(basePath() + "/conversations?limit=50");
      if (!Array.isArray(conversations)) throw new Error("The host returned an invalid conversation list.");
      state.conversations = conversations;
    } catch (conversationError) {
      state.conversationError = conversationError.message || "Conversation history could not be loaded.";
    }
    const url = new URL(window.location.href);
    url.searchParams.set("server", server);
    url.searchParams.set("project", project);
    window.history.replaceState({}, "", url);
    renderApprovals(); renderObjects(); renderDecisions(); renderConversations();
    setStatus("Project overview loaded. Conversation history is read-only and limited to your authenticated actor.", "success");
  } catch (error) {
    state.overview = null;
    state.conversationRequestId += 1;
    state.conversations = [];
    state.conversationError = error.message;
    state.selectedConversationId = null;
    state.selectedConversation = null;
    renderApprovals(); renderObjects(); renderDecisions(); renderConversations();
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

function activateTab(name) {
  for (const tab of document.querySelectorAll("[data-tab]")) {
    const active = tab.dataset.tab === name;
    tab.classList.toggle("is-active", active);
    tab.setAttribute("aria-selected", String(active));
  }
  for (const panel of ["approvals", "objects", "decisions", "conversations"]) {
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
for (const tab of document.querySelectorAll("[data-tab]")) tab.addEventListener("click", () => activateTab(tab.dataset.tab));
void bootstrap();
