import { Dropdown, Menu, Popover, theme } from "antd";
import React, { useContext } from "react";
import getSidebarPayload from "./lib";
import { SidebarWrapper } from "./style";
import NavSearch from "./nav-search";
import { buildNavEntries, type NavEntry } from "./lib/nav-search";
import { useLocation, useNavigate } from "react-router-dom";
import { GlobalContext } from "../../../commonContext";
import { PhotoUrl, safeJsonParse } from "../../../config";
import { useTheme } from "../../../app/theme/ThemeContext";
import {
  esfAccountUrl,
  esfBillsAccount,
  signOutEverywhere,
  usesEsfAccountPages,
  type EsfAccountTab,
} from "../../../core/auth/esfSession";
import { isAccountManagerSession } from "../../../core/auth/adminSession";
import { isAccountManagerUserType } from "../../../core/auth/userTypes";

const { useToken } = theme;

// The gear card's rows for an eStore Factory seller: eStore Factory's account page, one tab per row.
const ESF_ACCOUNT_ROWS: { tab: EsfAccountTab; label: string }[] = [
  { tab: "account", label: "My Profile" },
  { tab: "amazon", label: "Amazon Accounts" },
  { tab: "subscription", label: "Plans & Billing" },
  { tab: "support", label: "Support" },
];

