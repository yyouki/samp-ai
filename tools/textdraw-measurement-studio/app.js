import {
  collectMeasurementErrors,
  indexEvidenceFiles,
  rectangleFromDrag,
  validateImageDimensions,
  validateMeasurementRect,
  validateStudioInputs,
  validateViewport
} from "./model.js";

const byId = (id) => document.getElementById(id);
const CASE_LABELS = [
  ["global-left", "Global · Left"],
  ["global-center", "Global · Center"],
  ["global-right", "Global · Right"],
  ["player-left", "Player · Left"],
  ["player-center", "Player · Center"],
  ["player-right", "Player · Right"]
];

const state = {
  model: null,
  report: null,
  measurements: null,
  activeCaseId: null,
  activeTool: "textBoundsPx",
  images: new Map(),
  drag: null
};

function setStatus(message, kind = "info") {
  const target = byId("status");
  target.textContent = message;
  target.dataset.kind = kind;
}

function currentCase() {
  return state.measurements?.cases.find((item) => item.caseId === state.activeCaseId) ?? null;
}

function isMeasured(rectangle) {
  return rectangle && rectangle.width > 1 && rectangle.height > 1;
}

function caseIsComplete(item) {
  try {
    validateMeasurementRect(item.textBoundsPx, item.caseId + ".textBoundsPx", state.measurements.gameViewportPx);
    validateMeasurementRect(item.boxBoundsPx, item.caseId + ".boxBoundsPx", state.measurements.gameViewportPx);
    return true;
  } catch {
    return false;
  }
}

function renderCaseList() {
  const list = byId("case-list");
  list.replaceChildren();
  for (const [caseId, label] of CASE_LABELS) {
    const item = state.measurements.cases.find((entry) => entry.caseId === caseId);
    const button = document.createElement("button");
    button.type = "button";
    button.className = "case-button" + (caseId === state.activeCaseId ? " is-active" : "");
    button.setAttribute("aria-current", caseId === state.activeCaseId ? "true" : "false");
    const title = document.createElement("span");
    title.className = "case-button__title";
    title.textContent = label;
    const detail = document.createElement("span");
    detail.className = "case-button__detail";
    detail.textContent = caseIsComplete(item) ? "Both rectangles measured" :
      (isMeasured(item.textBoundsPx) ? "Text measured · box pending" :
        (isMeasured(item.boxBoundsPx) ? "Box measured · text pending" : "Needs measurement"));
    button.append(title, detail);
    button.addEventListener("click", () => void selectCase(caseId));
    list.append(button);
  }
}

function updateViewportFields() {
  const viewport = state.measurements.gameViewportPx;
  for (const key of ["left", "top", "width", "height"]) {
    byId("viewport-" + key).value = String(viewport[key]);
  }
}

function updateRectReadout() {
  const item = currentCase();
  if (!item) return;
  const format = (rect) => isMeasured(rect)
    ? "x=" + rect.left + ", y=" + rect.top + ", w=" + rect.width + ", h=" + rect.height
    : "Not measured";
  byId("text-rect-value").textContent = format(item.textBoundsPx);
  byId("box-rect-value").textContent = format(item.boxBoundsPx);
  byId("active-tool-label").textContent = state.activeTool === "textBoundsPx"
    ? "Draw tight bounds around visible glyphs"
    : "Draw the outer visible TextDraw box bounds";
}

function updateExportState() {
  const errors = collectMeasurementErrors(state.measurements);
  byId("export-button").disabled = errors.length > 0;
  byId("completion-count").textContent =
    state.measurements.cases.filter(caseIsComplete).length + " / 6 cases complete";
  if (errors.length) {
    byId("export-hint").textContent = "Complete both rectangles for all six cases and keep them inside the game viewport.";
  } else {
    byId("export-hint").textContent = "All six cases have usable rectangles. The analyzer will still verify report, screenshot, log, and build hashes.";
  }
}

function drawOverlayRect(context, rect, label, color, lineDash = []) {
  if (!isMeasured(rect)) return;
  context.save();
  context.strokeStyle = color;
  context.lineWidth = Math.max(2, context.canvas.width / 900);
  context.setLineDash(lineDash);
  context.strokeRect(rect.left, rect.top, rect.width, rect.height);
  context.setLineDash([]);
  context.font = "bold " + Math.max(13, context.canvas.width / 90) + "px sans-serif";
  context.fillStyle = color;
  context.fillText(label, rect.left + 4, Math.max(14, rect.top - 5));
  context.restore();
}

