import { useContext, useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { MakeApiCall } from "../../apis/make-api-call";
import { GlobalContext } from "../../commonContext";
import { isAdminSession } from "../../core/auth/adminSession";
import NewBadge from "../new-badge/new-badge";

/**
 * "These products have stock but no campaign": sellers forget to advertise products, and an
 * unadvertised product in stock earns no ad sales. Only products with no ad at all are listed:
 * a paused or archived ad (the seller's own or a stock rule's) means it was not forgotten. Shown once a day:
 * the X and Dismiss both hide it until tomorrow for that account and marketplace (localStorage),
 * and for the rest of the visit on any marketplace (sessionStorage). The visit flag is there
 * because the marketplace the key is built from can resolve differently after a page change
 * (stale `selected_account` after "Login as user", the header settling the account later), and
 * the popup came back on the next page after the X (That Mouse, Dec 2026).
 *
 * Add campaign: a seller goes to the Sponsored Products campaign page with the products
 * already picked; an admin inside the account (Login as user) goes to B Mate with the
 * request written, which builds the campaign card (nothing reaches Amazon before Confirm).
 *
 * The list comes from GET advertising/unadvertised-products (backend
 * unadvertised-products.service.ts). A large account's first answer can be `pending`; the
 * popup then asks once more a minute later.
 */

interface Product { asin: string; sku: string | null; title: string | null; image: string | null; stock: number; is_new?: boolean; launched_at?: string | null }

const SHOWN = 8;
/** Pages where the popup would interrupt the very thing it asks for. */
const QUIET_PATHS = ["/campaign", "/b-mate", "/sign-in", "/account-setup"];

const today = () => new Date().toISOString().slice(0, 10);

function marketplaceOf(ctx: any): string | null {
  for (const raw of [ctx?.data?.selected_account, localStorage.getItem("selected_account")]) {
    try {
      const acc = typeof raw === "string" ? JSON.parse(raw) : raw;
      if (acc?.marketplace_id) return String(acc.marketplace_id);
    } catch { /* next */ }
  }
  return ctx?.data?.primary_marketplace || localStorage.getItem("primary_marketplace") || null;
}

/** Closed in this tab (any marketplace): it stays closed until the tab or browser is closed. */
const visitKey = () => `unadvertised_closed:${userIdOf()}`;

function isHidden(dismissKey: string): boolean {
  try {
    if (sessionStorage.getItem(visitKey()) === "1") return true;
    return !!dismissKey && localStorage.getItem(dismissKey) === today();
  } catch {
    return false;
  }
}

function userIdOf(): string {
  try { return String(JSON.parse(localStorage.getItem("user_data") || "{}")?.id ?? ""); } catch { return ""; }
}

const UnadvertisedProductsModal = () => {
  const ctx = useContext(GlobalContext) as any;
  const navigate = useNavigate();
  const location = useLocation();
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<{ count: number; products: Product[] } | null>(null);
  /** "and N more" clicked: every product the API sent, in a scrolling list. */
  const [expanded, setExpanded] = useState(false);

  const userType = String(ctx?.data?.user_type ?? localStorage.getItem("user_type") ?? "");
  const isSeller = userType === "3" || userType === "4";
  const marketplaceId = isSeller ? marketplaceOf(ctx) : null;
  const dismissKey = marketplaceId ? `unadvertised_dismissed:${userIdOf()}:${marketplaceId}` : "";
  const quiet = QUIET_PATHS.some((p) => location.pathname.startsWith(p));

  useEffect(() => {
    if (!marketplaceId || quiet || open) return;
    if (isHidden(dismissKey)) return;
    let cancelled = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const load = async (attempt: number) => {
      const res = await MakeApiCall(`advertising/unadvertised-products?marketplace_id=${marketplaceId}`, "get", null, true);
      if (cancelled || !res?.status) return;
      const body = (res.data as any)?.data;
      if (body?.pending && attempt < 2) { retry = setTimeout(() => load(attempt + 1), 60_000); return; }
      // Closed while this answer was on its way (another tab, or an earlier load's panel).
      if (body?.count > 0 && !isHidden(dismissKey)) { setData({ count: body.count, products: body.products ?? [] }); setExpanded(false); setOpen(true); }
    };
    void load(0);
    return () => { cancelled = true; if (retry) clearTimeout(retry); };
    // Re-checked when the account or marketplace changes, or the seller leaves a quiet page.
  }, [marketplaceId, quiet]);

  if (!data || !open) return null;

  const hideForToday = () => {
    try { localStorage.setItem(dismissKey, today()); } catch { /* the visit flag still holds */ }
    try { sessionStorage.setItem(visitKey(), "1"); } catch { /* nothing more to do */ }
    setOpen(false);
  };

  const addCampaign = () => {
    hideForToday();
    const asins = data.products.map((p) => p.asin);
    if (isAdminSession()) {
      const prompt = `Create a Sponsored Products campaign for these products, they have stock but no campaign is advertising them: ${asins.join(", ")}`;
      navigate(`/b-mate?prompt=${encodeURIComponent(prompt)}`);
    } else {
      navigate(`/campaign?create=sp&asins=${encodeURIComponent(asins.join(","))}`);
    }
  };

  const visible = expanded ? data.products : data.products.slice(0, SHOWN);
  const more = data.count - visible.length;
  // The API sends the first 200; past those the count can only be named.
  const canExpand = !expanded && data.products.length > SHOWN;

  // A panel in the bottom-right corner, not a modal: a modal covered the Dashboard's date and
  // marketplace filters, which could not be used until it was closed (Sleep-Mate, Nov 2026).
  return (
    <div
      role="dialog"
      aria-label="Products with stock but no campaign"
      style={{
        position: "fixed", right: 24, bottom: 24, zIndex: 1000, width: 440, maxWidth: "calc(100vw - 32px)",
        background: "var(--color-surface-raised)", border: "1px solid var(--color-border)", borderRadius: 8,
        boxShadow: "0 8px 28px rgba(0,0,0,0.18)", display: "flex", flexDirection: "column", maxHeight: "70vh",
      }}
    >
      <div className="d-flex align-items-start justify-content-between gap-3 px-5 pt-4 pb-2">
        <div className="fw-bold fs-6" style={{ color: "var(--color-text-primary)" }}>
          {`${data.count} product${data.count === 1 ? " has" : "s have"} stock but no campaign`}
        </div>
        <button type="button" className="btn btn-sm btn-icon btn-active-light" aria-label="Dismiss until tomorrow" onClick={hideForToday}>
          <i className="ki-outline ki-cross fs-2" />
        </button>
      </div>
      <div className="px-5" style={{ overflowY: "auto" }}>
        <p className="fs-7 text-gray-700 mb-4">
          These products are in stock but have no ad in any campaign, so they get no sales from
          ads. Add a campaign for them, or dismiss this until tomorrow.
        </p>
        <div className="d-flex flex-column gap-3 mb-3">
          {visible.map((p) => (
            <div key={p.asin} className="d-flex align-items-center gap-3">
              {p.image
                ? <img src={p.image} alt="" style={{ width: 40, height: 40, objectFit: "contain", borderRadius: 4, border: "1px solid #eee" }} />
                : <div style={{ width: 40, height: 40, borderRadius: 4, background: "#f3f4f6" }} />}
              <div className="flex-grow-1" style={{ minWidth: 0 }}>
                <div className="fs-7 fw-semibold text-gray-900 text-truncate">{p.title || p.asin}<NewBadge isNew={p.is_new} launchedAt={p.launched_at} /></div>
                <div className="fs-8 text-muted">{p.asin}{p.sku ? ` · ${p.sku}` : ""}</div>
              </div>
              <span className="badge badge-light-success">{p.stock} in stock</span>
            </div>
          ))}
          {more > 0 && (canExpand
            ? (
              <button type="button" className="btn btn-link p-0 fs-8 text-start" onClick={() => setExpanded(true)}>
                and {more} more
              </button>
            )
            : <div className="fs-8 text-muted">and {more} more</div>)}
        </div>
      </div>
      <div className="d-flex justify-content-end gap-2 px-5 py-3" style={{ borderTop: "1px solid var(--color-border)" }}>
        <button type="button" className="btn btn-sm btn-light" onClick={hideForToday}>Dismiss</button>
        <button type="button" className="btn btn-sm btn-primary" onClick={addCampaign}>Add campaign</button>
      </div>
    </div>
  );
};

export default UnadvertisedProductsModal;
