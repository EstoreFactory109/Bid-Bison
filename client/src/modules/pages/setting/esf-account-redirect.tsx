import React, { useEffect } from "react";
import { useLocation } from "react-router-dom";
import { EsfAccountTab, esfAccountUrl, usesEsfAccountPage } from "../../../core/auth/esfSession";

/** Which eStore Factory account tab stands in for a Bid Bison account page. */
export function esfTabFor(pathname: string, search = ""): EsfAccountTab {
  if (pathname.startsWith("/add-amazon-account") || /[?&]tab=accounts\b/.test(search)) return "amazon";
  if (pathname.startsWith("/subscription")) return "subscription";
  if (pathname.startsWith("/support")) return "support";
  return "account";
}

const EsfAccountRedirect = () => {
  const location = useLocation();
  const target = esfAccountUrl(esfTabFor(location.pathname, location.search));
  useEffect(() => {
    window.location.replace(target);
  }, [target]);
  return (
    <div style={{ padding: 48, textAlign: "center", color: "var(--color-text-muted)" }} role="status">
      Opening your eStore Factory account…
    </div>
  );
};

/** Bid Bison's own page, or (for an eStore Factory seller) a hand-off to eStore Factory's account page. */
export const EsfAccountGate = ({ page }: { page: React.ReactNode }) => {
  const location = useLocation();
  return usesEsfAccountPage(esfTabFor(location.pathname, location.search)) ? <EsfAccountRedirect /> : <>{page}</>;
};

export default EsfAccountRedirect;
