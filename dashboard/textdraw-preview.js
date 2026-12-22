const IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const RGBA_PATTERN = /^#[0-9a-f]{8}$/i;
const REFERENCE_WIDTH = 640, REFERENCE_HEIGHT = 480;
function isRecord(value) { return typeof value === "object" && value !== null && !Array.isArray(value); }
function onlyKeys(value, allowed) { return isRecord(value) && Object.keys(value).every((key)=>allowed.includes(key)); }
function isPositive(value) { return typeof value === "number" && Number.isFinite(value) && value > 0; }
function contains(a,b) { return a.x<=b.x&&a.y<=b.y&&a.x+a.width>=b.x+b.width&&a.y+a.height>=b.y+b.height; }
function partialOverlap(a,b) {
  const width=Math.min(a.x+a.width,b.x+b.width)-Math.max(a.x,b.x);
  const height=Math.min(a.y+a.height,b.y+b.height)-Math.max(a.y,b.y);
  return width>0&&height>0&&!contains(a,b)&&!contains(b,a);
}
function fail(message) { throw new Error(message); }

/** Browser-side guard matching the public TextDraw layout contract's bounded design subset. */
export function validateTextDrawPreviewLayout(value) {
  if (!onlyKeys(value,["layoutId","projectId","scope","elements"])) fail("Layout must be a JSON object containing only the supported layout fields.");
  if (typeof value.layoutId!=="string"||!IDENTIFIER_PATTERN.test(value.layoutId)) fail("Layout ID must be a safe identifier (1–128 characters).");
  if (typeof value.projectId!=="string"||!IDENTIFIER_PATTERN.test(value.projectId)) fail("Project ID must be a safe identifier (1–128 characters).");
  if (value.scope!=="global"&&value.scope!=="player") fail("TextDraw scope must be global or player.");
  if (!Array.isArray(value.elements)||value.elements.length<1||value.elements.length>256) fail("Layout must contain between 1 and 256 elements.");
  const ids=new Set(), elements=[], warnings=[];
  for (let index=0;index<value.elements.length;index+=1) {
    const element=value.elements[index], label="Element "+(index+1);
    if (!onlyKeys(element,["elementId","role","rect","text","style"])) fail(label+" has unsupported fields.");
    if (typeof element.elementId!=="string"||!IDENTIFIER_PATTERN.test(element.elementId)) fail(label+" has an invalid ID.");
    if (ids.has(element.elementId)) fail("Element IDs must be unique: "+element.elementId+".");
    ids.add(element.elementId);
    if (element.role!=="text"&&element.role!=="panel") fail(label+" role must be text or panel.");
    if (typeof element.text!=="string"||element.text.length>2048||/[\u0000-\u001f\u007f-\u009f]/.test(element.text)) fail(label+" text must be a string of at most 2048 characters without control characters.");
    if (element.role==="text"&&!element.text.trim()) fail(label+" must contain visible text.");
    if (element.role==="panel"&&element.text.length) fail(label+" panel text must be empty.");
    if (!onlyKeys(element.rect,["x","y","width","height"])) fail(label+" requires a valid visual rectangle.");
    const rect=element.rect;
    if (![rect.x,rect.y].every((n)=>typeof n==="number"&&Number.isFinite(n))||!isPositive(rect.width)||!isPositive(rect.height)||
      rect.x<0||rect.y<0||rect.x+rect.width>REFERENCE_WIDTH||rect.y+rect.height>REFERENCE_HEIGHT) fail(label+" visual bounds must stay inside the 640 × 480 reference canvas.");
    if (![rect.x,rect.y,rect.width,rect.height].every(Number.isInteger)) warnings.push({code:"FRACTIONAL_BOUNDS",message:element.elementId+" uses fractional visual coordinates."});
    const style=element.style;
    if (!onlyKeys(style,["font","alignment","letterSize","textColor","backgroundColor","boxColor","useBox","proportional","outline","shadow"])) fail(label+" style contains unsupported or missing fields.");
    if (!Number.isInteger(style.font)||style.font<0||style.font>3) fail(label+" font must be one of 0, 1, 2, or 3.");
    if (!["left","center","right"].includes(style.alignment)) fail(label+" alignment must be left, center, or right.");
    if (!onlyKeys(style.letterSize,["width","height"])||!isPositive(style.letterSize.width)||!isPositive(style.letterSize.height)||style.letterSize.width>20||style.letterSize.height>20) fail(label+" letter size must be positive and no larger than 20.");
    for (const key of ["textColor","backgroundColor","boxColor"]) if (typeof style[key]!=="string"||!RGBA_PATTERN.test(style[key])) fail(label+" "+key+" must use #RRGGBBAA notation.");
    if (typeof style.useBox!=="boolean"||typeof style.proportional!=="boolean") fail(label+" useBox and proportional must be boolean.");
    if (!Number.isInteger(style.outline)||style.outline<0||style.outline>5) fail(label+" outline must be from 0 to 5.");
    if (!Number.isInteger(style.shadow)||style.shadow<0||style.shadow>5) fail(label+" shadow must be from 0 to 5.");
    if (element.role==="panel"&&style.useBox!==true) fail(label+" panels must enable useBox.");
    elements.push({
      elementId:element.elementId,role:element.role,
      rect:{x:rect.x,y:rect.y,width:rect.width,height:rect.height},text:element.text,
      style:{font:style.font,alignment:style.alignment,letterSize:{width:style.letterSize.width,height:style.letterSize.height},
        textColor:style.textColor.toLowerCase(),backgroundColor:style.backgroundColor.toLowerCase(),boxColor:style.boxColor.toLowerCase(),
        useBox:style.useBox,proportional:style.proportional,outline:style.outline,shadow:style.shadow}
    });
  }
  for (let left=0;left<elements.length;left+=1) for (let right=left+1;right<elements.length;right+=1) {
    if (partialOverlap(elements[left].rect,elements[right].rect)) warnings.push({code:"PARTIAL_OVERLAP",message:elements[left].elementId+" and "+elements[right].elementId+" partially overlap; inspect visual layering."});
  }
  return {layout:{layoutId:value.layoutId,projectId:value.projectId,scope:value.scope,elements},warnings};
}

