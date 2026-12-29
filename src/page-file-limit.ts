// How much of the page's files is still sent.
/**
 * How much of the page's files one `AdminUiPage` sends: at most
 * `bytes` in each window of `windowSeconds`. `AdminUiPage` says what
 * counts and what happens then. `index.html` is outside the limit
 * once it is used up, as `AdminUiPage` says too. The numbers are
 * fixed: 4 MiB in 10 minutes. Frozen.
 *
 * Each copy of a service counts for itself, and the numbers are
 * chosen for one copy. So a deployment setup allows at most one copy
 * of a service whose admin UI is on. While a new version takes over,
 * two may run for a short time. Allowing more takes a change here: no
 * setup divides the number among copies.
 *
 * @spec(partly: "framework-runtime:requirements.deploy.stays-free")
 * How many copies run, and the cap on spending, are the deployment
 * setup's.
 */
export const PAGE_FILE_LIMIT: {
  readonly bytes: 4194304;
  readonly windowSeconds: 600;
} = Object.freeze({ bytes: 4194304, windowSeconds: 600 });

/** One counter, for all of one page's files. Its first window starts when it is made. */
export interface PageFileCounter {
  /** Counts a file about to be sent, or gives false when it doesn't fit. The window is then used up. */
  take(bytes: number): boolean;
  /** Whether `take` would count a file of this size now. Changes nothing. */
  fits(bytes: number): boolean;
  /** The seconds until the window after the one last asked about, from 1 up. */
  secondsLeft(): number;
}

/** `usedUp` is called once in each window that is used up. */
export function pageFileCounter(usedUp: () => void): PageFileCounter {
  const windowMs = PAGE_FILE_LIMIT.windowSeconds * 1000;
  // A clock that is never set back or forward.
  const start = performance.now();
  let current = 0;
  let sent = 0;
  let isUsedUp = false;
  const elapsed = () => performance.now() - start;
  const fits = (bytes: number): boolean => {
    const now = Math.floor(elapsed() / windowMs);
    if (now !== current) {
      current = now;
      sent = 0;
      isUsedUp = false;
    }
    return !isUsedUp && sent + bytes <= PAGE_FILE_LIMIT.bytes;
  };
  return {
    fits,
    take(bytes) {
      if (fits(bytes)) {
        sent += bytes;
        return true;
      }
      if (!isUsedUp) {
        isUsedUp = true;
        usedUp();
      }
      return false;
    },
    secondsLeft: () => Math.max(1, Math.ceil(((current + 1) * windowMs - elapsed()) / 1000)),
  };
}
