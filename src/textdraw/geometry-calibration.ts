export type TextDrawGeometryCaseId =
  | "global-left"
  | "global-center"
  | "global-right"
  | "player-left"
  | "player-center"
  | "player-right";

export interface TextDrawPixelRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface TextDrawGeometryMeasurementCase {
  readonly caseId: TextDrawGeometryCaseId;
  readonly screenshotId: string;
  readonly textBoundsPx: TextDrawPixelRect;
  readonly boxBoundsPx: TextDrawPixelRect;
}

export interface TextDrawGeometryMeasurementSet {
  readonly schemaVersion: 1;
  readonly measuredAt: string;
  readonly measurementMethod: "pixel-ruler";
  readonly evidenceReportSha256: string;
  readonly screenshotWidth: number;
  readonly screenshotHeight: number;
  readonly gameViewportPx: TextDrawPixelRect;
  readonly cases: readonly TextDrawGeometryMeasurementCase[];
}

export interface TextDrawGeometryCalibrationThresholds {
  readonly maxAbsoluteResidualNativeUnits: number;
  readonly minimumRSquared: number;
}

export interface TextDrawGeometryAffineFit {
  readonly input: string;
  readonly output: string;
  readonly slope: number;
  readonly intercept: number;
  readonly rSquared: number;
  readonly rootMeanSquareErrorNativeUnits: number;
  readonly maxAbsoluteResidualNativeUnits: number;
  readonly distinctInputCount: number;
  readonly sampleCount: number;
  readonly passesThresholds: boolean;
}

export interface TextDrawGeometryCalibrationResult {
  readonly schemaVersion: 1;
  readonly calibrationId: string;
  readonly evidenceReportSha256: string;
  readonly measurementSetSha256: string;
  readonly target: {
    readonly runtime: "samp" | "open.mp";
    readonly runtimeVersion: string;
    readonly serverBuild: string;
    readonly clientVersion: string;
    readonly clientPlatform: string;
    readonly buildTarget: "samp-compat" | "open.mp";
    readonly sourceCommit: string;
    readonly sourceSha256: string;
    readonly probeArtifactSha256?: string;
  };
  readonly measurement: {
    readonly measuredAt: string;
    readonly screenshotWidth: number;
    readonly screenshotHeight: number;
    readonly gameViewportPx: TextDrawPixelRect;
    readonly measuredCaseCount: number;
  };
  readonly models: {
    readonly createX: TextDrawGeometryAffineFit;
    readonly createY: TextDrawGeometryAffineFit;
    readonly textSizeX: TextDrawGeometryAffineFit;
    readonly textSizeY: TextDrawGeometryAffineFit;
  };
  readonly boxOriginOffsetsByAlignment: Readonly<Record<
    "left" | "center" | "right",
    {
      readonly xReferenceUnits: number;
      readonly yReferenceUnits: number;
      readonly sampleCount: number;
    }
  >>;
  readonly assessment: {
    readonly status: "candidate" | "diagnostic-only";
    readonly visualReviewPassed: boolean;
    readonly fitQualityPassed: boolean;
    readonly thresholds: TextDrawGeometryCalibrationThresholds;
    readonly blockers: readonly string[];
    readonly requiresIndependentReview: true;
    readonly productionEnabled: false;
  };
}

interface NumericPoint {
  readonly input: number;
  readonly output: number;
}

interface RuntimeEvidenceCase {
  readonly caseId: string;
  readonly scope: "global" | "player";
  readonly alignment: "left" | "center" | "right";
  readonly native: {
    readonly createX: number;
    readonly createY: number;
    readonly textSizeX: number;
    readonly textSizeY: number;
    readonly handle: number;
  };
  readonly screenshotId: string;
  readonly visualReview: {
    readonly textVisible: string;
    readonly alignment: string;
    readonly box: string;
    readonly clipping: string;
  };
}

const EXPECTED_CASE_IDS: readonly TextDrawGeometryCaseId[] = Object.freeze([
  "global-left",
  "global-center",
  "global-right",
  "player-left",
  "player-center",
  "player-right"
]);