/** Estimates target viewport risk without claiming to emulate the game renderer. */
export function assessTextDrawViewport(viewport) {
  if (!isRecord(viewport)||!Number.isInteger(viewport.width)||!Number.isInteger(viewport.height)||
    viewport.width<320||viewport.width>16384||viewport.height<240||viewport.height>16384) fail("Viewport dimensions must be integers within the supported 320–16384 range.");
  const delta=Math.abs((viewport.width/viewport.height)/(REFERENCE_WIDTH/REFERENCE_HEIGHT)-1)*100;
  return {viewport:{width:viewport.width,height:viewport.height},aspectRatioDeltaPercent:delta,risk:delta<=1?"low":delta<=8?"moderate":"high"};
}
function rgba(value) {
  const red=Number.parseInt(value.slice(1,3),16),green=Number.parseInt(value.slice(3,5),16),blue=Number.parseInt(value.slice(5,7),16),alpha=Number.parseInt(value.slice(7,9),16)/255;
  return "rgba("+red+","+green+","+blue+","+alpha+")";
}
/** Draws an approximate browser representation; not a native TextDraw emulator. */
export function drawTextDrawLayout(canvas,layout,selectedElementId=null) {
  const ctx=canvas?.getContext?.("2d");
  if (!ctx) fail("A 2D canvas context is required for the TextDraw preview.");
  canvas.width=REFERENCE_WIDTH; canvas.height=REFERENCE_HEIGHT;
  ctx.clearRect(0,0,REFERENCE_WIDTH,REFERENCE_HEIGHT);ctx.fillStyle="#091321";ctx.fillRect(0,0,REFERENCE_WIDTH,REFERENCE_HEIGHT);
  ctx.save();ctx.strokeStyle="#1b2b42";ctx.lineWidth=1;
  for (let x=80;x<REFERENCE_WIDTH;x+=80) {ctx.beginPath();ctx.moveTo(x,0);ctx.lineTo(x,REFERENCE_HEIGHT);ctx.stroke();}
  for (let y=80;y<REFERENCE_HEIGHT;y+=80) {ctx.beginPath();ctx.moveTo(0,y);ctx.lineTo(REFERENCE_WIDTH,y);ctx.stroke();}
  ctx.restore();
  for (const element of layout.elements) {
    const rect=element.rect,style=element.style;ctx.save();
    if (element.role==="panel"||style.useBox) {ctx.fillStyle=rgba(style.boxColor);ctx.fillRect(rect.x,rect.y,rect.width,rect.height);}
    if (element.role==="text") {
      const fontSize=Math.max(8,Math.min(40,style.letterSize.height*10)),family=style.font===2?"monospace":"Arial, sans-serif";
      const weight=style.font===0?"700":style.font===3?"600":"500";
      ctx.font=weight+" "+fontSize+"px "+family;ctx.textAlign=style.alignment;ctx.textBaseline="middle";
      const anchorX=style.alignment==="left"?rect.x:style.alignment==="center"?rect.x+rect.width/2:rect.x+rect.width;
      if (style.shadow>0) {ctx.shadowColor="rgba(0,0,0,.8)";ctx.shadowBlur=style.shadow*1.4;ctx.shadowOffsetX=style.shadow;ctx.shadowOffsetY=style.shadow;}
      if (style.outline>0) {ctx.lineJoin="round";ctx.strokeStyle="rgba(0,0,0,.9)";ctx.lineWidth=Math.max(1,style.outline*1.25);ctx.strokeText(element.text,anchorX,rect.y+rect.height/2,rect.width);}
      ctx.fillStyle=rgba(style.textColor);ctx.fillText(element.text,anchorX,rect.y+rect.height/2,rect.width);
    }
    ctx.restore();
  }

  const selected=layout.elements.find((item)=>item.elementId===selectedElementId);
  if (selected) {
    const rect=selected.rect;
    const handles=[
      {id:"nw",x:rect.x,y:rect.y},{id:"n",x:rect.x+rect.width/2,y:rect.y},
      {id:"ne",x:rect.x+rect.width,y:rect.y},{id:"e",x:rect.x+rect.width,y:rect.y+rect.height/2},
      {id:"se",x:rect.x+rect.width,y:rect.y+rect.height},{id:"s",x:rect.x+rect.width/2,y:rect.y+rect.height},
      {id:"sw",x:rect.x,y:rect.y+rect.height},{id:"w",x:rect.x,y:rect.y+rect.height/2}
    ];
    ctx.save();
    ctx.fillStyle="#f5d28b";ctx.strokeStyle="#172338";ctx.lineWidth=1.5;
    for (const handle of handles) {
      ctx.fillRect(handle.x-4,handle.y-4,8,8);
      ctx.strokeRect(handle.x-4,handle.y-4,8,8);
    }
    ctx.restore();
  }
  if (selected) {ctx.save();ctx.strokeStyle="#f5d28b";ctx.lineWidth=2;ctx.setLineDash([6,4]);ctx.strokeRect(selected.rect.x,selected.rect.y,selected.rect.width,selected.rect.height);ctx.restore();}
  canvas.setAttribute("aria-label","Approximate TextDraw layout "+layout.layoutId+" on a 640 by 480 reference canvas.");
}



