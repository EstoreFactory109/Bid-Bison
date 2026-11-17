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

/** The full-screen splash: PageIndex while it checks the session, and the public pages
 *  (sign in, sign up...) while their code loads. */
export const BrandSplash = () => (
  <PageJsWrapper $fullScreen>
    <svg viewBox="0 0 680 160" preserveAspectRatio="xMidYMid meet" role="img" aria-label="Bid Bison">
      <text x="50%" y="50%" dy=".35em" textAnchor="middle">
        Bid Bison
      </text>
    </svg>
  </PageJsWrapper>
);
