export function toggleFullScreen(): void {
  if (document.fullscreenElement) void document.exitFullscreen();
  else document.querySelector(".stage")?.requestFullscreen?.().catch(() => {});
}
