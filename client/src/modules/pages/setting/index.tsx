import { useEffect, useState } from "react";
import { Wrapper } from "./style";
import { Tabs } from "antd";
import Profile from "./lib/profile";
import SpApi from "./lib/sp-api";
import AdsApi from "./lib/ads-api";
import SubscriptionPlan from "./lib/subscription-plan";
import Support from "./lib/support";
import { useLocation, useNavigate } from "react-router-dom";
import { MakeApiCall } from "../../../apis/make-api-call";
import { DisplayNotification } from "../../../config";

const Setting = () => {
  const navigate = useNavigate();
  const location = useLocation();

  // ── Separate state per tab so they never overwrite each other ────────────
  const [spLoading, setSpLoading] = useState(true);
  const [spList, setSpList] = useState([]);

  const [adLoading, setAdLoading] = useState(false);
  const [adList, setAdList] = useState([]);

  // app_config (LWA ids, return URLs) is the same for both tabs
  const [appConfig, setAppConfig] = useState({});

  const resolveTab = (pathname: string) =>
    pathname.includes("callbacksp")
      ? "2"
      : pathname.includes("callbackads")
      ? "3"
      : pathname.includes("subscription-plan") || pathname.includes("subscription/checkout-success")
      ? "4"
      : pathname.includes("support")
      ? "5"
      : "1";

  const [selectedTabs, setSelectedTabs] = useState(resolveTab(location?.pathname ?? ""));

  useEffect(() => {
    setSelectedTabs(resolveTab(location?.pathname ?? ""));
  }, [location]);

  /**
   * Fetch credentials for a specific type and update the matching state only.
   * SP-API  → spList / spLoading
   * Advertising-API → adList / adLoading
   */
  const getList = async (type: string) => {
    const isAds = type === "Advertising-API";
    const response = await MakeApiCall(
      `user-credentials?credential_type=${type}`,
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
      // app_config is shared (same LWA keys regardless of credential type)
      setAppConfig((data?.app_config as {}) ?? {});
    } else {
      if (isAds) setAdLoading(false);
      else setSpLoading(false);
      DisplayNotification("error", "Error", response?.message);
    }
  };

  // Load SP-API list (and app_config) as soon as Settings opens.
  useEffect(() => {
    getList("SP-API");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const modules = {
    Profile: <Profile />,
    "Seller Account Details": (
      <SpApi
        loading={spLoading}
        list={spList}
        getList={(type: string) => {
          setSpList([]);
          setSpLoading(true);
          getList(type);
        }}
        setLoading={setSpLoading}
        cred={appConfig}
      />
    ),
    "Advertising Account Details": (
      <AdsApi
        loading={adLoading}
        list={adList}
        getList={(type: string) => {
          setAdList([]);
          setAdLoading(true);
          getList(type);
        }}
        setLoading={setAdLoading}
        cred={appConfig}
      />
    ),
    "Subscription Plan": <SubscriptionPlan />,
    "Support": <Support />,
  };

  const menus = {
    1: "setting",
    2: "callbacksp",
    3: "callbackads",
    4: "subscription-plan",
    5: "support",
  };

  return (
    <Wrapper id="kt_content_container" className="container-fluid">
      <Tabs
        className=""
        onChange={(e) => {
          setSelectedTabs(e);
          navigate(`/${menus?.[e]}`, { replace: true });
        }}
        activeKey={selectedTabs}
        items={[
          "Profile",
          "Seller Account Details",
          "Advertising Account Details",
          "Subscription Plan",
          "Support",
        ].map((_, i) => {
          const id = String(i + 1);
          return {
            label: _,
            key: id,
            children: modules?.[_],
          };
        })}
      />
    </Wrapper>
  );
};

export default Setting;