const Sidebar = (props) => {
  const { sidebarToggle, setSidebarToggle } = props;
  const contextValue = useContext(GlobalContext);
  const location = useLocation();
  const navigate = useNavigate();
  const { mode } = useTheme();
  const {
    token: { colorBgContainer, colorBgElevated, borderRadiusLG, boxShadowSecondary },
  } = theme.useToken();
  const contentStyle = {
    backgroundColor: colorBgElevated,
    borderRadius: borderRadiusLG,
    boxShadow: boxShadowSecondary,
    minWidth: "150px",
  };
  const payload = getSidebarPayload();
  const userData = safeJsonParse(contextValue?.data?.user_data);
  const isDarkMode = mode === "dark";
  const esfAccount = usesEsfAccountPages();
  const signOutClassName = `menu-link px-5 justify-content-center sidebar-sign-out ${
    isDarkMode ? "" : "bg-gray-300 text-gray-900 bg-hover-gray-500"
  }`;
  const signOutStyle = isDarkMode
    ? {
        background: "var(--color-surface-muted)",
        border: "1px solid var(--color-border-strong)",
        color: "var(--color-text-primary)",
      }
    : undefined;

  const getUerTypeMenus = (menuItems, userType) => {
    if (userType != 2) {
      return menuItems.filter((item) => item.key !== "/user-accounts");
    }
    return menuItems;
  };

  const getMenuItems = () =>
    contextValue?.data?.user_type == 1
      ? payload.admin
      : contextValue?.data?.user_type == 2
      ? payload.agency
      : isAccountManagerUserType(contextValue?.data?.user_type)
      ? payload.accountManager
      : [...getUerTypeMenus(payload.users, contextValue?.data?.user_type)];

  // Paths that are a different address for the same menu entry. Automation's three
  // tabs are separate routes, so without this the sidebar item stops highlighting the
  // moment the user switches away from the first tab.
  const MENU_ALIASES: Record<string, string> = {
    "/callbacksp": "/setting",
    "/callbackads": "/setting",
    "/subscription-plan": "/setting",
    "/automation/rule-book": "/automation/ai-strategies",
    "/automation/stock-rules": "/automation/ai-strategies",
    "/keyword-management/keyword-harvesting/keyword-targeting":
      "/keyword-management/keyword-harvesting",
    "/keyword-management/keyword-harvesting/negative-keyword-targeting":
      "/keyword-management/keyword-harvesting",
    "/keyword-management/keyword-harvesting/manage-negatives":
      "/keyword-management/keyword-harvesting",
    // The address this page used to live at, still reachable from old links.
    "/keyword-management/keyword-targeting": "/keyword-management/keyword-harvesting",
  };

  // What the sidebar search can find: the menu shown here, its pages' tabs, and the gear's account rows.
  const showsAccountRows =
    contextValue?.data?.user_type != 1 &&
    !isAccountManagerUserType(contextValue?.data?.user_type) &&
    !isAccountManagerSession();
  const accountEntries: NavEntry[] = !showsAccountRows
    ? []
    : esfAccount
    ? ESF_ACCOUNT_ROWS.map(({ tab, label }) => ({
        label,
        path: tab === "subscription" && !esfBillsAccount() ? "/subscription-plan" : esfAccountUrl(tab),
        section: "Account & Settings",
        keywords:
          tab === "subscription"
            ? ["billing", "plan", "invoices", "payment", "card", "subscription"]
            : tab === "amazon"
            ? ["amazon", "seller central", "ads", "connect", "marketplace", "reconnect"]
            : tab === "support"
            ? ["help", "contact", "ticket"]
            : ["profile", "account", "password", "settings", "name", "email"],
      }))
    : [
        { label: "My Profile", path: "/setting", section: "Account & Settings", keywords: ["profile", "account", "password", "settings"] },
        { label: "Account Settings", path: "/callbacksp", section: "Account & Settings", keywords: ["amazon", "seller central", "ads", "connect", "marketplace", "settings"] },
      ];
  const navEntries = buildNavEntries(getMenuItems(), accountEntries);

  const selectedMenu = () => {
    const path = location?.pathname || "/";
    return MENU_ALIASES[path] ?? path;
  };

  return (
    <SidebarWrapper>
      <div
        id="kt_aside"
        className={`aside pb-9 fadeInLeftSidebar ${
          sidebarToggle ? "drawer sm-new-drawer " : ""
        } `}
        data-kt-drawer="true"
        data-kt-drawer-name="aside"
        data-kt-drawer-overlay="true"
        data-kt-drawer-width="{default:'200px', '300px': '250px'}"
        data-kt-drawer-direction="start"
        data-kt-drawer-toggle="#kt_aside_toggle"
        style={{
          backgroundColor: "var(--color-sidebar-bg)",
          borderRight: "1px solid var(--color-border)",
        }}
      >
        <div
          className="aside-logo flex-column-auto px-6 pt-7 pb-5 mb-4 text-center d-block"
          id="kt_aside_logo"
        >
          {/* The Bid Bison logo straight on the sidebar, no box (as SellerQI and Refunzo): white on the dark theme,
              the normal dark logo on the light one. The image block keeps its own height (958 x 663 file), so
              "Powered by" always sits below it, before or after the image loads. */}
          <div className="d-flex justify-content-center">
            <img
              alt="Bid Bison"
              src={isDarkMode ? "/assets/media/bidbison_logo_white.png" : "/assets/media/bidbison_logo.png"}
              className="logo jello-horizontal"
              style={{ display: "block", width: 124, height: 86, objectFit: "contain" }}
            />
          </div>
          <div
            className="d-flex flex-column align-items-center"
            style={{ gap: 6, marginTop: 14 }}
          >
            <span
              style={{
                fontSize: 9.5,
                lineHeight: 1,
                letterSpacing: "0.16em",
                textTransform: "uppercase",
                color: "var(--color-text-muted)",
              }}
            >
              Powered by
            </span>
            <img
              alt="eStore Factory"
              src="/assets/media/estore_factory_logo.svg"
              style={{
                width: 92,
                height: "auto",
                // The file is white; turn it dark on the light theme so it stays visible.
                filter: isDarkMode ? "none" : "brightness(0) opacity(0.75)",
              }}
            />
          </div>
        </div>

        <NavSearch entries={navEntries} onNavigate={() => setSidebarToggle(false)} />

        <div
          className="aside-menu flex-column-fluid px-3 mb-9"
          id="kt_aside_menu"
          style={{ overflowY: "auto", height: "calc(100vh - 308px)" }}
        >
          <div
            className="w-100 d-flex"
            id="kt_aside_menu_wrapper"
            data-kt-scroll="true"
            data-kt-scroll-activate="{default: false, lg: true}"
            data-kt-scroll-height="auto"
            data-kt-scroll-dependencies="#kt_aside_logo, #kt_aside_footer"
            data-kt-scroll-wrappers="#kt_aside, #kt_aside_menu, #kt_aside_menu_wrapper"
            data-kt-scroll-offset={100}
            style={{ overflowY: "auto" }}
          >
            <div
              className="menu menu-column menu-rounded menu-sub-indention menu-active-bg fw-semibold"
              id="#kt_aside_menu"
              data-kt-menu="true"
            >
              <Menu
                selectedKeys={[selectedMenu()]}
                mode="inline"
                items={getMenuItems()}
                onClick={() => {
                  setSidebarToggle(false);
                }}
              />
            </div>
          </div>
        </div>

        <div
          className="aside-footer flex-column-auto px-4 "
          id="kt_aside_footer"
        >
          <Dropdown
            trigger={["click"]}
            placement="bottom"
            popupRender={() => (
              <div style={contentStyle}>
                <div>
                  <div
                    style={{
                      minHeight: "230px",
                      minWidth: "150px",
                      borderRadius: "10px",
                      overflow: "auto",
                      boxShadow: "0px 0px 30px rgba(0, 0, 0, 0.3)",
                    }}
                  >
                    <div
                      className="menu menu-sub menu-sub-dropdown menu-column menu-rounded menu-gray-800 menu-state-bg menu-state-color fw-semibold py-4 fs-6 w-275px"
                      data-kt-menu="true"
                      style={{ display: "block" }}
                    >
                      <div className="menu-item px-1">
                        <div className="menu-content d-flex align-items-center px-3">
                          <div className="symbol symbol-circle symbol-50px">
                            {contextValue?.data?.user_type == 1 ? (
                              <div className="symbol symbol-30px symbol-circle me-1">
                                <img
                                  src="/assets/media/blank.png"
                                  alt=""
                                />
                              </div>
                            ) : userData?.photo ? (
                              <img
                                src={`${PhotoUrl}${userData?.photo}`}
                                alt="Profile"
                              />
                            ) : (
                              <div className="symbol symbol-40px symbol-circle me-1">
                                <img
                                  src="/assets/media/blank.png"
                                  alt=""
                                />
                              </div>
                            )}
                          </div>

                          <div className="ms-2">
                            <span className="fw-bold text-gray-800 fs-5">
                              {userData?.name}
                            </span>

                            <Popover
                              content={
                                <div
                                  style={{
                                    height: "max-content",
                                    maxWidth: "400px",
                                  }}
                                >
                                  {userData?.email}
                                </div>
                              }
                              getPopupContainer={(triggerNode) =>
                                (triggerNode.parentElement ?? triggerNode) as HTMLElement
                              }
                              placement="bottomLeft"
                            >
                              <div
                                className="mb-1 fw-semibold text-gray-500 fs-6 popoverActionIconSingleLine"
                                style={{ minWidth: "100px", maxWidth: "200px" }}
                              >
                                {userData?.email}
                              </div>
                            </Popover>
                          </div>
                        </div>
                      </div>
                      {contextValue?.data?.user_type != 1 &&
                        !isAccountManagerUserType(contextValue?.data?.user_type) &&
                        !isAccountManagerSession() && (
                        esfAccount ? (
                          // Account & Settings live on eStore Factory's account page (as on SellerQI): plain links, so
                          // no Bid Bison page shows on the way. Plans & Billing stays here for a direct Stripe payer.
                          <>
                            <div className="separator my-2" />
                            {ESF_ACCOUNT_ROWS.map(({ tab, label }) => (
                              <div className="menu-item px-5 my-1" key={tab}>
                                {tab === "subscription" && !esfBillsAccount() ? (
                                  <span className="menu-link px-5" onClick={() => navigate("/subscription-plan")}>
                                    {label}
                                  </span>
                                ) : (
                                  <a className="menu-link px-5" href={esfAccountUrl(tab)}>
                                    {label}
                                  </a>
                                )}
                              </div>
                            ))}
                          </>
                        ) : (
                          <>
                            <div className="separator my-2" />
                            <div
                              className="menu-item px-5 my-1"
                              onClick={() => {
                                navigate("/setting");
                              }}
                            >
                              <span className="menu-link px-5">My Profile</span>
                            </div>
                            <div className="separator my-2" />
                            <div
                              className="menu-item px-5 my-1"
                              onClick={() => {
                                navigate("/callbacksp");
                              }}
                            >
                              <span className="menu-link px-5">Account Settings</span>
                            </div>
                          </>
                        )
                      )}
                      <div className="separator my-2" />
                      <div className="menu-item px-5">
                        <span
                          onClick={async () => {
                            // Common login: signs out of eStore Factory (every app) and goes to its sign-in page.
                            if (await signOutEverywhere()) return;
                            navigate("/sign-in", { replace: true });
                          }}
                          className={signOutClassName}
                          style={signOutStyle}
                        >
                          Sign Out
                        </span>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            )}
          >
            <div className="d-flex flex-stack cursor-pointer">
              <div className="d-flex align-items-center">
                <div className="symbol symbol-circle symbol-50px">
                  {contextValue?.data?.user_type == 1 ||
                  contextValue?.data?.user_type == 4 ? (
                    <div className="symbol symbol-50px symbol-circle me-3">
                      <img src="/assets/media/blank.png" alt="" />
                    </div>
                  ) : userData?.photo ? (
                    <img
                      src={`${PhotoUrl}${userData?.photo}`}
                      alt="Profile"
                    />
                  ) : (
                    <div className="symbol symbol-40px symbol-circle me-2">
                      <img src="/assets/media/blank.png" alt="" />
                    </div>
                  )}
                </div>

                <div className="ms-2">
                  <span className="fw-bold text-gray-800 fs-5">
                    {userData?.name}
                  </span>

                  <span className="fw-semibold text-gray-500 d-block fs-7">
                    {userData?.email}
                  </span>
                </div>
              </div>

              <div className="ms-1">
                <div
                  className="btn btn-sm btn-icon btn-active-color-primary position-relative me-n2"
                  data-kt-menu-trigger="{default: 'click', lg: 'hover'}"
                  data-kt-menu-overflow="true"
                  data-kt-menu-placement="top-end"
                >
                  <i className="ki-outline ki-setting-2 fs-1 text-white" />
                </div>
              </div>
            </div>
          </Dropdown>
        </div>
      </div>
    </SidebarWrapper>
  );
};

export default Sidebar;
