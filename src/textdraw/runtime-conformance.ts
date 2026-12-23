export type TextDrawRuntimeName = "samp" | "open.mp";
export type TextDrawRuntimeComparisonStatus = "comparable" | "divergent" | "blocked";
type Alignment = "left" | "center" | "right";
type ModelName = "createX" | "createY" | "textSizeX" | "textSizeY";

export interface TextDrawRuntimeConformanceThresholds {
  readonly maxSlopeDifferencePercent: number;
  readonly maxInterceptDifferenceNativeUnits: number;
  readonly maxBoxOffsetDifferenceReferenceUnits: number;
}

export interface TextDrawRuntimeConformanceResult {
  readonly schemaVersion: 1;
  readonly comparisonId: string;
  readonly calibrations: {
    readonly samp: {
      readonly calibrationId: string;
      readonly evidenceReportSha256: string;
      readonly measurementSetSha256: string;
      readonly runtimeVersion: string;
      readonly serverBuild: string;
    };
    readonly openMp: {
      readonly calibrationId: string;
      readonly evidenceReportSha256: string;
      readonly measurementSetSha256: string;
      readonly runtimeVersion: string;
      readonly serverBuild: string;
    };
  };
  readonly sharedClientContext: {
    readonly clientVersion: string;
    readonly clientPlatform: string;
    readonly screenshotWidth: number;
    readonly screenshotHeight: number;
    readonly gameViewportPx: {
      readonly left: number;
      readonly top: number;
      readonly width: number;
      readonly height: number;
    };
  };
  readonly modelComparisons: Readonly<Record<ModelName, {
    readonly sampSlope: number;
    readonly openMpSlope: number;
    readonly slopeDifferencePercent: number;
    readonly sampIntercept: number;
    readonly openMpIntercept: number;
    readonly interceptDifferenceNativeUnits: number;
    readonly passesThresholds: boolean;
  }>>;
  readonly boxOffsetComparisons: Readonly<Record<Alignment, {
    readonly xDifferenceReferenceUnits: number;
    readonly yDifferenceReferenceUnits: number;
    readonly passesThresholds: boolean;
  }>>;
  readonly assessment: {
    readonly status: TextDrawRuntimeComparisonStatus;
    readonly thresholds: TextDrawRuntimeConformanceThresholds;
    readonly blockers: readonly string[];
    readonly requiresIndependentReview: true;
    readonly productionEnabled: false;
  };
}

interface CalibrationSnapshot {
  readonly schemaVersion: 1;
  readonly calibrationId: string;
  readonly evidenceReportSha256: string;
  readonly measurementSetSha256: string;
  readonly target: {
    readonly runtime: TextDrawRuntimeName;
    readonly runtimeVersion: string;
    readonly serverBuild: string;
    readonly clientVersion: string;
    readonly clientPlatform: string;
    readonly buildTarget: "samp-compat" | "open.mp";
    readonly sourceSha256: string;
  };
  readonly measurement: {
    readonly screenshotWidth: number;
    readonly screenshotHeight: number;
    readonly gameViewportPx: {
      readonly left: number;
      readonly top: number;
      readonly width: number;
      readonly height: number;
    };
  };
  readonly models: Record<ModelName, {
    readonly slope: number;
    readonly intercept: number;
    readonly passesThresholds: boolean;
  }>;
  readonly boxOriginOffsetsByAlignment: Record<Alignment, {
    readonly xReferenceUnits: number;
    readonly yReferenceUnits: number;
  }>;
  readonly assessment: {
    readonly status: "candidate" | "diagnostic-only";
    readonly visualReviewPassed: boolean;
    readonly fitQualityPassed: boolean;
    readonly blockers: readonly string[];
    readonly requiresIndependentReview: true;
    readonly productionEnabled: false;
  };
}

const MODEL_NAMES: readonly ModelName[] = Object.freeze([
  "createX", "createY", "textSizeX", "textSizeY"
]);
const ALIGNMENTS: readonly Alignment[] = Object.freeze(["left", "center", "right"]);

export const DEFAULT_TEXTDRAW_RUNTIME_CONFORMANCE_THRESHOLDS: TextDrawRuntimeConformanceThresholds =
  Object.freeze({
    maxSlopeDifferencePercent: 5,
    maxInterceptDifferenceNativeUnits: 8,
    maxBoxOffsetDifferenceReferenceUnits: 4
  });

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireRecord(value: unknown, label: string): Record<string, unknown> {
  if (!isRecord(value)) throw new Error(label + " must be a JSON object.");
  return value;
}

