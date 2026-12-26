/** One JSON request over XMLHttpRequest. `cancel` ends it without calling back. */
export function request<T>(method: string, url: string, body: unknown, done: (error: string | null, value: T | null) => void): { cancel(): void } {
  const xhr = new XMLHttpRequest();
  let cancelled = false;
  xhr.open(method, url);
  xhr.timeout = 15000;
  if (body !== undefined) xhr.setRequestHeader("Content-Type", "application/json");
  xhr.onload = () => {
    if (cancelled) return;
    if (xhr.status < 200 || xhr.status >= 300) return done(`the vault answered ${xhr.status}`, null);
    let value: T;
    try {
      value = JSON.parse(xhr.responseText) as T;
    } catch {
      return done("the answer was unreadable", null);
    }
    done(null, value);
  };
  xhr.onerror = () => !cancelled && done("no connection to the vault", null);
  xhr.ontimeout = () => !cancelled && done("the vault took too long", null);
  xhr.send(body === undefined ? null : JSON.stringify(body));
  return {
    cancel() {
      cancelled = true;
      xhr.abort();
    },
  };
}
