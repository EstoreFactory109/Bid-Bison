import React, { useEffect, useState } from "react";
import { Wrapper } from "./style";
import { Tabs, message } from "antd";
import Profile from "./lib/profile";
import SpApi from "./lib/sp-api";
import AdsApi from "./lib/ads-api";
import SubscriptionPlan from "./lib/subscription-plan";
import { useLocation, useNavigate } from "react-router-dom";
import { MakeApiCall } from "../../../apis/make-api-call";
import { DisplayNotification } from "../../../config";

const Setting = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const [loading, setLoading] = useState(true);
  const [list, setList] = useState([]);
  const [appConfig, setAppConfig] = useState({});
  const [selectedTabs, setSelectedTabs] = useState(
    location?.pathname?.includes("callbacksp")
      ? "2"
      : location?.pathname?.includes("callbackads")
      ? "3"
      : location?.pathname?.includes("subscription-plan")
      ? "4"
      : location?.pathname?.includes("subscription/checkout-success")
      ? "4"
      : "1"
  );

  useEffect(() => {
    setSelectedTabs(
      location?.pathname?.includes("callbacksp")
        ? "2"
        : location?.pathname?.includes("callbackads")
        ? "3"
        : location?.pathname?.includes("subscription-plan")
        ? "4"
        : location?.pathname?.includes("subscription/checkout-success")
        ? "4"
        : // : location?.pathname?.includes("seller-profile")
          // ? "3"
          // : location?.pathname?.includes("reset-password")
          // ? "2"
          "1"
    );
  }, [location]);

  const getList = async (type) => {
    const response = await MakeApiCall(
      `user-credentials?credential_type=${type}`,
      "get",
      null,
      true
    );
    if (response?.status) {
      setList(response?.data?.list);
      setAppConfig(response?.data?.app_config);
      setLoading(false);
      // response?.data?.list?.length > 0 &&
      //   DisplayNotification("success", "Success", response?.message);
    } else {
      setLoading(false);
      DisplayNotification("error", "Error", response?.message);
    }
  };

  // Load app_config (LWA application id, client ids, return URLs) as soon as Settings opens.
  // Without this, cred stays {} until a tab navigates to /callbacksp or /callbackads, so
  // application_id is undefined when opening Connect to Seller Account.
  useEffect(() => {
    getList("SP-API");
    // eslint-disable-next-line react-hooks/exhaustive-deps -- run once on mount; getList is stable enough for this page
  }, []);

  const modules = {
    Profile: <Profile />,
    // "Reset Password": <ResetPassword />,
    // "Seller Profile": <SellerProfile />,
    "Seller Account Details": (
      <SpApi
        loading={loading}
        list={list}
        getList={(type) => {
          setList([]);
          setLoading(true);
          getList(type);
        }}
        setLoading={setLoading}
        cred={appConfig}
      />
    ),
    "Advertising Account Details": (
      <AdsApi
        loading={loading}
        list={list}
        getList={(type) => {
          setList([]);
          setLoading(true);
          getList(type);
        }}
        setLoading={setLoading}
        cred={appConfig}
      />
    ),
    "Subscription Plan": <SubscriptionPlan />,
  };

  const menus = {
    1: "setting",
    // 2: "reset-password",
    // 3: "seller-profile",
    2: "callbacksp",
    3: "callbackads",
    4: "subscription-plan",
  };

  return (
    <Wrapper id="kt_content_container" className="container-fluid">
      <Tabs
        // type="card"
        className=""
        onChange={(e) => {
          setSelectedTabs(e);
          navigate(`/${menus?.[e]}`, { replace: true });
        }}
        activeKey={selectedTabs}
        items={[
          "Profile",
          // "Reset Password",
          // "Seller Profile",
          "Seller Account Details",
          "Advertising Account Details",
          "Subscription Plan",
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
