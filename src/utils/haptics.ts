export function triggerHaptic(pattern: number | number[] = 10): void {
  try {
    if (typeof window === 'undefined') return;
    const nav = window.navigator;
    if (nav && typeof nav.vibrate === 'function') {
      nav.vibrate(pattern);
    }
  } catch {
    // Ignore environments that restrict navigator.vibrate
  }
}

export function hapticTap(): void {
  triggerHaptic(9);
}

export function hapticBounce(): void {
  triggerHaptic([10, 22, 12]);
}

export function hapticSuccess(): void {
  triggerHaptic([14, 28, 22, 28, 16]);
}

export function hapticHeavy(): void {
  triggerHaptic(18);
}
