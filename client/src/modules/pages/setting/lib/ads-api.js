import { Popconfirm, Table, message } from "antd";
import React, { useContext, useEffect, useState } from "react";
import AdList from "./adList";
import { useLocation, useNavigate } from "react-router-dom";
import {
  DisplayNotification,
  getTableLoading,
  urlDecode,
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
  const [adList, setAdList] = useState();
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
      setAdList(JSON.parse(response?.data));
      setAdListModal(true);
      DisplayNotification("success", "Success", response?.message);
    } else {
      message.destroy();
      DisplayNotification("error", "Error", response?.message);
    }
  };

  const SendClientInvitation = async (data) => {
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
      console.log(contextValue?.data?.selected_sub_user, "-subUserToken");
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
      const decodedState = decodeURIComponent(escape(atob(state)));
      return JSON.parse(decodedState);
    } catch (error) {
      return {};
    }
  };

  const NextApiCallAdList = () => {
    if (location?.search) {
      const { code, marketplace_id, seller_name, state } = urlDecode(location);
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

  const columns = [
    {
      title: "Seller Account Name",

      render: (record) =>
        JSON.parse(record.credential_details)?.seller_name || "-",
    },
    {
      title: "Profile ID",

      render: (record) =>
        JSON.parse(record.credential_details)?.profile_id || "-",
    },
    {
      title: "Client ID",

      render: (record) =>
        JSON.parse(record.credential_details)?.client_id || "-",
    },
    {
      title: "Country Code",

      render: (record) =>
        JSON.parse(record.credential_details)?.country_code || "-",
    },
    {
      title: "Currency Code",

      render: (record) =>
        JSON.parse(record.credential_details)?.currency_code || "-",
    },
    {
      title: "Time Zone",

      render: (record) =>
        JSON.parse(record.credential_details)?.time_zone || "-",
    },
  ];

  return (
    <div className="row mt-0 gy-7 g-xl-7 ">
      <div className="col-xxl-12">
        <div className="card card-xxl-stretch mb-5 mb-xl-8">
          <div className="card-header border-bottom-dashed">

            <div className="card-title m-0">
                <h3 className="fw-bold m-0 ">  Amazon Advertising Credentials List</h3>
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
                <button className="btn btn-icon btn-primary me-2">
                  <i className="ki-outline ki-send fs-2 " />
                </button>
              </Popconfirm>
              <button
                className="btn btn-warning fs-7 fw-bolder text-dark"
                onClick={() => {
                  setIsOpenLwaModal(true);
                }}
              >
                <i className="fab fa-amazon text-dark fs-2" /> Login with Amazon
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
      <div id="amazon-root" />
      {adListModal && (
        <AdList
          show={adListModal}
          data={adList?.map((d, i) => {
            return { ...d, key: i };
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
        />
      )}
    </div>
  );
};

export default AdsApi;
