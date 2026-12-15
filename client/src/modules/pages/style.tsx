import React, { useEffect, useState } from "react";
import styled from "styled-components";

/**
 * The "Bid Bison" splash, shown while a page works out where to send the user.
 *
 * Centres itself rather than relying on the caller: `height: 100%` was doing
 * nothing here, because nothing in the chain up to #root declares a height, so
 * the wrapper collapsed to auto and the SVG fell back to its default 150px box —
 * which put `y="50%"` about 75px from the top of the screen instead of the middle.
 *
 * The text scales through the viewBox instead of a font size picked from
 * `window.innerWidth`: the SVG's own units do the work, so it stays centred and
 * proportional at every width, including a resize or an orientation change, which
 * a value read once at render could not follow.
 *
 * client/index.html carries a static copy (#boot-loader) shown before the app's code has
 * loaded; keep its keyframes in step with these.
 */
export const PageJsWrapper = styled.div<{ $fullScreen?: boolean }>`
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  /* Never collapse to the SVG's default box, even when the caller's height
     resolves to auto. */
  min-height: 200px;
  padding: 24px 16px;
  box-sizing: border-box;

  /* When the splash stands in for the whole app rather than sitting inside the
     shell. Declared twice on purpose: a browser without dvh keeps the vh line,
     and one with it takes the second. dvh matters on mobile, where the
     collapsing address bar makes vh taller than the visible area, enough to
     push the logo noticeably below centre. */
  ${({ $fullScreen }) =>
    $fullScreen &&
    `
    min-height: 100vh;
    min-height: 100dvh;
  `}

  svg {
    font-family: Inter, Helvetica, "sans-serif";
    /* Caps the size on a desktop while letting a phone shrink it; height follows
       the viewBox aspect ratio so the box never over- or under-shoots. */
    width: min(100%, 680px);
    height: auto;
    font-size: 96px;
    font-weight: 800;
    /* The animation grows stroke-width to 3; keep it from being clipped. */
    overflow: visible;
  }
  svg text {
    animation: stroke 2.5s infinite alternate;
    stroke-width: 2;
    stroke: #E5484D;
  }
  @keyframes stroke {
    0% {
      fill: rgba(229, 72, 77, 0);
      stroke: #E5484D;
      stroke-dashoffset: 25%;
      stroke-dasharray: 0 50%;
      stroke-width: 2;
    }
    70% {
      fill: rgba(229, 72, 77, 0);
      stroke: #E5484D;
    }
    80% {
      fill: rgba(229, 72, 77, 0);
      stroke: #E5484D;
      stroke-width: 3;
    }
    100% {
      fill: #E5484D;
      stroke: rgba(229, 72, 77, 0);
      stroke-dashoffset: -25%;
      stroke-dasharray: 50% 0;
      stroke-width: 0;
    }
  }
`;

// One full splash cycle (outline, colour, hold, back); the same in client/index.html (#boot-loader).
export const SPLASH_CYCLE_MS = 3000;

declare global {
  interface Window {
    __splashT0?: number;
    /** The start-up splash in index.html: it stays up while the app shows a loading splash of its own. */
    __bbBoot?: { ready: () => void; hold: () => void; release: () => void };
  }
}

/**
 * How far into its cycle the splash is, counted from the first splash shown (index.html stamps
 * window.__splashT0; without it the first one mounted does). Start-up swaps one splash for another
 * (index.html, the sign-in page's shared-login check, then PageIndex), each a new element; a negative
 * animation-delay of this many ms lets the new one carry on where the last one was, so it never restarts.
 */
export const splashPhaseMs = (now = performance.now()): number => {
  if (typeof window === "undefined") return 0;
  if (window.__splashT0 == null) window.__splashT0 = now;
  return Math.max(0, now - window.__splashT0) % SPLASH_CYCLE_MS;
};

const RED_EDGE =
  "drop-shadow(1px 0 0 #E5484D) drop-shadow(-1px 0 0 #E5484D) drop-shadow(0 1px 0 #E5484D) drop-shadow(0 -1px 0 #E5484D)";