const DEFAULT_THRESHOLDS: TextDrawGeometryCalibrationThresholds = Object.freeze({
  maxAbsoluteResidualNativeUnits: 8,
  minimumRSquared: 0.98
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function requireRecord(value: unknown, label: string): Record<string, unknown> {
  if (!isRecord(value)) throw new Error(label + " must be a JSON object.");
  return value;
}

function requireText(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(label + " must be a non-empty string.");
  }
  return value;
}

function requireHash(value: unknown, label: string): string {
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value)) {
    throw new Error(label + " must be a lowercase SHA-256 fingerprint.");
  }
  return value;
}

function requirePositiveInteger(value: unknown, label: string, maximum = 32_768): number {
  if (!Number.isSafeInteger(value) || (value as number) <= 0 || (value as number) > maximum) {
    throw new Error(label + " must be a positive integer no larger than " + maximum + ".");
  }
  return value as number;
}

function readPixelRect(value: unknown, label: string): TextDrawPixelRect {
  const rectangle = requireRecord(value, label);
  const left = rectangle.left;
  const top = rectangle.top;
  const width = rectangle.width;
  const height = rectangle.height;
  if (![left, top, width, height].every(isFiniteNumber)) {
    throw new Error(label + " must contain finite left, top, width, and height values.");
  }
  if ((left as number) < 0 || (top as number) < 0 || (width as number) <= 0 || (height as number) <= 0) {
    throw new Error(label + " must have non-negative origins and positive dimensions.");
  }
  return Object.freeze({
    left: left as number,
    top: top as number,
    width: width as number,
    height: height as number
  });
}

function assertRectInside(
  rectangle: TextDrawPixelRect,
  width: number,
  height: number,
  label: string
): void {
  const epsilon = 0.001;
  if (
    rectangle.left + rectangle.width > width + epsilon ||
    rectangle.top + rectangle.height > height + epsilon
  ) {
    throw new Error(label + " extends outside the screenshot dimensions.");
  }
}

function assertRectInsideViewport(
  rectangle: TextDrawPixelRect,
  viewport: TextDrawPixelRect,
  label: string
): void {
  const epsilon = 0.001;
  if (
    rectangle.left < viewport.left - epsilon ||
    rectangle.top < viewport.top - epsilon ||
    rectangle.left + rectangle.width > viewport.left + viewport.width + epsilon ||
    rectangle.top + rectangle.height > viewport.top + viewport.height + epsilon
  ) {
    throw new Error(label + " extends outside the game viewport.");
  }
}

function assertMeasuredRect(rectangle: TextDrawPixelRect, label: string): void {
  // The generator uses 1x1 rectangles as explicit placeholders, never real measurements.
  if (rectangle.width <= 1 || rectangle.height <= 1) {
    throw new Error(label + " still contains placeholder bounds; manually measure the screenshot rectangle.");
  }
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[middle]!;
  return (sorted[middle - 1]! + sorted[middle]!) / 2;
}

function fitAffine(
  points: readonly NumericPoint[],
  inputLabel: string,
  outputLabel: string,
  thresholds: TextDrawGeometryCalibrationThresholds
): TextDrawGeometryAffineFit {
  if (points.length < 4) {
    throw new Error(inputLabel + " calibration requires at least four measurements.");
  }

  const distinctInputCount = new Set(points.map((point) => point.input.toFixed(6))).size;
  if (distinctInputCount < 3) {
    throw new Error(inputLabel + " calibration requires at least three distinct measured inputs.");
  }

  const meanInput = points.reduce((sum, point) => sum + point.input, 0) / points.length;
  const meanOutput = points.reduce((sum, point) => sum + point.output, 0) / points.length;
  let variance = 0;
  let covariance = 0;
  let totalOutputVariance = 0;

  for (const point of points) {
    const inputDelta = point.input - meanInput;
    const outputDelta = point.output - meanOutput;
    variance += inputDelta * inputDelta;
    covariance += inputDelta * outputDelta;
    totalOutputVariance += outputDelta * outputDelta;
  }

  if (variance <= Number.EPSILON || totalOutputVariance <= Number.EPSILON) {
    throw new Error(inputLabel + " calibration has insufficient variation for a stable affine fit.");
  }

  const slope = covariance / variance;
  const intercept = meanOutput - slope * meanInput;
  if (!Number.isFinite(slope) || slope <= 0 || !Number.isFinite(intercept)) {
    throw new Error(inputLabel + " calibration produced a non-positive or non-finite scale.");
  }

  let residualSquares = 0;
  let maximumAbsoluteResidual = 0;
  for (const point of points) {
    const residual = point.output - (slope * point.input + intercept);
    residualSquares += residual * residual;
    maximumAbsoluteResidual = Math.max(maximumAbsoluteResidual, Math.abs(residual));
  }

  const rSquared = 1 - residualSquares / totalOutputVariance;
  const rmse = Math.sqrt(residualSquares / points.length);
  const normalizedRSquared = Math.max(0, Math.min(1, rSquared));
  const passesThresholds =
    maximumAbsoluteResidual <= thresholds.maxAbsoluteResidualNativeUnits &&
    normalizedRSquared >= thresholds.minimumRSquared;

  return Object.freeze({
    input: inputLabel,
    output: outputLabel,
    slope,
    intercept,
    rSquared: normalizedRSquared,
    rootMeanSquareErrorNativeUnits: rmse,
    maxAbsoluteResidualNativeUnits: maximumAbsoluteResidual,
    distinctInputCount,
    sampleCount: points.length,
    passesThresholds
  });
}

