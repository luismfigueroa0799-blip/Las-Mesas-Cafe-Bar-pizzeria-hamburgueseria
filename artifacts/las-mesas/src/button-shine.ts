// Delegation also covers buttons added later by the menu, cart or dialogs.
const enabledControl = ':where(#root:has(> .site-topbar) :is(button, [role="button"], summary, a[href]:is(.button, .nav-cta, .nav-link, .social-review-cta, .legal-back, .home-hero-links > a, [data-testid^="link-map"], [data-testid^="link-call"], .home-visit-directions, .home-visit-call, .home-about-more, .text-link)):not(:disabled, [aria-disabled="true"], [aria-busy="true"]))';
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const timers = new WeakMap<Element, number>();

document.addEventListener('pointerdown', (event) => {
  if (reducedMotion.matches || event.pointerType === 'mouse') return;
  const control = event.target instanceof Element && event.target.closest(enabledControl);
  if (!control) return;

  // Visual feedback only; do not prevent, replay or delay the activation.
  control.setAttribute('data-lm-shine-tap', '');
  window.clearTimeout(timers.get(control));
  timers.set(control, window.setTimeout(() => {
    control.removeAttribute('data-lm-shine-tap');
    timers.delete(control);
  }, 560));
}, { capture: true, passive: true });
