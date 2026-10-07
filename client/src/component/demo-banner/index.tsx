import { demoScenario, exitDemoMode } from "../../core/demo/demo-mode";

/**
 * The band that says the whole app is showing invented data.
 *
 * It sits in the app shell, above every page, and not on the one screen that happens to have
 * fixtures. That is the gap this closes: demo mode is remembered for the tab, so a seller who
 * opened one screen with ?demo=1 and then clicked anywhere else got a page full of "no sample
 * data" failures with nothing on screen explaining why — which looks exactly like the product
 * being broken, because from where they are sitting it is indistinguishable.
 *
 * Not dismissible. A mode someone has forgotten they are in is the whole failure this is
 * guarding against, and a banner that can be closed is a banner that will be.
 *
 * The exit is a full page load, not a router navigation: the scenario is read once per load
 * and cached, so clearing it has to be followed by a reload to take effect. Doing that here,
 * in the one control that offers it, is better than making the cache re-read itself on every
 * request for a case that happens once.
 */
const DemoBanner = () => {
  const scenario = demoScenario();
  if (!scenario) return null;

  const what =
    scenario === "full"
      ? "a fully running account"
      : scenario === "new"
        ? "a newly connected account with nothing in it yet"
        : "an empty account";

  return (
    <div
      style={{
        background: "#F5A524",
        color: "#3F2E00",
        padding: "10px 16px",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        gap: 16,
        flexWrap: "wrap",
        fontSize: 13,
        position: "relative",
        zIndex: 100,
      }}
    >
      <span>
        <strong>Demo mode — showing {what}.</strong> Nothing here is from your account, and
        nothing you press changes anything. Screens without sample data will look empty or
        broken; that is expected.
      </span>
      <button
        type="button"
        onClick={exitDemoMode}
        style={{
          background: "#3F2E00",
          color: "#FFFFFF",
          border: "none",
          borderRadius: 5,
          padding: "5px 14px",
          fontWeight: 700,
          fontSize: 12,
          cursor: "pointer",
          whiteSpace: "nowrap",
        }}
      >
        Exit demo
      </button>
    </div>
  );
};

export default DemoBanner;
