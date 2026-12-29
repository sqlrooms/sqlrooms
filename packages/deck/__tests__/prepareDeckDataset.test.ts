import {
  Binary,
  Field,
  FixedSizeList,
  Float64,
  Schema,
  Table,
  vectorFromArray,
} from 'apache-arrow';
import {prepareDeckDataset} from '../src/prepare/prepareDeckDataset';

function createNativeGeoArrowPointTable() {
  const pointField = new Field(
    'geom',
    new FixedSizeList(2, new Field('xy', new Float64())),
    true,
    new Map([['ARROW:extension:name', 'geoarrow.point']]),
  );
  const valueField = new Field('magnitude', new Float64());
  const schema = new Schema([pointField, valueField]);

  return new Table(schema, {
    geom: vectorFromArray(
      [
        [7.4386, 46.9511],
        [8.5417, 47.3769],
      ],
      pointField.type,
    ),
    magnitude: vectorFromArray([3.2, 4.4]),
  });
}

describe('prepareDeckDataset', () => {
  it('detects native GeoArrow geometry and exposes both layer and binary data', () => {
    const table = createNativeGeoArrowPointTable();
    const prepared = prepareDeckDataset({
      datasetId: 'cities',
      table,
    });

    const resolved = prepared.resolveGeometry();
    expect(resolved.columnName).toBe('geom');
    expect(resolved.encoding).toBe('geoarrow.point');
    expect(resolved.nativeGeoArrow).toBe(true);

    const geoArrowLayerData = prepared.getGeoArrowLayerData();
    expect(geoArrowLayerData.source).toBe('native');
    expect(geoArrowLayerData.table).toBe(table);
    expect(geoArrowLayerData.geometryColumn).toBeDefined();
    expect(JSON.stringify(geoArrowLayerData.geometryColumn)).toBe(
      JSON.stringify(table.getChild('geom')),
    );
    expect(prepared.getGeoJsonBinaryData()).toBeTruthy();
  });

  it('promotes WKT points for GeoArrow point layers and caches the result', () => {
    const table = new Table({
      geom: vectorFromArray([
        'POINT (7.4386 46.9511)',
        'POINT (8.5417 47.3769)',
      ]),
      magnitude: vectorFromArray([3.2, 4.4]),
    });

    const prepared = prepareDeckDataset({
      datasetId: 'earthquakes',
      table,
    });

    const promoted = prepared.getGeoArrowLayerData();
    expect(promoted.source).toBe('promoted');
    expect(promoted.encoding).toBe('geoarrow.point');
    expect(promoted.geometryColumn).toBeDefined();
    expect(JSON.stringify(promoted.geometryColumn)).toBe(
      JSON.stringify(promoted.table.getChild('geom')),
    );
    expect(prepared.getGeoArrowLayerData()).toBe(promoted);
    expect(prepared.getGeoJsonBinaryData()).toBe(
      prepared.getGeoJsonBinaryData(),
    );
  });

  it('can promote an empty WKT table for point layers', () => {
    const table = new Table({
      geom: vectorFromArray<string>([]),
      magnitude: vectorFromArray<number>([]),
    });

    const prepared = prepareDeckDataset({
      datasetId: 'earthquakes',
      table,
    });

    const promoted = prepared.getGeoArrowLayerData();
    expect(promoted.source).toBe('promoted');
    expect(promoted.encoding).toBe('geoarrow.point');
    expect(promoted.table.numRows).toBe(0);
  });

  it('requires an explicit geometry choice when multiple geometry-like columns exist', () => {
    const table = new Table({
      geom: vectorFromArray(['POINT (7.4386 46.9511)']),
      geometry: vectorFromArray(['POINT (8.5417 47.3769)']),
      name: vectorFromArray(['airport']),
    });

    expect(() =>
      prepareDeckDataset({
        datasetId: 'airports',
        table,
      }).resolveGeometry(),
    ).toThrow('Could not detect a geometry column.');

    const prepared = prepareDeckDataset({
      datasetId: 'airports',
      table,
      geometryColumn: 'geometry',
    });

    expect(prepared.resolveGeometry().columnName).toBe('geometry');
  });

  it('decodes WKB GeometryCollection rows while preserving source row ids and properties (#1089)', () => {
    // GEOMETRYCOLLECTION (POINT (1 2), LINESTRING (1 2, 3 4))
    const collectionHex =
      '0107000000020000000101000000000000000000f03f0000000000000040010200000002000000000000000000f03f000000000000004000000000000008400000000000001040';
    // POINT (5 6)
    const pointHex = '010100000000000000000014400000000000001840';
    const table = new Table({
      geometry: vectorFromArray(
        [
          new Uint8Array(Buffer.from(collectionHex, 'hex')),
          new Uint8Array(Buffer.from(pointHex, 'hex')),
        ],
        new Binary(),
      ),
      id: vectorFromArray(['mixed-row', 'point-row']),
    });

    const data = prepareDeckDataset({
      datasetId: 'mixed-wkb',
      table,
      geometryColumn: 'geometry',
      geometryEncodingHint: 'wkb',
    }).getGeoJsonBinaryData() as {
      points: {
        positions: {value: Float32Array};
        globalFeatureIds: {value: Uint32Array};
        featureIds: {value: Uint32Array};
        properties: Array<{id: string}>;
      };
      lines: {
        positions: {value: Float32Array};
        globalFeatureIds: {value: Uint32Array};
        featureIds: {value: Uint32Array};
        properties: Array<{id: string}>;
      };
    };

    expect(Array.from(data.points.positions.value)).toEqual([1, 2, 5, 6]);
    expect(Array.from(data.points.globalFeatureIds.value)).toEqual([0, 1]);
    expect(Array.from(data.points.featureIds.value)).toEqual([0, 1]);
    expect(data.points.properties).toEqual([
      {id: 'mixed-row'},
      {id: 'point-row'},
    ]);

    expect(Array.from(data.lines.positions.value)).toEqual([1, 2, 3, 4]);
    expect(Array.from(data.lines.globalFeatureIds.value)).toEqual([0, 0]);
    expect(Array.from(data.lines.featureIds.value)).toEqual([0, 0]);
    expect(data.lines.properties).toEqual([{id: 'mixed-row'}]);
  });

  it('safely skips truncated WKB GeometryCollection rows without throwing', () => {
    const truncated = new Uint8Array(Buffer.from('010700000002000000', 'hex'));
    const table = new Table({
      geometry: vectorFromArray([truncated], new Binary()),
    });

    const data = prepareDeckDataset({
      datasetId: 'truncated-wkb',
      table,
      geometryColumn: 'geometry',
      geometryEncodingHint: 'wkb',
    }).getGeoJsonBinaryData() as {
      points: {positions: {value: Float32Array}};
      lines: {positions: {value: Float32Array}};
    };

    expect(data.points.positions.value.length).toBe(0);
    expect(data.lines.positions.value.length).toBe(0);
  });

  it('widens globalFeatureIds to Uint32Array when source row indices exceed Uint16 range', () => {
    const pointHex = '0101000000000000000000f03f0000000000000040';
    const collectionHeader = Buffer.from('010700000001000000', 'hex');
    const pointBytes = Buffer.from(pointHex, 'hex');
    const collectionBytes = new Uint8Array(
      Buffer.concat([collectionHeader, pointBytes]),
    );
    const values: Array<Uint8Array | null> = new Array(65536).fill(null);
    values.push(collectionBytes);
    const table = new Table({
      geometry: vectorFromArray(values, new Binary()),
    });

    const data = prepareDeckDataset({
      datasetId: 'wide-ids',
      table,
      geometryColumn: 'geometry',
      geometryEncodingHint: 'wkb',
    }).getGeoJsonBinaryData() as {
      points: {globalFeatureIds: {value: Uint32Array}};
    };

    expect(data.points.globalFeatureIds.value).toBeInstanceOf(Uint32Array);
    expect(Array.from(data.points.globalFeatureIds.value)).toEqual([65536]);
  });

  it('preserves Z coordinates inside WKB GeometryCollection Z members', () => {
    // GEOMETRYCOLLECTION Z (POINT Z (1 2 9))
    const header = Buffer.from('01ef03000001000000', 'hex'); // 1007 LE, count=1
    const ptZ = Buffer.alloc(29);
    ptZ.writeUInt8(1, 0);
    ptZ.writeUInt32LE(1001, 1); // POINT Z
    ptZ.writeDoubleLE(1, 5);
    ptZ.writeDoubleLE(2, 13);
    ptZ.writeDoubleLE(9, 21);
    const table = new Table({
      geometry: vectorFromArray(
        [new Uint8Array(Buffer.concat([header, ptZ]))],
        new Binary(),
      ),
    });

    const data = prepareDeckDataset({
      datasetId: 'gc-z',
      table,
      geometryColumn: 'geometry',
      geometryEncodingHint: 'wkb',
    }).getGeoJsonBinaryData() as {
      points: {positions: {value: Float32Array; size: number}};
    };

    expect(data.points.positions.size).toBe(3);
    expect(Array.from(data.points.positions.value)).toEqual([1, 2, 9]);
  });

  it('remaps globalFeatureIds to source row indices when null rows precede features', () => {
    const pointBytes = Buffer.alloc(21);
    pointBytes.writeUInt8(1, 0);
    pointBytes.writeUInt32LE(1, 1); // POINT
    pointBytes.writeDoubleLE(1, 5);
    pointBytes.writeDoubleLE(2, 13);
    const table = new Table({
      geometry: vectorFromArray(
        [null, new Uint8Array(pointBytes)],
        new Binary(),
      ),
    });

    const data = prepareDeckDataset({
      datasetId: 'null-prefix',
      table,
      geometryColumn: 'geometry',
      geometryEncodingHint: 'wkb',
    }).getGeoJsonBinaryData() as {
      points: {globalFeatureIds: {value: Uint32Array}};
    };

    expect(Array.from(data.points.globalFeatureIds.value)).toEqual([1]);
  });

  it('keeps close WKB vertices distinct with float64 positions (#1090)', () => {
    // LINESTRING (150.000001 46, 150.000002 46)
    const lineHex =
      '010200000002000000f4de180200c062400000000000004740e8bd310400c062400000000000004740';
    const prepared = prepareDeckDataset({
      datasetId: 'close-vertices',
      table: new Table({
        geometry: vectorFromArray(
          [new Uint8Array(Buffer.from(lineHex, 'hex'))],
          new Binary(),
        ),
      }),
      geometryColumn: 'geometry',
      geometryEncodingHint: 'wkb',
    });
    type LineData = {lines: {positions: {value: Float32Array | Float64Array}}};

    const float32 = prepared.getGeoJsonBinaryData() as LineData;
    const float64 = prepared.getGeoJsonBinaryData(undefined, {
      positionPrecision: 'float64',
    }) as LineData;

    expect(float32.lines.positions.value).toBeInstanceOf(Float32Array);
    const positions = float64.lines.positions.value;
    expect(positions).toBeInstanceOf(Float64Array);
    expect(positions[0]).toBeCloseTo(150.000001, 10);
    expect(positions[2]).toBeCloseTo(150.000002, 10);

    expect(prepared.getGeoJsonBinaryData()).toBe(float32);
    expect(
      prepared.getGeoJsonBinaryData(undefined, {positionPrecision: 'float64'}),
    ).toBe(float64);
  });

  it.each(['float32', 'float64'] as const)(
    'fixes ring winding and triangulates polygons with %s positions',
    (positionPrecision) => {
      const data = prepareDeckDataset({
        datasetId: 'clockwise-polygon',
        table: new Table({
          geom: vectorFromArray(['POLYGON ((0 0, 0 1, 1 1, 1 0, 0 0))']),
        }),
      }).getGeoJsonBinaryData(undefined, {positionPrecision}) as {
        polygons: {
          positions: {value: Float32Array | Float64Array};
          triangles: {value: Uint32Array};
        };
      };

      expect(Array.from(data.polygons.positions.value)).toEqual([
        0, 0, 1, 0, 1, 1, 0, 1, 0, 0,
      ]);
      expect(data.polygons.triangles.value).toHaveLength(6);
    },
  );

  it('supports float64 positions for native GeoArrow geometry', () => {
    const data = prepareDeckDataset({
      datasetId: 'cities',
      table: createNativeGeoArrowPointTable(),
    }).getGeoJsonBinaryData(undefined, {positionPrecision: 'float64'}) as {
      points: {positions: {value: Float64Array}};
    };

    expect(Array.from(data.points.positions.value)).toEqual([
      7.4386, 46.9511, 8.5417, 47.3769,
    ]);
  });
});