const DEFAULT_TEXTDRAW_HISTORY_LIMIT = 100;
const MAX_TEXTDRAW_HISTORY_LIMIT = 500;

function createTextDrawHistorySnapshot(layout, selectedElementId) {
  const normalized = validateTextDrawPreviewLayout(layout).layout;
  const selection = selectedElementId == null ? null :
    normalized.elements.some((element) => element.elementId === selectedElementId)
      ? selectedElementId : normalized.elements[0].elementId;
  return Object.freeze({ layout: normalized, selectedElementId: selection });
}

function textDrawHistorySnapshotsEqual(left, right) {
  return left.selectedElementId === right.selectedElementId &&
    serializeTextDrawLayout(left.layout) === serializeTextDrawLayout(right.layout);
}

/** Creates a bounded in-memory timeline of immutable validated layout snapshots. */
export function createTextDrawHistory(initialLayout, selectedElementId = null, maxEntries = DEFAULT_TEXTDRAW_HISTORY_LIMIT) {
  if (!Number.isInteger(maxEntries) || maxEntries < 2 || maxEntries > MAX_TEXTDRAW_HISTORY_LIMIT) {
    fail("TextDraw history limit must be an integer from 2 to 500.");
  }
  let entries = [createTextDrawHistorySnapshot(initialLayout, selectedElementId)];
  let cursor = 0;

  function current() {
    const entry = entries[cursor];
    return createTextDrawHistorySnapshot(entry.layout, entry.selectedElementId);
  }

  function record(layout, nextSelectedElementId = null) {
    const next = createTextDrawHistorySnapshot(layout, nextSelectedElementId);
    if (textDrawHistorySnapshotsEqual(entries[cursor], next)) return current();
    entries = entries.slice(0, cursor + 1); // Discard the redo branch after a divergent edit.
    entries.push(next);
    if (entries.length > maxEntries) entries.shift(); // Keep memory usage bounded.
    cursor = entries.length - 1;
    return current();
  }

  function undo() {
    if (cursor === 0) return null;
    cursor -= 1;
    return current();
  }

  function redo() {
    if (cursor >= entries.length - 1) return null;
    cursor += 1;
    return current();
  }

  function reset(layout, nextSelectedElementId = null) {
    entries = [createTextDrawHistorySnapshot(layout, nextSelectedElementId)];
    cursor = 0;
    return current();
  }

  return Object.freeze({
    record, undo, redo, reset, current,
    get canUndo() { return cursor > 0; },
    get canRedo() { return cursor < entries.length - 1; },
    get length() { return entries.length; },
    get position() { return cursor; }
  });
}

