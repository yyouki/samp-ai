import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createGridMappingLayout,
  createLinearMappingLayout,
  resolveAnchorRelativePlacements,
  type MappingLayoutAnchor,
  type MappingLayoutItem
} from "../src/index.js";

const anchor: MappingLayoutAnchor = {
  anchorId: "hospital-origin",
  position: { x: 100, y: 200, z: 10 },
  headingDegrees: 0,
  interiorId: 2,
  virtualWorldId: 42
};

function items(count: number): MappingLayoutItem[] {
  return Array.from({ length: count }, (_, index) => ({
    objectId: "hospital-object-" + (index + 1),
    modelId: 19377
  }));
}

test("linear layout centers objects with even spacing on the local right axis", () => {
  const layout = createLinearMappingLayout(items(5), {
    axis: "right",
    spacing: 2
  });

  assert.deepEqual(
    layout.map((entry) => entry.offset),
    [
      { x: -4, y: 0, z: 0 },
      { x: -2, y: 0, z: 0 },
      { x: 0, y: 0, z: 0 },
      { x: 2, y: 0, z: 0 },
      { x: 4, y: 0, z: 0 }
    ]
  );
});

test("linear layout supports forward axis, origin offset, and an uncentered start", () => {
  const layout = createLinearMappingLayout(items(3), {
    axis: "forward",
    spacing: 3,
    centered: false,
    originOffset: { x: 1, y: 5, z: 2 }
  });

  assert.deepEqual(
    layout.map((entry) => entry.offset),
    [
      { x: 1, y: 5, z: 2 },
      { x: 1, y: 8, z: 2 },
      { x: 1, y: 11, z: 2 }
    ]
  );
});

test("grid layout creates a centered row-major grid in local right/forward axes", () => {
  const layout = createGridMappingLayout(items(6), {
    columns: 3,
    columnSpacing: 4,
    rowSpacing: 2
  });

  assert.deepEqual(
    layout.map((entry) => entry.offset),
    [
      { x: -4, y: -1, z: 0 },
      { x: 0, y: -1, z: 0 },
      { x: 4, y: -1, z: 0 },
      { x: -4, y: 1, z: 0 },
      { x: 0, y: 1, z: 0 },
      { x: 4, y: 1, z: 0 }
    ]
  );
});

test("grid layout preserves configured columns for a partially filled final row", () => {
  const layout = createGridMappingLayout(items(5), {
    columns: 3,
    columnSpacing: 2,
    rowSpacing: 2,
    centered: false
  });

  assert.deepEqual(
    layout.map((entry) => entry.offset),
    [
      { x: 0, y: 0, z: 0 },
      { x: 2, y: 0, z: 0 },
      { x: 4, y: 0, z: 0 },
      { x: 0, y: 2, z: 0 },
      { x: 2, y: 2, z: 0 }
    ]
  );
});

test("heading zero maps local forward to north and local right to east", () => {
  const layout = createLinearMappingLayout(items(1), {
    axis: "forward",
    spacing: 1,
    originOffset: { x: 3, y: 4, z: 5 }
  });
  const resolved = resolveAnchorRelativePlacements(anchor, layout);

  assert.deepEqual(resolved[0]?.position, { x: 103, y: 204, z: 15 });
  assert.equal(resolved[0]?.interiorId, 2);
  assert.equal(resolved[0]?.virtualWorldId, 42);
});

test("GTA heading 90 faces west and rotates local right toward north", () => {
  const layout = [
    {
      item: items(1)[0]!,
      offset: { x: 2, y: 5, z: 0 }
    }
  ];
  const resolved = resolveAnchorRelativePlacements({
    ...anchor,
    headingDegrees: 90
  }, layout);

  // GTA:SA uses counter-clockwise headings: 90 degrees is west.
  assert.deepEqual(resolved[0]?.position, { x: 95, y: 202, z: 10 });
});

test("GTA heading 270 faces east and rotates local right toward south", () => {
  const resolved = resolveAnchorRelativePlacements({
    ...anchor,
    headingDegrees: 270
  }, [{
    item: items(1)[0]!,
    offset: { x: 2, y: 5, z: 0 }
  }]);

  assert.deepEqual(resolved[0]?.position, { x: 105, y: 198, z: 10 });
});

test("heading values wrap and rotate the output Z angle with the anchor", () => {
  const resolved = resolveAnchorRelativePlacements({
    ...anchor,
    headingDegrees: 450
  }, [{
    item: { ...items(1)[0]!, rotationOffset: { x: -90, y: 360, z: 15 } },
    offset: { x: 0, y: 1, z: 0 }
  }]);

  assert.deepEqual(resolved[0]?.position, { x: 99, y: 200, z: 10 });
  assert.deepEqual(resolved[0]?.rotation, { x: 270, y: 0, z: 105 });
});