function assertMeasurementSet(value: unknown): TextDrawGeometryMeasurementSet {
  const measurement = requireRecord(value, "Geometry measurement set");
  if (measurement.schemaVersion !== 1) {
    throw new Error("Geometry measurement schemaVersion must be 1.");
  }
  const measuredAt = requireText(measurement.measuredAt, "measuredAt");
  if (Number.isNaN(Date.parse(measuredAt))) {
    throw new Error("measuredAt must be a valid date-time.");
  }
  if (measurement.measurementMethod !== "pixel-ruler") {
    throw new Error("measurementMethod must be pixel-ruler.");
  }
  const evidenceReportSha256 = requireHash(measurement.evidenceReportSha256, "evidenceReportSha256");
  const screenshotWidth = requirePositiveInteger(measurement.screenshotWidth, "screenshotWidth");
  const screenshotHeight = requirePositiveInteger(measurement.screenshotHeight, "screenshotHeight");
  const gameViewportPx = readPixelRect(measurement.gameViewportPx, "gameViewportPx");
  assertRectInside(gameViewportPx, screenshotWidth, screenshotHeight, "gameViewportPx");

  if (!Array.isArray(measurement.cases) || measurement.cases.length !== 6) {
    throw new Error("Geometry measurement set must contain exactly six cases.");
  }

  const seen = new Set<string>();
  const cases = measurement.cases.map((item, index) => {
    const entry = requireRecord(item, "cases[" + index + "]");
    const caseId = entry.caseId;
    const screenshotId = entry.screenshotId;
    if (
      typeof caseId !== "string" ||
      !EXPECTED_CASE_IDS.includes(caseId as TextDrawGeometryCaseId) ||
      seen.has(caseId)
    ) {
      throw new Error("Geometry measurement cases must contain each global/player alignment exactly once.");
    }
    seen.add(caseId);
    const textBoundsPx = readPixelRect(entry.textBoundsPx, caseId + ".textBoundsPx");
    const boxBoundsPx = readPixelRect(entry.boxBoundsPx, caseId + ".boxBoundsPx");
    assertRectInside(textBoundsPx, screenshotWidth, screenshotHeight, caseId + ".textBoundsPx");
    assertRectInside(boxBoundsPx, screenshotWidth, screenshotHeight, caseId + ".boxBoundsPx");
    assertRectInsideViewport(textBoundsPx, gameViewportPx, caseId + ".textBoundsPx");
    assertRectInsideViewport(boxBoundsPx, gameViewportPx, caseId + ".boxBoundsPx");
    assertMeasuredRect(textBoundsPx, caseId + ".textBoundsPx");
    assertMeasuredRect(boxBoundsPx, caseId + ".boxBoundsPx");
    return Object.freeze({
      caseId: caseId as TextDrawGeometryCaseId,
      screenshotId: requireText(screenshotId, caseId + ".screenshotId"),
      textBoundsPx,
      boxBoundsPx
    });
  });

  for (const expected of EXPECTED_CASE_IDS) {
    if (!seen.has(expected)) throw new Error("Missing geometry measurement case: " + expected + ".");
  }

  return Object.freeze({
    schemaVersion: 1,
    measuredAt,
    measurementMethod: "pixel-ruler",
    evidenceReportSha256,
    screenshotWidth,
    screenshotHeight,
    gameViewportPx,
    cases: Object.freeze(cases)
  });
}

