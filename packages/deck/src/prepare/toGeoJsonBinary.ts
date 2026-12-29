import {geojsonToBinary} from '@loaders.gl/gis';
import type * as arrow from 'apache-arrow';
import type {Feature, Geometry} from 'geojson';
import type {GeoJsonBinaryOptions} from './types';

type BuildBinaryGeoJsonDataOptions = GeoJsonBinaryOptions & {
  table: arrow.Table;
  geometryColumnName: string;
  getGeometryAt: (rowIndex: number) => unknown;
};

type BinaryGeometryGroup = {
  globalFeatureIds?: {value: Uint16Array | Uint32Array};
};

type BinaryFeatureCollection = {
  points?: BinaryGeometryGroup;
  lines?: BinaryGeometryGroup;
  polygons?: BinaryGeometryGroup;
};

function flattenGeometry(geometry: Geometry, out: Geometry[]): void {
  if (geometry.type === 'GeometryCollection') {
    for (const member of geometry.geometries) {
      flattenGeometry(member, out);
    }
    return;
  }
  out.push(geometry);
}

function remapGlobalFeatureIds(
  group: BinaryGeometryGroup | undefined,
  featureRowIndices: readonly number[],
): void {
  const globalFeatureIds = group?.globalFeatureIds;
  const ids = globalFeatureIds?.value;
  if (!globalFeatureIds || !ids) return;
  const widened =
    ids instanceof Uint32Array ? ids : new Uint32Array(ids.length);
  for (let i = 0; i < ids.length; i++) {
    const mapped = featureRowIndices[ids[i]!];
    widened[i] = mapped !== undefined ? mapped : ids[i]!;
  }
  globalFeatureIds.value = widened;
}

export function buildBinaryGeoJsonData(
  options: BuildBinaryGeoJsonDataOptions,
): unknown {
  const {table, geometryColumnName, getGeometryAt, positionPrecision} = options;
  const propertyColumns = table.schema.fields
    .map((field) => field.name)
    .filter((fieldName) => fieldName !== geometryColumnName);

  const propertyVectors = propertyColumns.map((name) => table.getChild(name));

  const features: Feature<Geometry>[] = [];
  const featureRowIndices: number[] = [];
  let needsRemap = false;

  for (let rowIndex = 0; rowIndex < table.numRows; rowIndex++) {
    const geometry = getGeometryAt(rowIndex);
    if (!geometry) {
      continue;
    }

    const properties: Record<string, unknown> = {};
    for (let i = 0; i < propertyColumns.length; i++) {
      properties[propertyColumns[i]!] = propertyVectors[i]?.get(rowIndex);
    }

    const typedGeometry = geometry as Geometry;
    if (typedGeometry.type === 'GeometryCollection') {
      const members: Geometry[] = [];
      flattenGeometry(typedGeometry, members);
      for (const member of members) {
        if (features.length !== rowIndex) {
          needsRemap = true;
        }
        features.push({type: 'Feature', geometry: member, properties});
        featureRowIndices.push(rowIndex);
      }
      continue;
    }

    if (features.length !== rowIndex) {
      needsRemap = true;
    }
    features.push({type: 'Feature', geometry: typedGeometry, properties});
    featureRowIndices.push(rowIndex);
  }

  const binary = geojsonToBinary(features, {
    // passing options replaces the loaders.gl defaults, so repeat them here
    fixRingWinding: true,
    triangulate: true,
    PositionDataType:
      positionPrecision === 'float64' ? Float64Array : Float32Array,
  }) as BinaryFeatureCollection;
  if (needsRemap) {
    remapGlobalFeatureIds(binary.points, featureRowIndices);
    remapGlobalFeatureIds(binary.lines, featureRowIndices);
    remapGlobalFeatureIds(binary.polygons, featureRowIndices);
  }
  return binary;
}