test("local offsets are snapped to the requested grid before anchor rotation", () => {
  const resolved = resolveAnchorRelativePlacements(anchor, [{
    item: items(1)[0]!,
    offset: { x: 1.24, y: 2.26, z: 0.24 }
  }], { gridSize: 0.5 });

  assert.deepEqual(resolved[0]?.position, { x: 101, y: 202.5, z: 10 });
});

test("coordinate and angle precision options are applied to the resolved output", () => {
  const resolved = resolveAnchorRelativePlacements(anchor, [{
    item: items(1)[0]!,
    offset: { x: 1.23456, y: 2.34567, z: 0.45678 },
  }], { coordinatePrecision: 2, anglePrecision: 1 });

  assert.deepEqual(resolved[0]?.position, { x: 101.23, y: 202.35, z: 10.46 });
  assert.deepEqual(resolved[0]?.rotation, { x: 0, y: 0, z: 0 });
});

test("resolved output uses the supplied local Euler rotation offsets", () => {
  const resolved = resolveAnchorRelativePlacements({
    ...anchor,
    headingDegrees: 350
  }, [{
    item: { ...items(1)[0]!, rotationOffset: { x: 5, y: 10, z: 20 } },
    offset: { x: 0, y: 0, z: 0 }
  }]);

  assert.deepEqual(resolved[0]?.rotation, { x: 5, y: 10, z: 10 });
});

test("layout rejects duplicate object IDs and invalid model IDs", () => {
  const duplicate = items(1);
  assert.throws(
    () => createLinearMappingLayout([duplicate[0]!, duplicate[0]!], {
      axis: "right",
      spacing: 1
    }),
    /objectId values must be unique/
  );
  assert.throws(
    () => createGridMappingLayout([{ objectId: "invalid-model", modelId: 0 }], {
      columns: 1,
      columnSpacing: 1,
      rowSpacing: 1
    }),
    /modelId must be an integer/
  );
});

test("layout rejects invalid counts, spacing, and grid options", () => {
  assert.throws(
    () => createLinearMappingLayout([], { axis: "right", spacing: 1 }),
    /between 1 and 1000/
  );
  assert.throws(
    () => createLinearMappingLayout(items(2), { axis: "right", spacing: 0 }),
    /spacing must be a finite number/
  );
  assert.throws(
    () => createGridMappingLayout(items(2), {
      columns: 3,
      columnSpacing: 1,
      rowSpacing: 1
    }),
    /columns must be an integer/
  );
  assert.throws(
    () => resolveAnchorRelativePlacements(anchor, [{
      item: items(1)[0]!,
      offset: { x: 0, y: Number.NaN, z: 0 }
    }]),
    /offset.y must be finite/
  );
});

test("layout rejects unsupported anchor context and world coordinates", () => {
  assert.throws(
    () => resolveAnchorRelativePlacements({
      ...anchor,
      virtualWorldId: -1
    }, [{
      item: items(1)[0]!,
      offset: { x: 0, y: 0, z: 0 }
    }]),
    /virtualWorldId must be a non-negative/
  );
  assert.throws(
    () => resolveAnchorRelativePlacements({
      ...anchor,
      position: { x: 100000, y: 0, z: 0 }
    }, [{
      item: items(1)[0]!,
      offset: { x: 1, y: 0, z: 0 }
    }]),
    /Resolved world coordinate x exceeds/
  );
});

test("layout rejects non-finite anchors, invalid precision, and too-small snap grids", () => {
  assert.throws(
    () => resolveAnchorRelativePlacements({
      ...anchor,
      headingDegrees: Number.POSITIVE_INFINITY
    }, [{
      item: items(1)[0]!,
      offset: { x: 0, y: 0, z: 0 }
    }]),
    /headingDegrees must be finite/
  );
  assert.throws(
    () => resolveAnchorRelativePlacements(anchor, [{
      item: items(1)[0]!,
      offset: { x: 0, y: 0, z: 0 }
    }], { coordinatePrecision: 7 }),
    /coordinatePrecision must be an integer/
  );
  assert.throws(
    () => resolveAnchorRelativePlacements(anchor, [{
      item: items(1)[0]!,
      offset: { x: 0, y: 0, z: 0 }
    }], { gridSize: 0.001 }),
    /gridSize must be at least 0.01/
  );
});