/** Returns a validated immutable copy with one existing element updated. */
export function updateTextDrawElement(layout, elementId, patch) {
  if (!isRecord(patch) || !onlyKeys(patch, ["text", "rect", "style"])) fail("TextDraw edit patch contains unsupported fields.");
  if (patch.rect !== undefined && !onlyKeys(patch.rect, ["x", "y", "width", "height"])) fail("TextDraw rectangle patch contains unsupported fields.");
  if (patch.style !== undefined && !onlyKeys(patch.style, ["font", "alignment", "letterSize", "textColor", "backgroundColor", "boxColor", "useBox", "proportional", "outline", "shadow"])) fail("TextDraw style patch contains unsupported fields.");
  const source = validateTextDrawPreviewLayout(layout).layout;
  let found = false;
  const elements = source.elements.map((element) => {
    if (element.elementId !== elementId) return element;
    found = true;
    const stylePatch = patch.style || {};
    return {
      ...element,
      ...patch,
      rect: { ...element.rect, ...(patch.rect || {}) },
      style: {
        ...element.style,
        ...stylePatch,
        letterSize: { ...element.style.letterSize, ...(stylePatch.letterSize || {}) }
      }
    };
  });
  if (!found) fail("TextDraw element was not found: " + elementId + ".");
  return validateTextDrawPreviewLayout({
    layoutId: source.layoutId,
    projectId: source.projectId,
    scope: source.scope,
    elements
  });
}

