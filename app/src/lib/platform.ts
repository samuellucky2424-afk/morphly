/** True only in the Morphly desktop app on a Mac. */
export function isMacDesktop(): boolean {
  return typeof window !== 'undefined' && window.electron?.platform === 'darwin';
}
