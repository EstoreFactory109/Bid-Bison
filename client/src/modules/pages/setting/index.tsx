import { useEffect, useState } from "react";
import { Wrapper } from "./style";
import { PageJsWrapper } from "../style";
import { Tabs } from "antd";
import Profile from "./lib/profile";
import SpApi from "./lib/sp-api";
import AdsApi from "./lib/ads-api";
import AmazonAccounts from "./lib/amazon-accounts";
import SubscriptionPlan from "./lib/subscription-plan";
import Support from "./lib/support";
import { useLocation, useNavigate } from "react-router-dom";
import { MakeApiCall } from "../../../apis/make-api-call";
import { DisplayNotification } from "../../../config";

const Setting = () => {
  const navigate = useNavigate();
  const location = useLocation();

  const [spLoading, setSpLoading] = useState(true);
  const [spList, setSpList] = useState([]);

  const [adLoading, setAdLoading] = useState(true);
  const [adList, setAdList] = useState([]);

  const [appConfig, setAppConfig] = useState({});

  const resolveTab = (pathname: string, search: string = "") =>
    pathname.includes("callbacksp") || pathname.includes("callbackads")
      ? "2"
      : search.includes("tab=accounts")
      ? "2"
      : pathname.includes("subscription-plan") || pathname.includes("subscription/checkout-success")
      ? "3"
      : pathname.includes("support")
      ? "4"
      : "1";

  const [selectedTabs, setSelectedTabs] = useState(
    resolveTab(location?.pathname ?? "", location?.search ?? "")
  );

  useEffect(() => {
    setSelectedTabs(resolveTab(location?.pathname ?? "", location?.search ?? ""));
  }, [location.pathname, location.search]);

  const getList = async (type: string) => {
    const isAds = type === "Advertising-API";
    const response = await MakeApiCall(
      `user-credentials?credential_type=${type}&with_sync=1`,
      "get",
      null,
      true
    );
    if (response?.status) {
      const data = response?.data as { list?: unknown[]; app_config?: unknown };
      if (isAds) {
        setAdList((data?.list as []) ?? []);
        setAdLoading(false);
      } else {
        setSpList((data?.list as []) ?? []);
        setSpLoading(false);
      }
      setAppConfig((data?.app_config as {}) ?? {});
    } else {
      if (isAds) setAdLoading(false);
      else setSpLoading(false);
      DisplayNotification("error", "Error", response?.message);
    }
  };

  useEffect(() => {
    getList("SP-API");
    getList("Advertising-API");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const menus = {
    1: "setting",
    2: "setting?tab=accounts",
    3: "subscription-plan",
    4: "support",
  };

  // Show the Bid Bison loading screen when processing an OAuth callback for the
  // add-account or onboarding flow, so the user never sees the Settings page (with
  // existing connected accounts) while the token exchange is in progress.
  // Only applies to those two flows — the normal Settings OAuth flow keeps its
  // existing behavior (shows tabs + antd loading message).
  const addAccountFlow = sessionStorage.getItem('add_account_oauth_in_progress');
  const onboardingFlow = sessionStorage.getItem('onboarding_oauth_in_progress');
  const isOAuthLoadingScreen =
    (location.pathname.includes('callbackads') &&
      (location.search.includes('code=') || !!localStorage.getItem('adCode')) &&
      (addAccountFlow === 'ads' || onboardingFlow === 'ads')) ||
    (location.pathname.includes('callbacksp') &&
      location.search.includes('spapi_oauth_code=') &&
      (addAccountFlow === 'sp' || onboardingFlow === 'sp'));

  return (
    <Wrapper id="kt_content_container" className="container-fluid">
      {/*
        SpApi and AdsApi are always mounted (hidden) so their OAuth callback
        useEffects fire when the URL contains /callbacksp or /callbackads.
        The actual account management UI lives in AmazonAccounts.
      */}
      <div style={{ display: "none" }}>
        <SpApi
          loading={spLoading}
          list={spList}
          getList={(type: string) => { setSpList([]); setSpLoading(true); getList(type); }}
          setLoading={setSpLoading}
          cred={appConfig}
        />
        <AdsApi
          loading={adLoading}
          list={adList}
          getList={(type: string) => { setAdList([]); setAdLoading(true); getList(type); }}
          setLoading={setAdLoading}
          cred={appConfig}
        />
      </div>

      {isOAuthLoadingScreen ? (
        // Sits inside the app shell, so it centres in the space below the header
        // rather than taking the viewport.
        <PageJsWrapper
          style={{ minHeight: 'calc(100vh - 200px)', flexDirection: 'column', gap: 8 }}
        >
          <svg viewBox="0 0 680 160" preserveAspectRatio="xMidYMid meet" role="img" aria-label="Bid Bison">
            <text x="50%" y="50%" dy=".35em" textAnchor="middle">
              Bid Bison
            </text>
          </svg>
          <span
            style={{ color: 'var(--color-text-muted)', fontSize: 14, textAlign: 'center' }}
          >
            {addAccountFlow === 'ads' || onboardingFlow === 'ads'
              ? 'Connecting your advertising account…'
              : 'Connecting your seller account…'}
          </span>
        </PageJsWrapper>
      ) : (
      <Tabs
        onChange={(e) => {
          setSelectedTabs(e);
          navigate(`/${menus?.[e]}`, { replace: true });
        }}
        activeKey={selectedTabs}
        items={[
          {
            label: "Profile",
            key: "1",
            children: <Profile />,
          },
          {
            label: "Amazon Account Details",
            key: "2",
            children: (
              <AmazonAccounts
                spList={spList}
                adList={adList}
                spLoading={spLoading}
                adLoading={adLoading}
                getList={(type: string) => {
                  if (type === "Advertising-API") { setAdList([]); setAdLoading(true); }
                  else { setSpList([]); setSpLoading(true); }
                  getList(type);
                }}
              />
            ),
          },
          {
            label: "Subscription Plan",
            key: "3",
            children: <SubscriptionPlan />,
          },
          {
            label: "Support",
            key: "4",
            children: <Support />,
          },
        ]}
      />
      )}
    </Wrapper>
  );
};

export default Setting;