/** Adds a basic local text or panel element and validates the resulting layout. */
export function addTextDrawElement(layout, role = "text") {
  if (role !== "text" && role !== "panel") fail("New TextDraw element role must be text or panel.");
  const source = validateTextDrawPreviewLayout(layout).layout;
  if (source.elements.length >= 256) fail("A TextDraw layout cannot contain more than 256 elements.");
  const prefix = role === "text" ? "text" : "panel";
  let suffix = source.elements.length + 1;
  let elementId = prefix + "-" + suffix;
  const existingIds = new Set(source.elements.map((item) => item.elementId));
  while (existingIds.has(elementId)) {
    suffix += 1;
    elementId = prefix + "-" + suffix;
  }
  const offset = source.elements.length;
  const x = Math.min(24 + offset * 12, 320);
  const y = Math.min(36 + offset * 14, 420);
  const element = {
    elementId,
    role,
    rect: { x, y, width: role === "panel" ? 300 : 260, height: role === "panel" ? 56 : 32 },
    text: role === "text" ? "New Text" : "",
    style: {
      font: 1,
      alignment: "left",
      letterSize: { width: 0.25, height: 1.0 },
      textColor: "#ffffffff",
      backgroundColor: "#000000ff",
      boxColor: role === "panel" ? "#182840ee" : "#00000000",
      useBox: role === "panel",
      proportional: true,
      outline: 1,
      shadow: 0
    }
  };
  return validateTextDrawPreviewLayout({
    layoutId: source.layoutId,
    projectId: source.projectId,
    scope: source.scope,
    elements: [...source.elements, element]
  });
}

/** Removes a selected element; the contract requires at least one layout element. */
export function removeTextDrawElement(layout, elementId) {
  const source = validateTextDrawPreviewLayout(layout).layout;
  const elements = source.elements.filter((item) => item.elementId !== elementId);
  if (elements.length === source.elements.length) fail("TextDraw element was not found: " + elementId + ".");
  if (elements.length === 0) fail("A TextDraw layout must keep at least one element.");
  return validateTextDrawPreviewLayout({
    layoutId: source.layoutId,
    projectId: source.projectId,
    scope: source.scope,
    elements
  });
}

/** Serializes a validated layout for a local JSON download or copy operation. */
export function serializeTextDrawLayout(layout) {
  return JSON.stringify(validateTextDrawPreviewLayout(layout).layout, null, 2) + "\n";
}


const RESIZE_HANDLES = Object.freeze(["nw","n","ne","e","se","s","sw","w"]);
const RESIZE_HANDLE_TOLERANCE = 10;
const MIN_RESIZE_DIMENSION = 1;

function roundCoordinate(value) {
  return Math.round(value * 10) / 10;
}

function clamp(value, minimum, maximum) {
  return Math.min(maximum, Math.max(minimum, value));
}

/** Returns the top-most element covering a point in 640x480 design coordinates. */
export function hitTestTextDrawElement(layout, x, y) {
  if (!Number.isFinite(x) || !Number.isFinite(y)) fail("TextDraw hit-test coordinates must be finite numbers.");
  const source = validateTextDrawPreviewLayout(layout).layout;
  for (let index = source.elements.length - 1; index >= 0; index -= 1) {
    const element = source.elements[index];
    const rect = element.rect;
    if (x >= rect.x && y >= rect.y && x <= rect.x + rect.width && y <= rect.y + rect.height) {
      return element.elementId;
    }
  }
  return null;
}