function requireString(value: unknown, label: string, pattern?: RegExp): string {
  if (typeof value !== "string" || value.trim().length === 0 || (pattern && !pattern.test(value))) {
    throw new Error(label + " is invalid.");
  }
  return value;
}

function requireFinite(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(label + " must be a finite number.");
  }
  return value;
}

function requirePositiveInteger(value: unknown, label: string): number {
  if (!Number.isSafeInteger(value) || (value as number) <= 0 || (value as number) > 32768) {
    throw new Error(label + " must be a positive integer no larger than 32768.");
  }
  return value as number;
}

function parseCalibration(value: unknown, label: string): CalibrationSnapshot {
  const root = requireRecord(value, label);
  if (root.schemaVersion !== 1) throw new Error(label + " schemaVersion must be 1.");
  const calibrationId = requireString(root.calibrationId, label + ".calibrationId", /^textdraw-geometry-[a-f0-9]{12}$/);
  const evidenceReportSha256 = requireString(root.evidenceReportSha256, label + ".evidenceReportSha256", /^[a-f0-9]{64}$/);
  const measurementSetSha256 = requireString(root.measurementSetSha256, label + ".measurementSetSha256", /^[a-f0-9]{64}$/);

  const targetInput = requireRecord(root.target, label + ".target");
  const runtime = targetInput.runtime;
  if (runtime !== "samp" && runtime !== "open.mp") throw new Error(label + ".target.runtime is invalid.");
  const buildTarget = targetInput.buildTarget;
  if (
    (runtime === "samp" && buildTarget !== "samp-compat") ||
    (runtime === "open.mp" && buildTarget !== "open.mp")
  ) {
    throw new Error(label + " runtime and buildTarget do not match.");
  }
  const target = {
    runtime,
    runtimeVersion: requireString(targetInput.runtimeVersion, label + ".target.runtimeVersion"),
    serverBuild: requireString(targetInput.serverBuild, label + ".target.serverBuild"),
    clientVersion: requireString(targetInput.clientVersion, label + ".target.clientVersion"),
    clientPlatform: requireString(targetInput.clientPlatform, label + ".target.clientPlatform"),
    buildTarget,
    sourceSha256: requireString(targetInput.sourceSha256, label + ".target.sourceSha256", /^[a-f0-9]{64}$/)
  };

  const measurementInput = requireRecord(root.measurement, label + ".measurement");
  const viewportInput = requireRecord(measurementInput.gameViewportPx, label + ".measurement.gameViewportPx");
  const viewport = {
    left: requireFinite(viewportInput.left, label + ".measurement.gameViewportPx.left"),
    top: requireFinite(viewportInput.top, label + ".measurement.gameViewportPx.top"),
    width: requireFinite(viewportInput.width, label + ".measurement.gameViewportPx.width"),
    height: requireFinite(viewportInput.height, label + ".measurement.gameViewportPx.height")
  };
  if (viewport.left < 0 || viewport.top < 0 || viewport.width <= 0 || viewport.height <= 0) {
    throw new Error(label + ".measurement.gameViewportPx has invalid bounds.");
  }
  const measurement = {
    screenshotWidth: requirePositiveInteger(measurementInput.screenshotWidth, label + ".measurement.screenshotWidth"),
    screenshotHeight: requirePositiveInteger(measurementInput.screenshotHeight, label + ".measurement.screenshotHeight"),
    gameViewportPx: viewport
  };
  if (
    viewport.left + viewport.width > measurement.screenshotWidth + 0.001 ||
    viewport.top + viewport.height > measurement.screenshotHeight + 0.001
  ) {
    throw new Error(label + ".measurement.gameViewportPx extends outside the screenshot.");
  }

  const modelInput = requireRecord(root.models, label + ".models");
  const models = {} as CalibrationSnapshot["models"];
  for (const name of MODEL_NAMES) {
    const fit = requireRecord(modelInput[name], label + ".models." + name);
    const slope = requireFinite(fit.slope, label + ".models." + name + ".slope");
    if (slope <= 0) throw new Error(label + ".models." + name + ".slope must be positive.");
    models[name] = {
      slope,
      intercept: requireFinite(fit.intercept, label + ".models." + name + ".intercept"),
      passesThresholds: fit.passesThresholds === true
    };
  }

  const offsetInput = requireRecord(root.boxOriginOffsetsByAlignment, label + ".boxOriginOffsetsByAlignment");
  const offsets = {} as CalibrationSnapshot["boxOriginOffsetsByAlignment"];
  for (const alignment of ALIGNMENTS) {
    const offset = requireRecord(offsetInput[alignment], label + ".boxOriginOffsetsByAlignment." + alignment);
    offsets[alignment] = {
      xReferenceUnits: requireFinite(offset.xReferenceUnits, label + "." + alignment + ".xReferenceUnits"),
      yReferenceUnits: requireFinite(offset.yReferenceUnits, label + "." + alignment + ".yReferenceUnits")
    };
  }

  const assessmentInput = requireRecord(root.assessment, label + ".assessment");
  if (assessmentInput.status !== "candidate" && assessmentInput.status !== "diagnostic-only") {
    throw new Error(label + ".assessment.status is invalid.");
  }
  if (assessmentInput.requiresIndependentReview !== true || assessmentInput.productionEnabled !== false) {
    throw new Error(label + " must remain review-gated and production-disabled.");
  }
  if (!Array.isArray(assessmentInput.blockers) ||
      !assessmentInput.blockers.every((item) => typeof item === "string")) {
    throw new Error(label + ".assessment.blockers must be an array of strings.");
  }

  return {
    schemaVersion: 1,
    calibrationId,
    evidenceReportSha256,
    measurementSetSha256,
    target,
    measurement,
    models,
    boxOriginOffsetsByAlignment: offsets,
    assessment: {
      status: assessmentInput.status,
      visualReviewPassed: assessmentInput.visualReviewPassed === true,
      fitQualityPassed: assessmentInput.fitQualityPassed === true,
      blockers: assessmentInput.blockers as string[],
      requiresIndependentReview: true,
      productionEnabled: false
    }
  };
}

