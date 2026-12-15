import { BellOutlined, DownOutlined, MoonOutlined, ShopOutlined, SunOutlined, UserOutlined } from "@ant-design/icons";
import React, { useContext, useEffect, useState } from "react";
import { GlobalContext } from "../../../commonContext";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { HeaderWrapper } from "./style";
import { Button, Dropdown, Select, Tooltip } from "antd";
import { MakeApiCall } from "../../../apis/make-api-call";
import { DisplayNotification, safeJsonParse } from "../../../config";
import { useTheme } from "../../../app/theme/ThemeContext";
import { setAuthToken, setSubUserToken } from "../../../core/auth/tokenStorage";
import { isAccountManagerSession } from "../../../core/auth/adminSession";
import { esfAccountUrl, usesEsfAccountPage, usesEsfAccountPages } from "../../../core/auth/esfSession";
import { homePathForUserType, isAccountManagerUserType } from "../../../core/auth/userTypes";
import AiPill from "../../../component/ai-activity/ai-pill";
import OtherAppsMenu from "../../../component/other-apps-menu/other-apps-menu";

interface AccountOption {
  value: string;
  label: string;
  profile_id: string | null;
  credential_type: string;
  marketplace_id: string | null;
}

/** Page titles that are not just the path with spaces (kept the same as the menu's wording). */
const PAGE_TITLES: Record<string, string> = {
  callbacksp: "Seller Account Details",
  callbackads: "Advertising Account Details",
  "recommendation-alerts": "Recommendation & Alerts",
  // Tabs of the one Settings page: the title stays put when a tab is opened.
  setting: "Settings",
  "subscription-plan": "Settings",
  support: "Settings",
};