/** Finds the nearest resize handle within a bounded design-space tolerance. */
export function getTextDrawResizeHandle(rect, x, y, tolerance = RESIZE_HANDLE_TOLERANCE) {
  if (!isRecord(rect) || ![rect.x,rect.y,rect.width,rect.height,x,y,tolerance].every(Number.isFinite) ||
      rect.width <= 0 || rect.height <= 0 || tolerance < 0 || tolerance > 32) {
    fail("TextDraw resize hit-test geometry is invalid.");
  }
  const points = [
    {id:"nw",x:rect.x,y:rect.y},
    {id:"n",x:rect.x+rect.width/2,y:rect.y},
    {id:"ne",x:rect.x+rect.width,y:rect.y},
    {id:"e",x:rect.x+rect.width,y:rect.y+rect.height/2},
    {id:"se",x:rect.x+rect.width,y:rect.y+rect.height},
    {id:"s",x:rect.x+rect.width/2,y:rect.y+rect.height},
    {id:"sw",x:rect.x,y:rect.y+rect.height},
    {id:"w",x:rect.x,y:rect.y+rect.height/2}
  ];
  let nearest = null;
  let nearestDistance = tolerance * tolerance;
  for (const point of points) {
    const dx = x - point.x, dy = y - point.y;
    const distance = dx * dx + dy * dy;
    if (distance <= nearestDistance) {
      nearest = point.id;
      nearestDistance = distance;
    }
  }
  return nearest;
}

/** Moves an element while clamping its estimated bounds to the reference canvas. */
export function moveTextDrawElement(layout, elementId, deltaX, deltaY) {
  if (!Number.isFinite(deltaX) || !Number.isFinite(deltaY)) fail("TextDraw move deltas must be finite numbers.");
  const source = validateTextDrawPreviewLayout(layout).layout;
  const element = source.elements.find((item) => item.elementId === elementId);
  if (!element) fail("TextDraw element was not found: " + elementId + ".");
  const rect = element.rect;
  const x = Math.min(640 - rect.width, Math.max(0, roundCoordinate(clamp(rect.x + deltaX, 0, 640 - rect.width))));
  const y = Math.min(480 - rect.height, Math.max(0, roundCoordinate(clamp(rect.y + deltaY, 0, 480 - rect.height))));
  return updateTextDrawElement(source, elementId, {rect:{x,y}});
}

/** Resizes using one of eight edge/corner handles and preserves a 1-unit minimum. */
export function resizeTextDrawElement(layout, elementId, handle, deltaX, deltaY) {
  if (!RESIZE_HANDLES.includes(handle)) fail("TextDraw resize handle is not supported.");
  if (!Number.isFinite(deltaX) || !Number.isFinite(deltaY)) fail("TextDraw resize deltas must be finite numbers.");
  const source = validateTextDrawPreviewLayout(layout).layout;
  const element = source.elements.find((item) => item.elementId === elementId);
  if (!element) fail("TextDraw element was not found: " + elementId + ".");
  const rect = element.rect;
  let left = rect.x, right = rect.x + rect.width, top = rect.y, bottom = rect.y + rect.height;

  if (handle.includes("w")) left = clamp(rect.x + deltaX, 0, right - MIN_RESIZE_DIMENSION);
  if (handle.includes("e")) right = clamp(rect.x + rect.width + deltaX, left + MIN_RESIZE_DIMENSION, 640);
  if (handle.includes("n")) top = clamp(rect.y + deltaY, 0, bottom - MIN_RESIZE_DIMENSION);
  if (handle.includes("s")) bottom = clamp(rect.y + rect.height + deltaY, top + MIN_RESIZE_DIMENSION, 480);

  // Round both rectangle edges first so their sum cannot escape the canvas.
  const nextLeft = clamp(roundCoordinate(left), 0, 640 - MIN_RESIZE_DIMENSION);
  const nextTop = clamp(roundCoordinate(top), 0, 480 - MIN_RESIZE_DIMENSION);
  const nextRight = clamp(roundCoordinate(right), nextLeft + MIN_RESIZE_DIMENSION, 640);
  const nextBottom = clamp(roundCoordinate(bottom), nextTop + MIN_RESIZE_DIMENSION, 480);
  const nextRect = {
    x: nextLeft,
    y: nextTop,
    width: roundCoordinate(nextRight - nextLeft),
    height: roundCoordinate(nextBottom - nextTop)
  };
  return updateTextDrawElement(source, elementId, {rect:nextRect});
}
