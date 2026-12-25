import {
  arrowTableToJson,
  getArrowColumnTypeCategory,
} from '@sqlrooms/duckdb-core';
import type {VBIQueryResult, VBISchema} from '@visactor/vbi';
import type {DataType} from '@visactor/vquery';
import * as arrow from 'apache-arrow';

export type VbiCellValue = string | number | boolean | null | undefined;

const SAFE_MIN_BIGINT = BigInt(Number.MIN_SAFE_INTEGER);
const SAFE_MAX_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);

/**
 * Type guard verifying whether an Arrow-like table exposes a real Apache Arrow
 * schema (`schema.fields`) and columnar accessor (`getChildAt` / `getChild`).
 */
export function hasArrowSchema(table: unknown): table is arrow.Table {
  if (!table || typeof table !== 'object') {
    return false;
  }
  const candidate = table as Partial<arrow.Table>;
  return (
    Boolean(candidate.schema) &&
    Array.isArray(candidate.schema?.fields) &&
    typeof candidate.getChildAt === 'function'
  );
}

/**
 * Maps an Apache Arrow `DataType` into a VBI / VQuery logical `DataType`,
 * reusing SQLRooms's `getArrowColumnTypeCategory` and unwrapping `Dictionary`
 * columns to their value type.
 */
export function mapArrowTypeToVbiType(type: arrow.DataType): DataType {
  const resolved = arrow.DataType.isDictionary(type) ? type.dictionary : type;
  const category = getArrowColumnTypeCategory(resolved);

  if (category === 'number') {
    return 'number';
  }
  if (category === 'datetime') {
    if (arrow.DataType.isDate(resolved)) {
      return 'date';
    }
    if (arrow.DataType.isTimestamp(resolved)) {
      return 'timestamp';
    }
    return 'datetime';
  }
  return 'string';
}

/**
 * Extracts a VBI schema (`{ name, type }[]`) directly from an Apache Arrow
 * `Table`'s schema metadata (`table.schema.fields`).
 */
export function extractSchemaFromArrowTable(table: arrow.Table): VBISchema {
  return table.schema.fields.map((field) => ({
    name: field.name,
    type: mapArrowTypeToVbiType(field.type),
  }));
}

/**
 * Decodes an Apache Arrow fixed-width signed `Decimal` (`Uint32Array` limbs or
 * `bigint`) using exact two's-complement arithmetic matching SQLRooms's
 * `typedRowAccessor` conversion.
 *
 * Returns an exact JS `number` when the unscaled integer fits losslessly in
 * IEEE-754 safe integer precision (`[MIN_SAFE_INTEGER, MAX_SAFE_INTEGER]`), or
 * an exact decimal string otherwise to prevent silent precision loss.
 */
export function arrowDecimalToVbiValue(
  value: Uint32Array | bigint,
  scale: number,
): number | string {
  let unscaled: bigint;
  if (typeof value === 'bigint') {
    unscaled = value;
  } else {
    let unsigned = 0n;
    for (let i = 0; i < value.length; i += 1) {
      unsigned |= BigInt(value[i]!) << BigInt(i * 32);
    }
    const bits = BigInt(value.length * 32);
    const signBit = 1n << (bits - 1n);
    unscaled = (unsigned & signBit) === 0n ? unsigned : unsigned - (1n << bits);
  }

  let decimalStr: string;
  if (scale < 0) {
    decimalStr = (unscaled * 10n ** BigInt(-scale)).toString();
  } else {
    const sign = unscaled < 0n ? '-' : '';
    const digits = (unscaled < 0n ? -unscaled : unscaled).toString();
    if (scale === 0) {
      decimalStr = `${sign}${digits}`;
    } else {
      const padded = digits.padStart(scale + 1, '0');
      decimalStr = `${sign}${padded.slice(0, -scale)}.${padded.slice(-scale)}`;
    }
  }

  if (unscaled >= SAFE_MIN_BIGINT && unscaled <= SAFE_MAX_BIGINT) {
    const num = Number(decimalStr);
    if (Number.isFinite(num)) {
      return num;
    }
  }
  return decimalStr;
}

function timestampBigIntToEpochMs(
  value: bigint,
  unit: arrow.TimeUnit,
): number | null {
  let ms: bigint;
  switch (unit) {
    case arrow.TimeUnit.SECOND:
      ms = value * 1000n;
      break;
    case arrow.TimeUnit.MILLISECOND:
      ms = value;
      break;
    case arrow.TimeUnit.MICROSECOND:
      ms = value / 1000n;
      break;
    case arrow.TimeUnit.NANOSECOND:
      ms = value / 1000000n;
      break;
    default:
      ms = value;
  }
  if (ms < SAFE_MIN_BIGINT || ms > SAFE_MAX_BIGINT) {
    return null;
  }
  return Number(ms);
}

