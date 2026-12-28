// Firefox stops an idle background page after 30 seconds and takes running requests down with it. An
// open request doesn't count as activity, and neither does a pending message or a storage write. A call
// to the extension API does, so one is made regularly while there is work.

const EVERY = 10_000;
let holds = 0;
/** @type {ReturnType<typeof setInterval> | undefined} */
let timer;

/** Keeps the background alive until the returned function is called. */
export function stayAwake() {
  holds++;
  timer ??= setInterval(() => browser.runtime.getPlatformInfo(), EVERY);
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    if (--holds === 0) {
      clearInterval(timer);
      timer = undefined;
    }
  };
}