function drawCanvas() {
  const canvas = byId("measurement-canvas");
  const context = canvas.getContext("2d");
  const item = currentCase();
  const loaded = item && state.images.get(item.screenshotId);
  if (!loaded) {
    context.clearRect(0, 0, canvas.width, canvas.height);
    return;
  }

  context.clearRect(0, 0, canvas.width, canvas.height);
  context.drawImage(loaded.image, 0, 0);
  const viewport = state.measurements.gameViewportPx;
  context.save();
  context.strokeStyle = "#47d6e8";
  context.lineWidth = Math.max(2, canvas.width / 900);
  context.setLineDash([10, 7]);
  context.strokeRect(viewport.left, viewport.top, viewport.width, viewport.height);
  context.restore();
  drawOverlayRect(context, item.boxBoundsPx, "BOX", "#f4bd52");
  drawOverlayRect(context, item.textBoundsPx, "TEXT", "#72e2a3");

  if (state.drag) {
    const draft = rectangleFromDrag(state.drag.start, state.drag.current);
    context.save();
    context.strokeStyle = state.activeTool === "textBoundsPx" ? "#72e2a3" : "#f4bd52";
    context.lineWidth = Math.max(2, canvas.width / 900);
    context.setLineDash([5, 4]);
    context.strokeRect(draft.left, draft.top, draft.width, draft.height);
    context.restore();
  }
}

async function loadImage(caseEntry) {
  const cached = state.images.get(caseEntry.screenshotId);
  if (cached) return cached;

  const url = URL.createObjectURL(caseEntry.file);
  const image = new Image();
  image.src = url;
  try {
    await image.decode();
    validateImageDimensions(state.model, image.naturalWidth, image.naturalHeight);
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }

  const loaded = { image, url, path: caseEntry.screenshotPath };
  state.images.set(caseEntry.screenshotId, loaded);
  return loaded;
}

async function selectCase(caseId) {
  const entry = state.model.cases.find((item) => item.caseId === caseId);
  if (!entry) return;
  try {
    await loadImage(entry);
    state.activeCaseId = caseId;
    const loaded = state.images.get(entry.screenshotId);
    const canvas = byId("measurement-canvas");
    canvas.width = loaded.image.naturalWidth;
    canvas.height = loaded.image.naturalHeight;
    byId("image-caption").textContent =
      entry.screenshotPath + " · " + canvas.width + " × " + canvas.height + " px";
    byId("case-heading").textContent = CASE_LABELS.find((item) => item[0] === caseId)[1];
    renderCaseList();
    updateRectReadout();
    drawCanvas();
    updateExportState();
    setStatus("Loaded " + caseId + " from screenshot " + entry.screenshotId + ".", "success");
    return true;
  } catch (error) {
    setStatus(error instanceof Error ? error.message : String(error), "error");
    return false;
  }
}

function pointerPosition(event) {
  const canvas = byId("measurement-canvas");
  const bounds = canvas.getBoundingClientRect();
  return {
    x: Math.max(0, Math.min(canvas.width, (event.clientX - bounds.left) * canvas.width / bounds.width)),
    y: Math.max(0, Math.min(canvas.height, (event.clientY - bounds.top) * canvas.height / bounds.height))
  };
}

function beginDrag(event) {
  if (!state.model || !state.activeCaseId || event.button !== 0) return;
  const canvas = byId("measurement-canvas");
  state.drag = { pointerId: event.pointerId, start: pointerPosition(event), current: pointerPosition(event) };
  canvas.setPointerCapture(event.pointerId);
  drawCanvas();
}

function moveDrag(event) {
  if (!state.drag || event.pointerId !== state.drag.pointerId) return;
  state.drag.current = pointerPosition(event);
  drawCanvas();
}

function finishDrag(event) {
  if (!state.drag || event.pointerId !== state.drag.pointerId) return;
  state.drag.current = pointerPosition(event);
  const rectangle = rectangleFromDrag(state.drag.start, state.drag.current);
  state.drag = null;
  if (rectangle.width <= 1 || rectangle.height <= 1) {
    setStatus("Rectangle is too small. Drag a visible edge-to-edge selection larger than one pixel.", "error");
    drawCanvas();
    return;
  }

  const item = currentCase();
  try {
    validateMeasurementRect(rectangle, state.activeCaseId + "." + state.activeTool, state.measurements.gameViewportPx);
    item[state.activeTool] = rectangle;
    renderCaseList();
    updateRectReadout();
    updateExportState();
    drawCanvas();
    setStatus("Saved " + state.activeTool + " for " + state.activeCaseId + ".", "success");
  } catch (error) {
    drawCanvas();
    setStatus(error instanceof Error ? error.message : String(error), "error");
  }
}