function formatIsoDate(ms: number, dateUnit: arrow.DateUnit): string | null {
  const date = new Date(ms);
  if (!Number.isFinite(date.getTime())) {
    return null;
  }
  const iso = date.toISOString();
  if (dateUnit === arrow.DateUnit.DAY || iso.endsWith('T00:00:00.000Z')) {
    return iso.slice(0, 10);
  }
  return iso;
}

function formatIsoTimestamp(ms: number): string | null {
  const date = new Date(ms);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function normalizeUntypedCellValue(value: unknown): VbiCellValue {
  if (
    value === null ||
    value === undefined ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  ) {
    return value;
  }
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value.toISOString() : null;
  }
  if (typeof value === 'bigint') {
    return value >= SAFE_MIN_BIGINT && value <= SAFE_MAX_BIGINT
      ? Number(value)
      : value.toString();
  }
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value, (_key, nested) =>
        typeof nested === 'bigint' ? nested.toString() : nested,
      );
    } catch {
      return String(value);
    }
  }
  return String(value);
}

/**
 * Converts a single Apache Arrow cell value into a VBI-compatible scalar using
 * its Arrow `DataType` metadata (`Decimal`, `Int64`/`BigInt`, `DateDay`,
 * `DateMillisecond`, `Timestamp`, `Dictionary`, etc.).
 */
export function arrowCellToVbiValue(
  type: arrow.DataType,
  value: unknown,
): VbiCellValue {
  if (value === null || value === undefined) {
    return value;
  }
  if (arrow.DataType.isDictionary(type)) {
    return arrowCellToVbiValue(type.dictionary, value);
  }
  if (
    arrow.DataType.isDecimal(type) &&
    (typeof value === 'bigint' || value instanceof Uint32Array)
  ) {
    return arrowDecimalToVbiValue(value, type.scale);
  }
  if (arrow.DataType.isDate(type)) {
    if (typeof value === 'number' && Number.isFinite(value)) {
      return formatIsoDate(value, type.unit);
    }
    if (typeof value === 'bigint') {
      if (value >= SAFE_MIN_BIGINT && value <= SAFE_MAX_BIGINT) {
        return formatIsoDate(Number(value), type.unit);
      }
      return value.toString();
    }
    if (value instanceof Date) {
      return formatIsoDate(value.getTime(), type.unit);
    }
  }
  if (arrow.DataType.isTimestamp(type)) {
    if (typeof value === 'number' && Number.isFinite(value)) {
      return formatIsoTimestamp(value);
    }
    if (typeof value === 'bigint') {
      const ms = timestampBigIntToEpochMs(value, type.unit);
      return ms !== null ? formatIsoTimestamp(ms) : value.toString();
    }
    if (value instanceof Date) {
      return formatIsoTimestamp(value.getTime());
    }
  }
  return normalizeUntypedCellValue(value);
}

/**
 * Converts an Apache Arrow `Table` into a VBI dataset (`Record<string, VbiCellValue>[]`),
 * preserving `Decimal` scale/precision, `BigInt` safe-integer bounds, and
 * `Date`/`Timestamp` ISO strings. Falls back to SQLRooms's `arrowTableToJson`
 * for lightweight mock tables that do not expose `schema.fields`.
 */
export function arrowTableToVbiRows(
  table: arrow.Table,
): VBIQueryResult['dataset'] {
  if (!hasArrowSchema(table)) {
    return arrowTableToJson(table).map((row) =>
      Object.fromEntries(
        Object.entries(row).map(([key, value]) => [
          key,
          normalizeUntypedCellValue(value),
        ]),
      ),
    );
  }

  const fields = table.schema.fields;
  const columns = fields.map((field, index) => ({
    name: field.name,
    type: field.type,
    vector: table.getChildAt(index),
  }));

  const rows: VBIQueryResult['dataset'] = new Array(table.numRows);
  for (let rowIndex = 0; rowIndex < table.numRows; rowIndex += 1) {
    const row: Record<string, VbiCellValue> = {};
    for (let colIndex = 0; colIndex < columns.length; colIndex += 1) {
      const column = columns[colIndex]!;
      const rawValue = column.vector?.get(rowIndex);
      Object.defineProperty(row, column.name, {
        value: arrowCellToVbiValue(column.type, rawValue),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    rows[rowIndex] = row;
  }
  return rows;
}
