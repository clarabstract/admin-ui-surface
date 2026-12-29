// The page's files, checked and copied once. A request only ever looks a path
// up among them.
import { createHash } from 'node:crypto';
import { PAGE_FILE_LIMIT } from './page-file-limit.ts';
import { FILES_PREFIX } from './paths.ts';
import type { AdminUiProblem, PageFile, PageFiles } from './types.ts';

/** Names joined by `/`, none starting with a `.`, the last with a `.` in it. */
const FILE_PATH = /^(?:[A-Za-z0-9_-][A-Za-z0-9._-]*\/)*[A-Za-z0-9_-][A-Za-z0-9_-]*\.[A-Za-z0-9._-]*$/;
const PRINTABLE_ASCII = /^[ -~]+$/;
const TAKEN: ReadonlySet<string> = new Set(['sign-in.json', 'description.json']);
const PAGE = 'index.html';
/** Files below it have names that change with what is in them. */
const KEPT = 'assets/';
/** The most bytes the page itself may have, since it is sent whatever the limit. */
const MAX_PAGE_BYTES = 2048;
/** The most bytes all the files may have, so that a browser with none can load the page twice in a window. */
const MAX_FILES_BYTES = PAGE_FILE_LIMIT.bytes / 2;

export function pageFileProblems(files: PageFiles): AdminUiProblem[] {
  const given = Object.entries(files ?? {});
  const problem = (path: string, what: string): AdminUiProblem => ({ check: 'page_file_invalid', object: path, message: `The page file ${JSON.stringify(path)} ${what}.` });
  const problems = given.flatMap(([path, file]) => [
    ...(FILE_PATH.test(path) ? [] : [problem(path, 'has a path that is not names of ASCII letters, digits, ".", "_" and "-" joined by "/", with a "." in the last and none at the start of one')]),
    ...(TAKEN.has(path) ? [problem(path, 'has a path that the admin UI answers itself')] : []),
    ...(typeof file?.contentType === 'string' && PRINTABLE_ASCII.test(file.contentType) ? [] : [problem(path, 'has a contentType that is empty or not printable ASCII')]),
  ]);
  if (!given.some(([path]) => path === PAGE)) problems.unshift(problem(PAGE, 'is missing: it is the page'));
  const sizes = given.map(([, file]) => Buffer.byteLength(file?.body ?? ''));
  if (sizes.reduce((sum, size) => sum + size, 0) > MAX_FILES_BYTES) {
    problems.push({ check: 'page_files_too_large', object: 'files', message: `The page files are over ${MAX_FILES_BYTES} bytes together, so a browser couldn't load the page twice within the limit on page files.` });
  }
  if (given.some(([path], i) => path === PAGE && sizes[i]! > MAX_PAGE_BYTES)) {
    problems.push({ check: 'page_files_too_large', object: PAGE, message: `The page file "${PAGE}" is over ${MAX_PAGE_BYTES} bytes, so it is too large to be sent without a limit.` });
  }
  return problems;
}

/** One file as it is sent. */
export interface ServedFile {
  readonly body: Uint8Array;
  /** What a 200 and a 304 both say of it. */
  readonly headers: Readonly<Record<string, string>>;
  /** Null for a file that browsers keep without asking again. */
  readonly etag: string | null;
}

/** The files by their whole request path, copied, and the page itself. `policy` is the one sent with them. Only for files with no problem. */
export function servedFiles(files: PageFiles, policy: string): { readonly byPath: ReadonlyMap<string, ServedFile>; readonly page: ServedFile } {
  const copy = (path: string, { contentType, body: given }: PageFile): ServedFile => {
    const body = typeof given === 'string' ? Buffer.from(given, 'utf8') : Uint8Array.from(given);
    if (path.startsWith(KEPT)) return { body, headers: { 'content-type': contentType, 'cache-control': 'max-age=31536000, immutable' }, etag: null };
    // Neither header can hold a line break, so no two files run together.
    const etag = `"${createHash('sha256').update(`${contentType}\n${policy}\n`).update(body).digest('base64url')}"`;
    return { body, headers: { 'content-type': contentType, 'cache-control': 'no-cache', etag }, etag };
  };
  const byPath = new Map(Object.entries(files).map(([path, file]) => [FILES_PREFIX + path, copy(path, file)]));
  return { byPath, page: byPath.get(FILES_PREFIX + PAGE)! };
}