const SplashWrapper = styled.div`
  position: fixed;
  inset: 0;
  z-index: 2000;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 28px;
  padding: 24px 16px;
  box-sizing: border-box;
  /* Always dark, whatever the theme: the logo is drawn as a red outline on black first. */
  background: #0f1117;
  font-family: Inter, Helvetica, "sans-serif";

  .bb-splash-logo {
    position: relative;
    width: min(62vw, 240px);
    aspect-ratio: 958 / 663;
  }
  .bb-splash-logo img {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: contain;
    animation-duration: ${SPLASH_CYCLE_MS}ms;
    animation-iteration-count: infinite;
    animation-delay: var(--bb-splash-delay, 0ms);
  }
  /* 1. The logo's shape, black with a red edge: a red outline of the logo on the black screen. */
  .bb-splash-outline {
    filter: brightness(0) ${RED_EDGE};
    animation-name: bb-splash-outline;
  }
  /* 2. The logo in its own colours, fading in over the outline; a thin red edge stays so it reads on black. */
  .bb-splash-colour {
    filter: ${RED_EDGE};
    animation-name: bb-splash-colour;
  }
  .bb-splash-powered {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
    animation: bb-splash-powered ${SPLASH_CYCLE_MS}ms infinite;
    animation-delay: var(--bb-splash-delay, 0ms);
  }
  .bb-splash-powered span {
    font-size: 10px;
    line-height: 1;
    letter-spacing: 0.18em;
    text-transform: uppercase;
    color: #9a9cae;
  }
  .bb-splash-powered img {
    width: 108px;
    height: auto;
  }

  @keyframes bb-splash-outline {
    0% { opacity: 0; transform: scale(0.92); }
    15% { opacity: 1; transform: scale(1); }
    40% { opacity: 1; transform: scale(1); }
    60% { opacity: 0; transform: scale(1); }
    100% { opacity: 0; transform: scale(1); }
  }
  @keyframes bb-splash-colour {
    0%, 40% { opacity: 0; }
    65% { opacity: 1; }
    90% { opacity: 1; }
    100% { opacity: 0; }
  }
  @keyframes bb-splash-powered {
    0%, 50% { opacity: 0; transform: translateY(8px); }
    70% { opacity: 1; transform: translateY(0); }
    90% { opacity: 1; transform: translateY(0); }
    100% { opacity: 0; transform: translateY(0); }
  }
  @media (prefers-reduced-motion: reduce) {
    .bb-splash-logo img,
    .bb-splash-powered {
      animation: none;
    }
    .bb-splash-outline { opacity: 0; }
  }
`;

/** The full-screen splash: PageIndex while it checks the session, the sign-in page while it signs an eStore Factory
 *  customer in, and the public pages while their code loads. The Bid Bison logo appears as a red outline, takes its
 *  colours, then "Powered by eStore Factory" comes up under it. */
export const BrandSplash = () => {
  const [phase] = useState(splashPhaseMs);
  // While the app is still working out where to go, the start-up splash above it stays, so the logo
  // animation never restarts or flickers; it goes once this splash is gone too.
  useEffect(() => {
    window.__bbBoot?.hold();
    return () => window.__bbBoot?.release();
  }, []);
  return (
    <SplashWrapper
      role="status"
      aria-live="polite"
      aria-label="Bid Bison is loading"
      data-testid="brand-splash"
      style={{ "--bb-splash-delay": `${-Math.round(phase)}ms` } as React.CSSProperties}
    >
      <div className="bb-splash-logo" aria-hidden="true">
        <img className="bb-splash-outline" src="/assets/media/bidbison_logo.png" alt="" />
        <img className="bb-splash-colour" src="/assets/media/bidbison_logo.png" alt="" />
      </div>
      <div className="bb-splash-powered" aria-hidden="true">
        <span>Powered by</span>
        <img src="/assets/media/estore_factory_logo.svg" alt="" />
      </div>
    </SplashWrapper>
  );
};