const Header = (props) => {
  const { sidebarToggle, setSidebarToggle } = props;
  const contextValue = useContext(GlobalContext);
  const navigate = useNavigate();
  const location = useLocation();
  const { mode, toggleTheme } = useTheme();
  const [full_path, set_full_path] = useState([]);
  const [updatingSelectedUser, setUpdatingSelectedUser] = useState(false);
  const [accountList, setAccountList] = useState<AccountOption[]>([]);
  const [accountSwitching, setAccountSwitching] = useState(false);

  useEffect(() => {
    const path_name = location.pathname.split("/");
    set_full_path(path_name);
  }, [location]);

  // An account manager's own portal has no Amazon data, no clients and no settings.
  const isManagerPortal = isAccountManagerUserType(localStorage.getItem("user_type"));
  const hideAccountSettings = isManagerPortal || isAccountManagerSession();

  useEffect(() => {
    if (isManagerPortal) return;
    GetSubUserList();
  }, []);

  // Re-load account list when the active user or sub-user changes.
  // Depends on user_data (not just selected_sub_user) so that switching users
  // from admin manage-user always re-fetches the new user's credentials — even
  // when both old and new users have selected_sub_user = null.
  useEffect(() => {
    LoadAccountList();
  }, [
    (contextValue as any)?.data?.user_data,
    (contextValue as any)?.data?.selected_sub_user,
  ]);

  const LoadAccountList = async () => {
    if (isAccountManagerUserType(localStorage.getItem("user_type"))) return;
    const response = await MakeApiCall(`user-credentials`, `get`, null, true);
    if (!(response as any)?.status) return;
    const list: any[] = (response as any)?.data?.list ?? [];
    const rawParsed = list
      .filter((row: any) => row?.credential_type === "Advertising-API")
      .map((row: any) => {
        let details: Record<string, any> = {};
        try { details = JSON.parse(row?.credential_details ?? "{}"); } catch { /* ignore */ }
        const profileId: string | null = details?.profile_id ?? row?.profile_id ?? null;
        const name: string =
          details?.seller_name || details?.name || row?.marketplace || "Unknown Account";
        return { profileId, name, row, details };
      });

    const parsed: AccountOption[] = rawParsed.map(({ profileId, name, row }) => ({
      value: profileId ?? `${row?.credential_type}:${row?.marketplace_id}`,
      label: name,
      profile_id: profileId,
      credential_type: row?.credential_type,
      marketplace_id: row?.marketplace_id ?? null,
    }));
    setAccountList(parsed);

    if (parsed.length === 1) {
      const stored = JSON.stringify(parsed[0]!);
      // Only update context (and trigger PageRouter remount) when the value actually changed.
      // Firing unconditionally caused UserAccounts to unmount while GetUserList was in-flight,
      // which dropped the API response and left the page empty until F5.
      if (localStorage.getItem("selected_account") !== stored) {
        localStorage.setItem("selected_account", stored);
        contextValue?.updateCommonGlobalVal({ selected_account: stored });
      }
    } else if (parsed.length > 1 && !localStorage.getItem("selected_account")) {
      // Multiple accounts: only auto-select if nothing is stored yet
      const stored = JSON.stringify(parsed[0]!);
      localStorage.setItem("selected_account", stored);
      contextValue?.updateCommonGlobalVal({ selected_account: stored });
    }
  };

  const getUserList = () =>
    contextValue?.user_list?.user_list ||
    localStorage.getItem("sub_user_list");

  const GetSubUserList = async () => {
    localStorage.setItem("token_type", "main_token");
    const response = await MakeApiCall(
      `user/get-all-sub-user`,
      `get`,
      null,
      true
    );
    if (response?.status) {
      if ((response?.data as any[])?.length > 0) {
        localStorage.setItem("token_type", "");
        localStorage.setItem("sub_user_list", JSON.stringify(response?.data));
        contextValue?.updateCommonUserListVal({
          user_list: JSON.stringify(response?.data),
        });
      } else {
        localStorage.removeItem("sub_user_list");
      }
    } else {
      // Preserve "main_token" on error so retry attempts keep authentication
      DisplayNotification("error", "Error", response?.message);
    }
  };

  const backToAdmin = () => {
    const data = safeJsonParse(localStorage.getItem("admin_data"));
    if (!data) return;
    const newRes = {
      auth_token: data?.token,
      user_data: safeJsonParse(data?.user_data),
    };
    localStorage.setItem("isAdmin", "0");
    localStorage.setItem("user_data", JSON.stringify(newRes?.user_data));
    setAuthToken(newRes?.auth_token);                            // → cookie
    localStorage.setItem("user_type", newRes?.user_data?.user_type);
    localStorage.removeItem("sub_user_list");
    localStorage.removeItem("selected_sub_user");
    // Storage and cookie are restored first, THEN the context is updated: the update re-renders
    // the page guard, which must not see the admin's context beside the seller's token and
    // user type (a half-switched state, shown as a flash of the Sign in page).
    contextValue?.updateCommonGlobalVal({
      isAdmin: 0,
      user_data: JSON.stringify(newRes?.user_data),
      user_type: newRes?.user_data?.user_type,
      selected_sub_user: null,
    });
    // An admin goes back to Manage Users, an account manager to their account list.
    navigate(homePathForUserType(newRes?.user_data?.user_type));
  };

  // Return from an agency "log in as client" session back to the agency's own
  // Manage Clients console (parallel to backToAdmin for admin impersonation).
  const backToAgency = () => {
    const parent = safeJsonParse(localStorage.getItem("agency_parent_data"));
    if (!parent) return;
    const agencyUserData = safeJsonParse(parent?.user_data);
    setAuthToken(parent?.token);
    setSubUserToken(null);
    localStorage.setItem("user_data", parent?.user_data);
    localStorage.setItem("user_type", String(agencyUserData?.user_type ?? 2));
    localStorage.setItem("token_type", "main_token");
    localStorage.removeItem("agency_parent_data");
    localStorage.removeItem("selected_sub_user");
    contextValue?.updateCommonGlobalVal({
      user_data: parent?.user_data,
      user_type: agencyUserData?.user_type ?? 2,
      selected_sub_user: null,
    });
    navigate("/user-accounts");
  };

  const UpdateSelectedSubUser = async (id) => {
    localStorage.setItem("token_type", "main_token");
    const response = await MakeApiCall(
      `user/switch-sub-user/${id}?parent_user_id=${
        safeJsonParse(contextValue?.data?.user_data)?.id
      }`,
      `get`,
      null,
      true
    );
    if (response?.status) {
      localStorage.setItem(
        "sub_user_token",
        (response?.data as any)?.user_data?.sub_user?.auth_token
      );
      localStorage.setItem("selected_sub_user", id || null);
      localStorage.setItem("token_type", "");
      contextValue?.updateCommonGlobalVal({
        selected_sub_user: id,
      });
      setUpdatingSelectedUser(false);
    } else {
      localStorage.setItem("token_type", "");
      DisplayNotification("error", "Error", response?.message);
      setUpdatingSelectedUser(false);
    }
  };

  return (
    <>
      <div
        id="kt_header"
        className="header mt-0 mt-lg-0 pt-lg-0 "
        data-kt-sticky="true"
        data-kt-sticky-name="header"
        data-kt-sticky-offset="{lg: '300px'}"
        style={{
          zIndex: "100",
          position: "fixed",
          left: window.innerWidth >= 992 ? "320px" : "0px",
          right: "20px",
          top: "var(--announcement-banner-height, 0px)",
          borderRadius: "0px 0px 20px 20px",
          background: "var(--color-app-bg)",
          alignItems: "center",
          border: "1px solid var(--color-border)",
        }}
      >
        <div
          className="container-fluid d-flex flex-stack flex-wrap gap-4"
          id="kt_header_container"
        >
          <div
            className="page-title d-flex align-items-center flex-wrap me-lg-2 pb-10 pb-lg-0"
            data-kt-swapper="true"
            data-kt-swapper-mode="prepend"
            data-kt-swapper-parent="{default: '#kt_content_container', lg: '#kt_header_container'}"
          >
            <h1
              className="d-flex flex-column fw-bold fs-3 mb-0 me-4"
              style={{
                textTransform: "capitalize",
                color: "var(--color-text-primary)",
              }}
            >
              {PAGE_TITLES[full_path?.[1]] ?? full_path?.[1]?.replaceAll("-", " ")}
            </h1>

            {accountList.length > 1 && (
              <div className="d-none d-lg-flex">
                <Select
                  style={{ minWidth: 200 }}
                  size="middle"
                  loading={accountSwitching}
                  value={(() => {
                    try {
                      const acc = JSON.parse((contextValue as any)?.data?.selected_account ?? "null");
                      return acc?.value ?? accountList[0]?.value ?? null;
                    } catch { return accountList[0]?.value ?? null; }
                  })()}
                  onChange={(val) => {
                    const chosen = accountList.find((a) => a.value === val);
                    if (!chosen) return;
                    const stored = JSON.stringify(chosen);
                    localStorage.setItem("selected_account", stored);
                    contextValue?.updateCommonGlobalVal({ selected_account: stored });
                    setAccountSwitching(true);
                    setTimeout(() => setAccountSwitching(false), 1500);
                  }}
                  options={accountList.map((a) => ({
                    value: a.value,
                    label: (
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
                        {a.marketplace_id && (
                          <img
                            src={`/assets/media/domainImage/${a.marketplace_id}.png`}
                            style={{ width: 18, height: 18, objectFit: 'contain' }}
                            onError={(e) => { (e.target as HTMLImageElement).src = '/assets/media/domainImage/red-flag.png'; }}
                          />
                        )}
                        <span>{a.label}</span>
                      </div>
                    ),
                  }))}
                  suffixIcon={accountSwitching ? undefined : <DownOutlined />}
                />
              </div>
            )}
          </div>

          <div
            className="d-flex d-lg-none align-items-center ms-n3 me-2"
            onClick={() => {
              setSidebarToggle(!sidebarToggle);
            }}
          >
            <div
              className="btn btn-icon btn-active-icon-primary"
              id="kt_aside_toggle"
            >
              <i className="ki-duotone ki-abstract-14 fs-1 mt-1">
                <span className="path1" />
                <span className="path2" />
              </i>
            </div>

            <span className="d-flex align-items-center ">
              <img
                alt="Logo"
                src="/assets/media/esf_favicon.png"
                className="theme-light-show h-35px"
              />
              <img
                alt="Logo"
                src="/assets/media/esf_favicon.png"
                className="theme-dark-show h-35px"
              />
            </span>
          </div>

          <div className="d-flex align-items-center flex-shrink-0 mb-0 mb-lg-0 ">
            {accountList.length > 1 && (
              <div className="d-flex d-lg-none align-items-center me-2">
                <Select
                  style={{ minWidth: 200, maxWidth: 260 }}
                  size="small"
                  loading={accountSwitching}
                  value={(() => {
                    try {
                      const acc = JSON.parse((contextValue as any)?.data?.selected_account ?? "null");
                      return acc?.value ?? accountList[0]?.value ?? null;
                    } catch { return accountList[0]?.value ?? null; }
                  })()}
                  onChange={(val) => {
                    const chosen = accountList.find((a) => a.value === val);
                    if (!chosen) return;
                    const stored = JSON.stringify(chosen);
                    localStorage.setItem("selected_account", stored);
                    contextValue?.updateCommonGlobalVal({ selected_account: stored });
                    setAccountSwitching(true);
                    setTimeout(() => setAccountSwitching(false), 1500);
                  }}
                  options={accountList.map((a) => ({
                    value: a.value,
                    label: (
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
                        {a.marketplace_id && (
                          <img
                            src={`/assets/media/domainImage/${a.marketplace_id}.png`}
                            style={{ width: 18, height: 18, objectFit: 'contain' }}
                            onError={(e) => { (e.target as HTMLImageElement).src = '/assets/media/domainImage/red-flag.png'; }}
                          />
                        )}
                        <span>{a.label}</span>
                      </div>
                    ),
                  }))}
                  suffixIcon={accountSwitching ? undefined : <DownOutlined />}
                />
              </div>
            )}
            {safeJsonParse(localStorage.getItem("agency_parent_data")) && (
              <div className="d-flex align-items-center ms-3 ms-lg-4">
                <Tooltip title="Back to clients" placement="left">
                  <span
                    onClick={() => {
                      backToAgency();
                    }}
                    className="btn btn-sm btn-primary fw-bold d-flex align-items-center"
                  >
                    <i className="ki-outline ki-arrow-left fs-3 me-1" />
                    Back to Clients
                  </span>
                </Tooltip>
              </div>
            )}

            {contextValue?.data?.isAdmin == 1 && (
              <div className="d-flex align-items-center ms-3 ms-lg-4">
                <Tooltip title={isAccountManagerSession() ? "Back to my accounts" : "Back to admin"} placement="left">
                  <span
                    onClick={() => {
                      backToAdmin();
                    }}
                    className="btn btn-icon btn-primary btn-outline w-40px h-40px position-relative border-0"
                  >
                    <i className="ki-outline ki-arrow-left fs-1 fadeInLeftInfinite" />
                  </span>
                </Tooltip>
              </div>
            )}

            <div className="d-flex align-items-center ms-3 ms-lg-4">
              <AiPill />
            </div>

            {!isManagerPortal && (
            <div className="d-flex align-items-center ms-3 ms-lg-4">
              <Tooltip title="Recommendations & Alerts" placement="left">
                <Button
                  type="text"
                  shape="circle"
                  aria-label="Recommendations & Alerts"
                  icon={<BellOutlined style={{ fontSize: "16px" }} />}
                  onClick={() => navigate("/recommendation-alerts")}
                  style={{
                    color: "var(--color-text-muted)",
                    width: 36,
                    height: 36,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                />
              </Tooltip>
            </div>

            )}

            {!hideAccountSettings && (
            <div className="d-flex align-items-center ms-3 ms-lg-4">
              {usesEsfAccountPages() ? (
                // Account & settings live on eStore Factory's account page, one tab per row (as on SellerQI).
                <Dropdown
                  trigger={["click"]}
                  placement="bottomRight"
                  menu={{
                    items: ([
                      ["account", "My Profile"],
                      ["amazon", "Amazon Accounts"],
                      ["subscription", "Plans & Billing"],
                      ["support", "Support"],
                    ] as const).map(([tab, label]) => ({
                      key: tab,
                      // Plans & Billing stays on Bid Bison for someone who pays Bid Bison directly.
                      label: usesEsfAccountPage(tab) ? <a href={esfAccountUrl(tab)}>{label}</a> : <Link to="/subscription-plan">{label}</Link>,
                    })),
                  }}
                >
                  <Button
                    type="text"
                    shape="circle"
                    aria-label="Profile & Settings"
                    icon={<UserOutlined style={{ fontSize: "16px" }} />}
                    style={{ color: "var(--color-text-muted)", width: 36, height: 36, display: "flex", alignItems: "center", justifyContent: "center" }}
                  />
                </Dropdown>
              ) : (
              <Tooltip title="Profile & Settings" placement="left">
                <Button
                  type="text"
                  shape="circle"
                  aria-label="Profile & Settings"
                  icon={<UserOutlined style={{ fontSize: "16px" }} />}
                  onClick={() => navigate("/setting")}
                  style={{
                    color: "var(--color-text-muted)",
                    width: 36,
                    height: 36,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                />
              </Tooltip>
              )}
            </div>
            )}

            <div className="d-flex align-items-center ms-3 ms-lg-4">
              <Tooltip
                title={
                  mode === "dark" ? "Switch to light mode" : "Switch to dark mode"
                }
                placement="left"
              >
                <Button
                  type="text"
                  shape="circle"
                  aria-label={
                    mode === "dark"
                      ? "Switch to light mode"
                      : "Switch to dark mode"
                  }
                  icon={
                    mode === "dark" ? (
                      <SunOutlined style={{ fontSize: "16px" }} />
                    ) : (
                      <MoonOutlined style={{ fontSize: "16px" }} />
                    )
                  }
                  onClick={toggleTheme}
                  style={{
                    color: "var(--color-text-muted)",
                    width: 36,
                    height: 36,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                />
              </Tooltip>
            </div>

            {/* Our other apps (SellerQI, Refunzo), the far right of the bar */}
            <div className="d-flex align-items-center ms-3 ms-lg-4">
              <OtherAppsMenu />
            </div>
          </div>
        </div>
      </div>
    </>
  );
};

export default Header;
