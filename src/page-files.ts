// The page's files, checked and copied once. A request only ever looks a path
// up among them.
import { FILES_PREFIX } from './paths.ts';
import type { AdminUiProblem, PageFile, PageFiles } from './types.ts';

/** Names joined by `/`, none starting with a `.`, the last with a `.` in it. */
const FILE_PATH = /^(?:[A-Za-z0-9_-][A-Za-z0-9._-]*\/)*[A-Za-z0-9_-][A-Za-z0-9_-]*\.[A-Za-z0-9._-]*$/;
const PRINTABLE_ASCII = /^[ -~]+$/;
const TAKEN: ReadonlySet<string> = new Set(['sign-in.json', 'description.json']);
const PAGE = 'index.html';
/** Files below it have names that change with what is in them. */
const KEPT = 'assets/';

export function pageFileProblems(files: PageFiles): AdminUiProblem[] {
  const given = Object.entries(files ?? {});
  const problem = (path: string, what: string): AdminUiProblem => ({ check: 'page_file_invalid', object: path, message: `The page file ${JSON.stringify(path)} ${what}.` });
  const problems = given.flatMap(([path, file]) => [
    ...(FILE_PATH.test(path) ? [] : [problem(path, 'has a path that is not names of ASCII letters, digits, ".", "_" and "-" joined by "/", with a "." in the last and none at the start of one')]),
    ...(TAKEN.has(path) ? [problem(path, 'has a path that the admin UI answers itself')] : []),
    ...(typeof file?.contentType === 'string' && PRINTABLE_ASCII.test(file.contentType) ? [] : [problem(path, 'has a contentType that is empty or not printable ASCII')]),
  ]);
  if (!given.some(([path]) => path === PAGE)) problems.unshift(problem(PAGE, 'is missing: it is the page'));
  return problems;
}

/** One file as it is sent. */
export interface ServedFile {
  readonly contentType: string;
  readonly body: Uint8Array;
  /** Whether browsers may keep it. */
  readonly kept: boolean;
}

/** The files by their whole request path, copied, and the page itself. Only for files with no problem. */
export function servedFiles(files: PageFiles): { readonly byPath: ReadonlyMap<string, ServedFile>; readonly page: ServedFile } {
  const copy = (path: string, { contentType, body }: PageFile): ServedFile => ({ contentType, body: typeof body === 'string' ? Buffer.from(body, 'utf8') : Uint8Array.from(body), kept: path.startsWith(KEPT) });
  const byPath = new Map(Object.entries(files).map(([path, file]) => [FILES_PREFIX + path, copy(path, file)]));
  return { byPath, page: byPath.get(FILES_PREFIX + PAGE)! };
}
