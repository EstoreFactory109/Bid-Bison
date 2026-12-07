import { ExclamationCircleFilled } from "@ant-design/icons";
import { Alert, Modal, Popconfirm, Table, message } from "antd";
import React, { useContext, useEffect, useRef, useState } from "react";
import AdList from "./adList";
import { useLocation, useNavigate } from "react-router-dom";
import {
  DisplayNotification,
  getTableLoading,
  safeJsonParse,
} from "../../../../config";
import { GlobalContext } from "../../../../commonContext";
import { MakeApiCall } from "../../../../apis/make-api-call";
import NoDataTable from "../../../../component/no-data-table";
import EsfTable from "../../../../component/esf-table";
import LwaMarketplaceModal from "./lwa-marketplace-modal";
import { rememberAddAccountError } from "../../add-amazon-account/add-account-state";
const AdsApi = (props) => {
  const { getList, list, loading, cred, setLoading } = props;
  const contextValue = useContext(GlobalContext);
  const location = useLocation();
  const navigate = useNavigate();
  const [adListModal, setAdListModal] = useState(false);
  const [adList, setAdList] = useState<unknown[]>([]);
  const [isOpenLwaModal, setIsOpenLwaModal] = useState(false);
  // True while an ads OAuth callback is being processed. Combined with the
  // profile-selection modal, this hides the "Connect" button so the user can't
  // start a second ads connection mid-flow (which allowed adding extra accounts).
  const [connecting, setConnecting] = useState(false);
  // Tracks the OAuth authorization code already handled, so the callback is
  // processed exactly once even if the effect re-runs (navigate clears the
  // ?code= param, which re-triggers this effect).
  const processedCodeRef = useRef<string | null>(null);

  // useEffect(() => {
  //   const newAdvClientId = cred?.advertising_client_id;
  //   window.onAmazonLoginReady = function () {
  //     window.amazon.Login.setClientId(
  //     newAdvClientId
  //     );
  //   };
  //   let a = document.createElement("script");
  //   a.type = "text/javascript";
  //   a.async = true;
  //   a.id = "amazon-login-sdk";
  //   a.src = "https://assets.loginwithamazon.com/sdk/na/login1.js";
  //   const getRoot = document.getElementById("amazon-root");
  //   getRoot.appendChild(a);

  //   return () => {};
  // }, []);

  const GenerateAdRefreshToekn = async (data) => {
    try {
      const response = await MakeApiCall(
        `user-credential/generate-refresh-ad-token`,
        "post",
        data,
        true
      );
      if (response?.status) {
        localStorage.removeItem("adCode");
        // response.data is the full backend body: { success, message, data: profiles[] }
        const profiles = (response?.data as { data?: unknown[] })?.data ?? [];
        // If this OAuth was triggered by the add-account flow, redirect back there
        if (sessionStorage.getItem('add_account_oauth_in_progress') === 'ads') {
          sessionStorage.removeItem('add_account_oauth_in_progress');
          localStorage.setItem('add_account_ads_connected', '1');
          localStorage.setItem('add_account_profiles', JSON.stringify(profiles));
          navigate('/add-amazon-account', { replace: true });
          return;
        }
        // If this OAuth was triggered by the onboarding flow, redirect back there
        if (sessionStorage.getItem('onboarding_oauth_in_progress') === 'ads') {
          sessionStorage.removeItem('onboarding_oauth_in_progress');
          localStorage.setItem('onboarding_ads_connected', '1');
          localStorage.setItem('onboarding_profiles', JSON.stringify(profiles));
          navigate('/onboarding-user', { replace: true });
          return;
        }
        setAdList(profiles);
        setAdListModal(true);
        DisplayNotification("success", "Success", (response?.data as { message?: string })?.message);
      } else {
        DisplayNotification("error", "Error", response?.message);
        // Navigate away so the user is never stuck on the loading screen.
        // Go back to wherever the OAuth was initiated from.
        localStorage.removeItem("adCode");
        const dest =
          sessionStorage.getItem('add_account_oauth_in_progress') === 'ads' ? '/add-amazon-account' :
          sessionStorage.getItem('onboarding_oauth_in_progress') === 'ads' ? '/onboarding-user' :
          '/setting?tab=accounts';
        rememberAddAccountError(dest, response?.message);
        sessionStorage.removeItem('add_account_oauth_in_progress');
        sessionStorage.removeItem('onboarding_oauth_in_progress');
        navigate(dest, { replace: true });
      }
    } catch (err) {
      DisplayNotification(
        "error",
        "Error",
        "Failed to connect the advertising account. Please try again."
      );
      // Same navigate-away on network/unexpected error
      localStorage.removeItem("adCode");
      const dest =
        sessionStorage.getItem('add_account_oauth_in_progress') === 'ads' ? '/add-amazon-account' :
        sessionStorage.getItem('onboarding_oauth_in_progress') === 'ads' ? '/onboarding-user' :
        '/setting?tab=accounts';
      rememberAddAccountError(dest, "Failed to connect the advertising account. Please try again.");
      sessionStorage.removeItem('add_account_oauth_in_progress');
      sessionStorage.removeItem('onboarding_oauth_in_progress');
      navigate(dest, { replace: true });
    } finally {
      // Always dismiss the blocking spinner, whatever happened above — otherwise
      // the page shows an endless "Loading..." after the OAuth redirect.
      message.destroy();
      setConnecting(false);
    }
  };

  const SendClientInvitation = async () => {
    const response = await MakeApiCall(
      `user/client-invitation-mail/${
        safeJsonParse(contextValue?.data?.user_data)?.id
      }`,
      "get",
      null,
      true
    );
    if (response?.status) {
      message.destroy();
      DisplayNotification("success", "Success", response?.message);
    } else {
      message.destroy();
      DisplayNotification("error", "Error", response?.message);
    }
  };

  useEffect(() => {
    if (location.pathname.includes("/callbackads")) {
      localStorage.setItem("token_type", "");
      if (contextValue?.data?.user_type == 2) {
        if (localStorage.getItem("sub_user_list")) {
          NextApiCallAdList();
        } else {
          setLoading(false);
          DisplayNotification("error", "Error", "User not found");
        }
      } else {
        NextApiCallAdList();
      }
      // return console.log(urlDecode(location), "location");
    }
  }, [location.pathname, location.search]);

  const decodeStatePayload = (state) => {
    if (!state) return {};
    try {
      const normalized = state.replace(/-/g, "+").replace(/_/g, "/");
      const padded =
        normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
      const decodedJson = decodeURIComponent(escape(atob(padded)));
      return JSON.parse(decodedJson);
    } catch (error) {
      return {};
    }
  };

  const NextApiCallAdList = () => {
    if (location?.search) {
      const params = new URLSearchParams(location.search);
      const code = params.get("code");
      const marketplace_id = params.get("marketplace_id");
      const seller_name = params.get("seller_name");
      const state = params.get("state");
      const statePayload = decodeStatePayload(state);
      const resolvedMarketplaceId =
        marketplace_id || statePayload?.marketplace_id || null;
      const resolvedSellerName = seller_name || statePayload?.seller_name || "";
      if (!code) {
        getList("Advertising-API");
        return;
      }
      // Handle each authorization code once. navigate() below strips ?code= and
      // re-triggers this effect; the guard stops a second exchange with a stale code.
      if (processedCodeRef.current === code) {
        return;
      }
      processedCodeRef.current = code;
      setConnecting(true);
      localStorage.setItem("adCode", code);
      message.destroy();
      message.loading("Loading...", 0);
      // replace:true so the code isn't kept in history (no re-trigger on back/refresh)
      navigate(location?.pathname, { replace: true });
      GenerateAdRefreshToekn({
        ad_code: code,
        marketplace_id: resolvedMarketplaceId,
        seller_name: resolvedSellerName,
      });
    } else {
      getList("Advertising-API");
    }
  };

  const deleteCredential = (record) => {
    Modal.confirm({
      title: "Remove Advertising Account",
      icon: <ExclamationCircleFilled style={{ color: "#E5484D" }} />,
      content: `Are you sure you want to remove this advertising account? All scheduled data fetching for this profile will be stopped.`,
      okText: "Remove",
      okButtonProps: { danger: true },
      cancelText: "Cancel",
      centered: true,
      onOk: async () => {
        const response = await MakeApiCall(
          `user-credential/${record.id}`,
          "delete",
          null,
          true
        );
        if (response?.status) {
          message.success("Account removed successfully");
          getList("Advertising-API");
        } else {
          message.error(response?.message || "Failed to remove account");
        }
      },
    });
  };

  const columns = [
    {
      title: "Seller Name",
      render: (record) =>
        safeJsonParse(record.credential_details)?.seller_name || "-",
    },
    {
      title: "Region",
      render: (record) => {
        const details = safeJsonParse(record.credential_details);
        return record?.region || details?.region || "-";
      },
    },
    {
      title: "Marketplace",
      render: (record) => record?.marketplace || "-",
    },
    {
      title: "Action",
      width: 80,
      render: (record) => (
        <button
          className="btn btn-sm btn-icon btn-light-danger"
          title="Remove account"
          onClick={() => deleteCredential(record)}
        >
          <i className="ki-outline ki-trash fs-4" />
        </button>
      ),
    },
  ];

  return (
    <div className="row mt-0 gy-7 g-xl-7 settings-account-page">
      <div className="col-xxl-12">
        <div className="card card-xxl-stretch mb-5 mb-xl-8">
          <div className="card-header border-bottom-dashed">

            <div className="card-title m-0">
                <h3 className="fw-bold m-0 ">Advertising Account Details</h3>
              </div>
            <div className="card-toolbar">
              <Popconfirm
                title="Send Invitation ?"
                description="Are you sure to send invitation?"
                onConfirm={() => {
                  message.destroy();
                  message.loading("Sending...", 0);
                  SendClientInvitation();
                }}
                onCancel={() => {}}
                okText="Yes"
                cancelText="No"
                placement="bottom"
              >
                <button className="btn btn-icon btn-primary me-2 hide-ads-send-btn">
                  <i className="ki-outline ki-send fs-2 " />
                </button>
              </Popconfirm>
              {!(connecting || adListModal) && (
                <button
                  className="btn btn-warning fs-7 fw-bolder text-dark"
                  onClick={() => {
                    setIsOpenLwaModal(true);
                  }}
                >
                  <i className="fab fa-amazon text-dark fs-2" /> Connect to Ads Account
                </button>
              )}
            </div>
          </div>
          <div className="card-body py-2">
            <div className="table-responsive">
              {loading ? (
                <NoDataTable columns={columns} type="loading" />
              ) : list?.length > 0 ? (
                <EsfTable
                  columns={columns?.map((d) => ({
                    ...d,
                    width: d?.title?.length * 13,
                  }))}
                  sticky={{
                    offsetHeader: "10px",
                  }}
                  scroll={{
                    x: "max-content",
                    y: "calc(100vh - 200px)",
                  }}
                  fixed="top"
                  dataSource={list}
                  rowKey="key"
                  loading={loading}
                  pagination={false}
                />
              ) : (
                <>
                  <NoDataTable columns={columns} type="no-data" />
                </>
              )}
            </div>
          </div>
        </div>
      </div>
      <Alert
        type="warning"
        showIcon
        message="One Advertising profile is allowed per marketplace. Connect the Advertising account for the SAME marketplace and seller as your Seller Central account so your data links correctly. A second profile on a marketplace that already has one is not permitted."
        className="mb-5"
      />
      <div id="amazon-root" />
      {adListModal && (
        <AdList
          show={adListModal}
          data={adList?.map((d, i) => {
            return { ...(d as Record<string, unknown>), key: i };
          })}
          advertisingList={list}
          onHide={() => {
            setAdList([]);
            setAdListModal(false);
          }}
          {...props}
        />
      )}
      {isOpenLwaModal && (
        <LwaMarketplaceModal
          show={isOpenLwaModal}
          onHide={() => {
            setIsOpenLwaModal(false);
          }}
          cred={cred}
          contextValue={contextValue}
          connectedList={list}
        />
      )}
    </div>
  );
};

export default AdsApi;
