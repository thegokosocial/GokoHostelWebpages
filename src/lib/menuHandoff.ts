// Per Food Orders mount. Summary always reads fresh. Only its next order
// editor may consume the result, and only within five seconds of the read.
export function createMenuHandoff<T>(fetchMenu: () => Promise<T>, now = Date.now) {
  let latest: { started: number; request: Promise<T> } | undefined;
  function clear() { latest = undefined; }
  return {
    clear,
    summary() {
      const started = now();
      const request = fetchMenu();
      latest = { started, request };
      request.catch(() => {
        if (latest?.request === request) clear();
      });
      return request;
    },
    editor() {
      const previous = latest;
      clear();
      const age = previous ? now() - previous.started : Infinity;
      return previous && age >= 0 && age < 5000 ? previous.request : fetchMenu();
    },
  };
}
