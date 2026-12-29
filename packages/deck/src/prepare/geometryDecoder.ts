import type * as arrow from 'apache-arrow';
import type {
  GeoJsonBinaryOptions,
  PreparedGeoArrowLayerData,
  ResolvedGeometryEncoding,
} from './types';

export type GeometryDecoder = {
  supportsGeoArrowPromotion: (
    layerType: string,
    encoding: ResolvedGeometryEncoding,
    table: arrow.Table,
    columnName: string,
  ) => boolean;
  toGeoArrowLike: (
    table: arrow.Table,
    columnName: string,
    encoding: ResolvedGeometryEncoding,
  ) => PreparedGeoArrowLayerData;
  toGeoJsonBinary: (
    table: arrow.Table,
    columnName: string,
    encoding: ResolvedGeometryEncoding,
    options?: GeoJsonBinaryOptions,
  ) => unknown;
};
