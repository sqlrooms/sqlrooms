import type * as arrow from 'apache-arrow';

export type GeometryEncodingHint = 'geoarrow' | 'wkb' | 'wkt';

export type ResolvedGeometryEncoding =
  | 'geoarrow.point'
  | 'geoarrow.multipoint'
  | 'geoarrow.linestring'
  | 'geoarrow.multilinestring'
  | 'geoarrow.polygon'
  | 'geoarrow.multipolygon'
  | 'geoarrow.wkb'
  | 'geoarrow.wkt'
  | 'wkb'
  | 'wkt'
  | 'unknown';

export type ResolvedGeometryColumn = {
  columnName: string;
  vector: arrow.Vector;
  encoding: ResolvedGeometryEncoding;
  nativeGeoArrow: boolean;
};

export type PreparedGeoArrowLayerData = {
  // NOTE: This `Table` + `Vector` payload shape was used by the old
  // `@geoarrow/deck.gl-layers@0.3.x`. The current `@geoarrow/deck.gl-geoarrow@0.4.x`
  // prefers RecordBatch inputs, but our custom layer wrappers still consume
  // Table/Vector and chunk internally.
  table: arrow.Table;
  geometryColumnName: string;
  geometryColumn: arrow.Vector;
  encoding: ResolvedGeometryEncoding;
  source: 'native' | 'promoted';
};

/** Options for `PreparedDeckDataset.getGeoJsonBinaryData`. */
export type GeoJsonBinaryOptions = {
  /**
   * Precision of the position buffers. `float32` (default) uses half the memory
   * but rounds longitudes to steps of up to 1.7 m; use `float64` for data viewed
   * at high zoom.
   */
  positionPrecision?: 'float32' | 'float64';
};

export type PreparedDeckDataset = {
  datasetId: string;
  table: arrow.Table;
  /** Dataset-level geometry column used when preparing this payload. */
  datasetGeometryColumn?: string;
  /** Dataset-level encoding hint used when preparing this payload. */
  datasetGeometryEncodingHint?: GeometryEncodingHint;
  resolveGeometry: (geometryColumn?: string) => ResolvedGeometryColumn;
  getGeoArrowLayerData: (geometryColumn?: string) => PreparedGeoArrowLayerData;
  getGeoJsonBinaryData: (
    geometryColumn?: string,
    options?: GeoJsonBinaryOptions,
  ) => unknown;
};
