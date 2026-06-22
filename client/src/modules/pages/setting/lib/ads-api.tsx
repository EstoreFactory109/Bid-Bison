import { ExclamationCircleFilled } from "@ant-design/icons";
import { Alert, Modal, Popconfirm, Table, message } from "antd";
import React, { useContext, useEffect, useState } from "react";
import AdList from "./adList";
import { useLocation, useNavigate } from "react-router-dom";
import {
  DisplayNotification,
  getTableLoading,
} from "../../../../config";
import { GlobalContext } from "../../../../commonContext";
import { MakeApiCall } from "../../../../apis/make-api-call";
import NoDataTable from "../../../../component/no-data-table";
import EsfTable from "../../../../component/esf-table";
import LwaMarketplaceModal from "./lwa-marketplace-modal";
const AdsApi = (props) => {
  const { getList, list, loading, cred, setLoading } = props;
  const contextValue = useContext(GlobalContext);
  const location = useLocation();
  const navigate = useNavigate();
  const [adListModal, setAdListModal] = useState(false);
  const [adList, setAdList] = useState<unknown[]>([]);
  const [isOpenLwaModal, setIsOpenLwaModal] = useState(false);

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
    const response = await MakeApiCall(
      `user-credential/generate-refresh-ad-token`,
      "post",
      data,
      true
    );
    if (response?.status) {
      message.destroy();
      localStorage.removeItem("adCode");
      // response.data is the full backend body: { success, message, data: profiles[] }
      const profiles = (response?.data as { data?: unknown[] })?.data ?? [];
      setAdList(profiles);
      setAdListModal(true);
      DisplayNotification("success", "Success", (response?.data as { message?: string })?.message);
    } else {
      message.destroy();
      DisplayNotification("error", "Error", response?.message);
    }
  };

  const SendClientInvitation = async () => {
    const response = await MakeApiCall(
      `user/client-invitation-mail/${
        JSON.parse(contextValue?.data?.user_data)?.id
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
  }, [location || contextValue?.data?.selected_sub_user]);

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
      localStorage.setItem("adCode", code);
      navigate(location?.pathname);
      message.destroy();
      message.loading("Loading...", 0);
      GenerateAdRefreshToekn({
        ad_code: localStorage.getItem("adCode"),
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
        JSON.parse(record.credential_details)?.seller_name || "-",
    },
    {
      title: "Region",
      render: (record) => {
        const details = JSON.parse(record.credential_details);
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
              <button
                className="btn btn-warning fs-7 fw-bolder text-dark"
                onClick={() => {
                  setIsOpenLwaModal(true);
                }}
              >
                <i className="fab fa-amazon text-dark fs-2" /> Connect to Ads Account
              </button>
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
        message="One advertising profile is allowed per marketplace. Connecting a second profile to a marketplace that already has one connected is not permitted."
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