function assertRuntimeEvidenceReport(value: unknown): {
  readonly probe: Record<string, unknown>;
  readonly environment: Record<string, unknown>;
  readonly cases: readonly RuntimeEvidenceCase[];
  readonly screenshotIds: ReadonlySet<string>;
} {
  const report = requireRecord(value, "Runtime evidence report");
  const probe = requireRecord(report.probe, "Runtime evidence report probe");
  const environment = requireRecord(report.environment, "Runtime evidence report environment");
  const artifacts = requireRecord(report.artifacts, "Runtime evidence report artifacts");
  if (!Array.isArray(report.cases) || report.cases.length !== 6) {
    throw new Error("Runtime evidence report must contain exactly six cases.");
  }
  if (!Array.isArray(artifacts.screenshots)) {
    throw new Error("Runtime evidence report must contain screenshot metadata.");
  }
  const screenshotIds = new Set<string>();
  for (const screenshot of artifacts.screenshots) {
    const item = requireRecord(screenshot, "Runtime evidence screenshot");
    const id = requireText(item.id, "Runtime evidence screenshot ID");
    if (screenshotIds.has(id)) throw new Error("Duplicate runtime evidence screenshot ID: " + id + ".");
    screenshotIds.add(id);
  }

  const caseIds = new Set<string>();
  const cases = report.cases.map((item, index): RuntimeEvidenceCase => {
    const entry = requireRecord(item, "Runtime evidence case " + index);
    const native = requireRecord(entry.native, "Runtime evidence native arguments");
    const visualReview = requireRecord(entry.visualReview, "Runtime evidence visual review");
    const caseId = requireText(entry.caseId, "Runtime evidence case ID");
    if (!EXPECTED_CASE_IDS.includes(caseId as TextDrawGeometryCaseId) || caseIds.has(caseId)) {
      throw new Error("Runtime evidence report must contain each global/player alignment exactly once.");
    }
    caseIds.add(caseId);
    const scope = entry.scope;
    const alignment = entry.alignment;
    if ((scope !== "global" && scope !== "player") ||
        (alignment !== "left" && alignment !== "center" && alignment !== "right") ||
        caseId !== scope + "-" + alignment) {
      throw new Error("Runtime evidence scope, alignment, and caseId do not agree.");
    }
    for (const key of ["createX", "createY", "textSizeX", "textSizeY", "handle"] as const) {
      if (!Number.isSafeInteger(native[key]) || (native[key] as number) < 0) {
        throw new Error("Runtime evidence native." + key + " is invalid for " + caseId + ".");
      }
    }
    for (const key of ["textVisible", "alignment", "box", "clipping"] as const) {
      if (visualReview[key] !== "pass" && visualReview[key] !== "fail" && visualReview[key] !== "not-reviewed") {
        throw new Error("Runtime evidence visual review is invalid for " + caseId + ".");
      }
    }
    return Object.freeze({
      caseId,
      scope,
      alignment,
      native: {
        createX: native.createX as number,
        createY: native.createY as number,
        textSizeX: native.textSizeX as number,
        textSizeY: native.textSizeY as number,
        handle: native.handle as number
      },
      screenshotId: requireText(entry.screenshotId, "Runtime evidence screenshotId"),
      visualReview: {
        textVisible: visualReview.textVisible as string,
        alignment: visualReview.alignment as string,
        box: visualReview.box as string,
        clipping: visualReview.clipping as string
      }
    });
  });

  for (const item of cases) {
    if (!screenshotIds.has(item.screenshotId)) {
      throw new Error("Runtime evidence case " + item.caseId + " references an unknown screenshot.");
    }
  }

  if (environment.runtime !== "samp" && environment.runtime !== "open.mp") {
    throw new Error("Runtime evidence runtime must be samp or open.mp.");
  }
  if (
    (environment.runtime === "samp" && probe.buildTarget !== "samp-compat") ||
    (environment.runtime === "open.mp" && probe.buildTarget !== "open.mp")
  ) {
    throw new Error("Runtime evidence runtime and probe build target do not match.");
  }

  return Object.freeze({
    probe,
    environment,
    cases: Object.freeze(cases),
    screenshotIds
  });
}