function setActiveTool(tool) {
  state.activeTool = tool;
  byId("tool-text").classList.toggle("is-active", tool === "textBoundsPx");
  byId("tool-box").classList.toggle("is-active", tool === "boxBoundsPx");
  byId("tool-text").setAttribute("aria-pressed", String(tool === "textBoundsPx"));
  byId("tool-box").setAttribute("aria-pressed", String(tool === "boxBoundsPx"));
  updateRectReadout();
}

function clearActiveRectangle() {
  const item = currentCase();
  if (!item) return;
  item[state.activeTool] = { left: 0, top: 0, width: 1, height: 1 };
  renderCaseList();
  updateRectReadout();
  updateExportState();
  drawCanvas();
  setStatus("Cleared " + state.activeTool + " for " + state.activeCaseId + ".", "info");
}

function applyViewport() {
  try {
    const viewport = validateViewport(state.measurements, {
      left: byId("viewport-left").value,
      top: byId("viewport-top").value,
      width: byId("viewport-width").value,
      height: byId("viewport-height").value
    });
    state.measurements.gameViewportPx = viewport;
    renderCaseList();
    drawCanvas();
    updateExportState();
    setStatus("Updated the declared game viewport. Check it against every screenshot before export.", "success");
  } catch (error) {
    updateViewportFields();
    setStatus(error instanceof Error ? error.message : String(error), "error");
  }
}

async function loadEvidenceFolder(fileEntries) {
  for (const cached of state.images.values()) URL.revokeObjectURL(cached.url);
  state.images.clear();
  state.model = null;
  state.report = null;
  state.measurements = null;
  state.activeCaseId = null;

  const filesByPath = indexEvidenceFiles(fileEntries);
  const reportFile = filesByPath.get("report.json");
  const measurementsFile = filesByPath.get("measurements.json");
  if (!reportFile || !measurementsFile) {
    throw new Error("Selected folder must contain report.json and measurements.json at its root.");
  }

  const [reportText, measurementsText] = await Promise.all([reportFile.text(), measurementsFile.text()]);
  const report = JSON.parse(reportText);
  const measurements = JSON.parse(measurementsText);
  const model = validateStudioInputs(report, measurements, filesByPath);

  state.report = report;
  state.measurements = measurements;
  state.model = model;
  updateViewportFields();
  byId("workspace").hidden = false;
  byId("folder-name").textContent = report.environment?.runtime
    ? report.environment.runtime + " · " + report.environment.runtimeVersion + " · " + report.environment.clientVersion
    : "Runtime evidence loaded";
  if (!(await selectCase(model.cases[0].caseId))) return;
  setStatus("Evidence folder loaded. Draw glyph and box rectangles for each of the six cases.", "success");
}

function exportMeasurements() {
  const errors = collectMeasurementErrors(state.measurements);
  if (errors.length) {
    setStatus(errors[0], "error");
    return;
  }

  state.measurements.measuredAt = new Date().toISOString();
  const blob = new Blob([JSON.stringify(state.measurements, null, 2) + "\n"], {
    type: "application/json;charset=utf-8"
  });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "measurements.json";
  anchor.click();
  // Keep the object URL alive briefly so the browser can start the download.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  setStatus("Downloaded measurements.json. Replace the file in your evidence folder, then run the CLI analyzer to re-check all hashes and bounds.", "success");
}

byId("folder-input").addEventListener("change", async (event) => {
  const files = [...(event.currentTarget.files ?? [])];
  if (files.length === 0) return;
  try {
    await loadEvidenceFolder(files);
  } catch (error) {
    byId("workspace").hidden = true;
    setStatus(error instanceof Error ? error.message : String(error), "error");
  }
});

byId("tool-text").addEventListener("click", () => setActiveTool("textBoundsPx"));
byId("tool-box").addEventListener("click", () => setActiveTool("boxBoundsPx"));
byId("clear-rectangle").addEventListener("click", clearActiveRectangle);
byId("apply-viewport").addEventListener("click", applyViewport);
byId("export-button").addEventListener("click", exportMeasurements);

const canvas = byId("measurement-canvas");
canvas.addEventListener("pointerdown", beginDrag);
canvas.addEventListener("pointermove", moveDrag);
canvas.addEventListener("pointerup", finishDrag);
canvas.addEventListener("pointercancel", (event) => {
  if (state.drag?.pointerId === event.pointerId) {
    state.drag = null;
    drawCanvas();
  }
});

window.addEventListener("pagehide", () => {
  for (const cached of state.images.values()) URL.revokeObjectURL(cached.url);
});
