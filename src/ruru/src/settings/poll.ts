export function poll<T>(read: () => Promise<T>, interval: number, show: (next: T) => void, fail: (error: unknown) => void) {
  let active = true;
  let timer: number | undefined;
  const refresh = async () => {
    try {
      const next = await read();
      if (active) show(next);
    } catch (error) {
      if (active) fail(error);
    }
    if (active) timer = window.setTimeout(refresh, interval);
  };
  void refresh();
  return () => {
    active = false;
    window.clearTimeout(timer);
  };
}
