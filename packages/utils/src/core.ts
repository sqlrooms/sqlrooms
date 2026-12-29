/**
 * React-free entry point: `@sqlrooms/utils/core`.
 *
 * Everything the package root exports except the React renderers
 * (`renderComponentToString`, `renderComponentToDomElement`), for hosts that
 * do not render React (Vue apps, workers, Node tools). The root keeps
 * re-exporting all of it, so React apps need no change.
 *
 * Modules reachable from this entry must not import `react` or `react-dom`;
 * `pnpm check:core-entries` bundles it and fails if they do.
 *
 * @packageDocumentation
 */

export {opacifyHex, hslToHex, getCssColor, getMonospaceFont} from './color';

export {formatCount, formatCount4, formatCountShort, shorten} from './format';

export {
  NUMBER_FORMAT,
  formatNumber,
  formatDateTime,
  formatDateTimeSimple,
  formatDate,
  formatTimeOfDay,
  formatTimeRelative,
  formatTimestampForFilename,
  formatShortDuration,
} from './time';
export {getErrorMessageForDisplay} from './errors';

export {isMacOS} from './browser';

export {genRandomStr} from './random';

export {formatBytes, camelCaseToTitle, capitalize, truncate} from './str';

export {
  postData,
  downloadFile,
  downloadFileWithMetadata,
  isDownloadFileError,
  uploadFile,
  type DownloadFileError,
  type DownloadFileOptions,
  type DownloadFileResult,
  type ProgressInfo,
} from './xhr';

export {
  splitFilePath,
  convertToValidColumnOrTableName,
  convertToUniqueColumnOrTableName,
  generateUniqueName,
  generateUniquePath,
  convertToUniqueS3ObjectName,
  convertToUniqueS3FolderPath,
} from './filepaths';

export {safeJsonParse} from './json';
export {memoizeOnce} from './memoization';
export {
  isNegativeDecimal,
  negateDecimal,
  toDecimalString,
  toDecimalNumber,
  fromDecimalString,
} from './decimal';