function approximatelyEqual(left: number, right: number): boolean {
  return Math.abs(left - right) <= 0.001;
}

function compareSlope(left: number, right: number): number {
  return Math.abs(left - right) / Math.max(Math.abs(left), Math.abs(right)) * 100;
}

/**
 * Compare two independently measured runtime profiles. This is a compatibility
 * diagnostic, not a merged profile, resolver, approval, or production switch.
 */
export function compareTextDrawRuntimeConformance(
  sampInput: unknown,
  openMpInput: unknown
): TextDrawRuntimeConformanceResult {
  const samp = parseCalibration(sampInput, "SA-MP calibration");
  const openMp = parseCalibration(openMpInput, "open.mp calibration");
  if (samp.target.runtime !== "samp" || openMp.target.runtime !== "open.mp") {
    throw new Error("Expected a SA-MP calibration followed by an open.mp calibration.");
  }

  const blockers: string[] = [];
  if (samp.evidenceReportSha256 === openMp.evidenceReportSha256) {
    blockers.push("The two runtimes must use distinct evidence reports.");
  }
  if (samp.measurementSetSha256 === openMp.measurementSetSha256) {
    blockers.push("The two runtimes must use distinct measurement sets.");
  }
  if (samp.target.sourceSha256 !== openMp.target.sourceSha256) {
    blockers.push("The probe source SHA-256 must match across runtime builds.");
  }
  if (samp.target.clientVersion !== openMp.target.clientVersion) {
    blockers.push("Client versions must match before runtime geometry can be compared.");
  }
  if (samp.target.clientPlatform !== openMp.target.clientPlatform) {
    blockers.push("Client platforms must match before runtime geometry can be compared.");
  }
  if (
    samp.measurement.screenshotWidth !== openMp.measurement.screenshotWidth ||
    samp.measurement.screenshotHeight !== openMp.measurement.screenshotHeight
  ) {
    blockers.push("Screenshot dimensions must match across both calibration sets.");
  }
  const viewportKeys = ["left", "top", "width", "height"] as const;
  if (viewportKeys.some((key) =>
    !approximatelyEqual(samp.measurement.gameViewportPx[key], openMp.measurement.gameViewportPx[key])
  )) {
    blockers.push("Game viewport rectangles must match across both calibration sets.");
  }

  for (const [label, calibration] of [["SA-MP", samp], ["open.mp", openMp]] as const) {
    if (
      calibration.assessment.status !== "candidate" ||
      !calibration.assessment.visualReviewPassed ||
      !calibration.assessment.fitQualityPassed ||
      MODEL_NAMES.some((name) => !calibration.models[name].passesThresholds)
    ) {
      blockers.push(label + " calibration is not a fully reviewed candidate.");
      for (const item of calibration.assessment.blockers) {
        blockers.push(label + ": " + item);
      }
    }
  }

  const modelComparisons = {} as TextDrawRuntimeConformanceResult["modelComparisons"];
  for (const name of MODEL_NAMES) {
    const sampFit = samp.models[name];
    const openMpFit = openMp.models[name];
    const slopeDifferencePercent = compareSlope(sampFit.slope, openMpFit.slope);
    const interceptDifferenceNativeUnits = Math.abs(sampFit.intercept - openMpFit.intercept);
    const passesThresholds =
      sampFit.passesThresholds &&
      openMpFit.passesThresholds &&
      slopeDifferencePercent <= DEFAULT_TEXTDRAW_RUNTIME_CONFORMANCE_THRESHOLDS.maxSlopeDifferencePercent &&
      interceptDifferenceNativeUnits <= DEFAULT_TEXTDRAW_RUNTIME_CONFORMANCE_THRESHOLDS.maxInterceptDifferenceNativeUnits;
    modelComparisons[name] = {
      sampSlope: sampFit.slope,
      openMpSlope: openMpFit.slope,
      slopeDifferencePercent,
      sampIntercept: sampFit.intercept,
      openMpIntercept: openMpFit.intercept,
      interceptDifferenceNativeUnits,
      passesThresholds
    };
  }

  const boxOffsetComparisons = {} as TextDrawRuntimeConformanceResult["boxOffsetComparisons"];
  for (const alignment of ALIGNMENTS) {
    const sampOffset = samp.boxOriginOffsetsByAlignment[alignment];
    const openMpOffset = openMp.boxOriginOffsetsByAlignment[alignment];
    const xDifferenceReferenceUnits = Math.abs(sampOffset.xReferenceUnits - openMpOffset.xReferenceUnits);
    const yDifferenceReferenceUnits = Math.abs(sampOffset.yReferenceUnits - openMpOffset.yReferenceUnits);
    boxOffsetComparisons[alignment] = {
      xDifferenceReferenceUnits,
      yDifferenceReferenceUnits,
      passesThresholds:
        xDifferenceReferenceUnits <= DEFAULT_TEXTDRAW_RUNTIME_CONFORMANCE_THRESHOLDS.maxBoxOffsetDifferenceReferenceUnits &&
        yDifferenceReferenceUnits <= DEFAULT_TEXTDRAW_RUNTIME_CONFORMANCE_THRESHOLDS.maxBoxOffsetDifferenceReferenceUnits
    };
  }

  if (blockers.length === 0) {
    for (const [name, comparison] of Object.entries(modelComparisons)) {
      if (!comparison.passesThresholds) {
        blockers.push(name + " transform differs beyond the configured cross-runtime tolerance.");
      }
    }
    for (const [alignment, comparison] of Object.entries(boxOffsetComparisons)) {
      if (!comparison.passesThresholds) {
        blockers.push(alignment + " box-origin offset differs beyond the configured cross-runtime tolerance.");
      }
    }
  }

  const blocked = blockers.some((item) =>
    item.includes("must use distinct") ||
    item.includes("must match") ||
    item.includes("must be") ||
    item.includes("not a fully reviewed candidate") ||
    item.includes("must match before") ||
    item.includes("rectangles must match")
  );
  const comparisonsPass =
    Object.values(modelComparisons).every((item) => item.passesThresholds) &&
    Object.values(boxOffsetComparisons).every((item) => item.passesThresholds);
  const status = blockers.length === 0
    ? "comparable"
    : blocked
      ? "blocked"
      : "divergent";

  return Object.freeze({
    schemaVersion: 1,
    comparisonId: "textdraw-runtime-conformance-" +
      samp.calibrationId.slice(-12) + "-" + openMp.calibrationId.slice(-12),
    calibrations: Object.freeze({
      samp: Object.freeze({
        calibrationId: samp.calibrationId,
        evidenceReportSha256: samp.evidenceReportSha256,
        measurementSetSha256: samp.measurementSetSha256,
        runtimeVersion: samp.target.runtimeVersion,
        serverBuild: samp.target.serverBuild
      }),
      openMp: Object.freeze({
        calibrationId: openMp.calibrationId,
        evidenceReportSha256: openMp.evidenceReportSha256,
        measurementSetSha256: openMp.measurementSetSha256,
        runtimeVersion: openMp.target.runtimeVersion,
        serverBuild: openMp.target.serverBuild
      })
    }),
    sharedClientContext: Object.freeze({
      clientVersion: samp.target.clientVersion,
      clientPlatform: samp.target.clientPlatform,
      screenshotWidth: samp.measurement.screenshotWidth,
      screenshotHeight: samp.measurement.screenshotHeight,
      gameViewportPx: Object.freeze({ ...samp.measurement.gameViewportPx })
    }),
    modelComparisons: Object.freeze(modelComparisons),
    boxOffsetComparisons: Object.freeze(boxOffsetComparisons),
    assessment: Object.freeze({
      status,
      thresholds: DEFAULT_TEXTDRAW_RUNTIME_CONFORMANCE_THRESHOLDS,
      blockers: Object.freeze(blockers),
      requiresIndependentReview: true as const,
      productionEnabled: false as const
    })
  });
}