/**
 * Fit candidate affine transforms from manually measured screenshot geometry.
 * The result is diagnostic evidence only: it is not a runtime resolver and never
 * enables native operations. The six probe points are one calibration sample set,
 * not a substitute for independent client/runtime conformance.
 */
export function analyzeTextDrawGeometryCalibration(
  runtimeEvidence: unknown,
  measurementsInput: unknown,
  expectedEvidenceReportSha256: string,
  measurementSetSha256: string,
  thresholdInput: Partial<TextDrawGeometryCalibrationThresholds> = {}
): TextDrawGeometryCalibrationResult {
  const evidence = assertRuntimeEvidenceReport(runtimeEvidence);
  const measurements = assertMeasurementSet(measurementsInput);
  const expectedHash = requireHash(expectedEvidenceReportSha256, "expectedEvidenceReportSha256");
  const measuredHash = requireHash(measurementSetSha256, "measurementSetSha256");
  if (measurements.evidenceReportSha256 !== expectedHash) {
    throw new Error("Geometry measurement set is bound to a different runtime evidence report.");
  }

  const thresholds: TextDrawGeometryCalibrationThresholds = Object.freeze({
    maxAbsoluteResidualNativeUnits:
      thresholdInput.maxAbsoluteResidualNativeUnits ?? DEFAULT_THRESHOLDS.maxAbsoluteResidualNativeUnits,
    minimumRSquared: thresholdInput.minimumRSquared ?? DEFAULT_THRESHOLDS.minimumRSquared
  });
  if (
    !isFiniteNumber(thresholds.maxAbsoluteResidualNativeUnits) ||
    thresholds.maxAbsoluteResidualNativeUnits <= 0 ||
    thresholds.maxAbsoluteResidualNativeUnits > 64 ||
    !isFiniteNumber(thresholds.minimumRSquared) ||
    thresholds.minimumRSquared < 0.8 ||
    thresholds.minimumRSquared > 1
  ) {
    throw new Error("Geometry calibration thresholds are outside their supported ranges.");
  }

  const evidenceById = new Map(evidence.cases.map((item) => [item.caseId, item]));
  const measurementById = new Map(measurements.cases.map((item) => [item.caseId, item]));
  const viewport = measurements.gameViewportPx;
  const toReferenceX = (pixel: number) =>
    ((pixel - viewport.left) / viewport.width) * 640;
  const toReferenceY = (pixel: number) =>
    ((pixel - viewport.top) / viewport.height) * 480;

  const createXPoints: NumericPoint[] = [];
  const createYPoints: NumericPoint[] = [];
  const textSizeXPoints: NumericPoint[] = [];
  const textSizeYPoints: NumericPoint[] = [];
  const offsets = new Map<"left" | "center" | "right", { x: number[]; y: number[] }>();
  for (const alignment of ["left", "center", "right"] as const) {
    offsets.set(alignment, { x: [], y: [] });
  }

  for (const expectedCaseId of EXPECTED_CASE_IDS) {
    const nativeCase = evidenceById.get(expectedCaseId);
    const measuredCase = measurementById.get(expectedCaseId);
    if (!nativeCase || !measuredCase) {
      throw new Error("Runtime evidence and geometry measurements must contain the same six cases.");
    }
    if (!evidence.screenshotIds.has(measuredCase.screenshotId)) {
      throw new Error("Measurement " + expectedCaseId + " references an unknown screenshot ID.");
    }
    if (measuredCase.screenshotId !== nativeCase.screenshotId) {
      throw new Error(
        "Measurement " + expectedCaseId +
        " references a different screenshot from its runtime evidence case."
      );
    }

    const xAnchorFraction = nativeCase.alignment === "left"
      ? 0
      : nativeCase.alignment === "center"
        ? 0.5
        : 1;
    const anchorX = toReferenceX(
      measuredCase.textBoundsPx.left + measuredCase.textBoundsPx.width * xAnchorFraction
    );
    const textTop = toReferenceY(measuredCase.textBoundsPx.top);
    const boxLeft = toReferenceX(measuredCase.boxBoundsPx.left);
    const boxTop = toReferenceY(measuredCase.boxBoundsPx.top);
    const boxWidth = (measuredCase.boxBoundsPx.width / viewport.width) * 640;
    const boxHeight = (measuredCase.boxBoundsPx.height / viewport.height) * 480;

    createXPoints.push({ input: anchorX, output: nativeCase.native.createX });
    createYPoints.push({ input: textTop, output: nativeCase.native.createY });
    textSizeXPoints.push({ input: boxWidth, output: nativeCase.native.textSizeX });
    textSizeYPoints.push({ input: boxHeight, output: nativeCase.native.textSizeY });

    const offset = offsets.get(nativeCase.alignment)!;
    offset.x.push(boxLeft - anchorX);
    offset.y.push(boxTop - textTop);
  }

  const models = Object.freeze({
    createX: fitAffine(createXPoints, "Observed alignment anchor X in reference-canvas units", "TextDrawCreate X native units", thresholds),
    createY: fitAffine(createYPoints, "Observed glyph-top Y in reference-canvas units", "TextDrawCreate Y native units", thresholds),
    textSizeX: fitAffine(textSizeXPoints, "Observed TextDraw box width in reference-canvas units", "TextDrawTextSize X native units", thresholds),
    textSizeY: fitAffine(textSizeYPoints, "Observed TextDraw box height in reference-canvas units", "TextDrawTextSize Y native units", thresholds)
  });

  const boxOriginOffsetsByAlignment = Object.freeze({
    left: Object.freeze({
      xReferenceUnits: median(offsets.get("left")!.x),
      yReferenceUnits: median(offsets.get("left")!.y),
      sampleCount: offsets.get("left")!.x.length
    }),
    center: Object.freeze({
      xReferenceUnits: median(offsets.get("center")!.x),
      yReferenceUnits: median(offsets.get("center")!.y),
      sampleCount: offsets.get("center")!.x.length
    }),
    right: Object.freeze({
      xReferenceUnits: median(offsets.get("right")!.x),
      yReferenceUnits: median(offsets.get("right")!.y),
      sampleCount: offsets.get("right")!.x.length
    })
  });

  const visualReviewPassed = evidence.cases.every((item) =>
    item.visualReview.textVisible === "pass" &&
    item.visualReview.alignment === "pass" &&
    item.visualReview.box === "pass" &&
    item.visualReview.clipping === "pass"
  );
  const fitQualityPassed = Object.values(models).every((model) => model.passesThresholds);
  const blockers: string[] = [];
  if (!visualReviewPassed) {
    blockers.push("All 24 screenshot visual-review fields must be pass before a geometry candidate can be considered.");
  }
  for (const [key, model] of Object.entries(models)) {
    if (!model.passesThresholds) {
      blockers.push(
        key + " fit exceeds the configured residual or R-squared threshold."
      );
    }
  }

  const target = {
    runtime: evidence.environment.runtime as "samp" | "open.mp",
    runtimeVersion: requireText(evidence.environment.runtimeVersion, "runtimeVersion"),
    serverBuild: requireText(evidence.environment.serverBuild, "serverBuild"),
    clientVersion: requireText(evidence.environment.clientVersion, "clientVersion"),
    clientPlatform: requireText(evidence.environment.clientPlatform, "clientPlatform"),
    buildTarget: evidence.probe.buildTarget as "samp-compat" | "open.mp",
    sourceCommit: requireText(evidence.probe.sourceCommit, "sourceCommit"),
    sourceSha256: requireText(evidence.probe.sourceSha256, "sourceSha256"),
    ...(typeof evidence.probe.probeArtifactSha256 === "string"
      ? { probeArtifactSha256: evidence.probe.probeArtifactSha256 }
      : {})
  };

  return Object.freeze({
    schemaVersion: 1,
    calibrationId: "textdraw-geometry-" + measuredHash.slice(0, 12),
    evidenceReportSha256: expectedHash,
    measurementSetSha256: measuredHash,
    target: Object.freeze(target),
    measurement: Object.freeze({
      measuredAt: measurements.measuredAt,
      screenshotWidth: measurements.screenshotWidth,
      screenshotHeight: measurements.screenshotHeight,
      gameViewportPx: measurements.gameViewportPx,
      measuredCaseCount: measurements.cases.length
    }),
    models,
    boxOriginOffsetsByAlignment,
    assessment: Object.freeze({
      status: visualReviewPassed && fitQualityPassed ? "candidate" as const : "diagnostic-only" as const,
      visualReviewPassed,
      fitQualityPassed,
      thresholds,
      blockers: Object.freeze(blockers),
      requiresIndependentReview: true as const,
      productionEnabled: false as const
    })
  });
}
