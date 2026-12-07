import { ExclamationCircleFilled } from "@ant-design/icons";
import { Alert, Modal, message } from "antd";
import React, { useContext, useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { GlobalContext } from "../../../../commonContext";
import { DisplayNotification, safeJsonParse, urlDecode } from "../../../../config";
import { MakeApiCall } from "../../../../apis/make-api-call";
import NoDataTable from "../../../../component/no-data-table";
import EsfTable from "../../../../component/esf-table";
import SpApiLwaModal from "./sp-api-lwa-modal";
import { rememberAddAccountError } from "../../add-amazon-account/add-account-state";

const SpApi = (props) => {
  const { loading, list, getList, cred, setLoading } = props;
  const location = useLocation();
  const navigate = useNavigate();
  const contextValue = useContext(GlobalContext);
  const [isOpenLwaModal, setIsOpenLwaModal] = useState(false);
  // True while a seller OAuth callback is being processed. Hides the "Connect"
  // button so the user can't start a second seller connection mid-flow.
  const [connecting, setConnecting] = useState(false);

  const GenerateSPRefreshToken = async (data) => {
    try {
      const response = await MakeApiCall(
        `user-credential/generate-refresh-token`,
        "post",
        data,
        true
      );
      if (response?.status) {
        message.destroy();
        message.success(response?.message || "-");
        // If this OAuth was triggered by the add-account flow, redirect back there
        if (sessionStorage.getItem('add_account_oauth_in_progress') === 'sp') {
          sessionStorage.removeItem('add_account_oauth_in_progress');
          localStorage.setItem('add_account_sp_connected', '1');
          navigate('/add-amazon-account', { replace: true });
          return;
        }
        // If this OAuth was triggered by the onboarding flow, redirect back there
        if (sessionStorage.getItem('onboarding_oauth_in_progress') === 'sp') {
          sessionStorage.removeItem('onboarding_oauth_in_progress');
          localStorage.setItem('onboarding_sp_connected', '1');
          navigate('/onboarding-user', { replace: true });
          return;
        }
        // Keep the button hidden until the page reloads below.
        setTimeout(() => {
          window.location.replace("/callbacksp");
        }, 1000);
      } else {
        message.warning(response?.message);
        setConnecting(false);
        // Navigate away so the user is never stuck on the loading screen.
        const dest =
          sessionStorage.getItem('add_account_oauth_in_progress') === 'sp' ? '/add-amazon-account' :
          sessionStorage.getItem('onboarding_oauth_in_progress') === 'sp' ? '/onboarding-user' :
          '/setting?tab=accounts';
        rememberAddAccountError(dest, response?.message);
        sessionStorage.removeItem('add_account_oauth_in_progress');
        sessionStorage.removeItem('onboarding_oauth_in_progress');
        navigate(dest, { replace: true });
      }
    } catch {
      message.destroy();
      DisplayNotification("error", "Error", "Failed to connect the seller account. Please try again.");
      setConnecting(false);
      const dest =
        sessionStorage.getItem('add_account_oauth_in_progress') === 'sp' ? '/add-amazon-account' :
        sessionStorage.getItem('onboarding_oauth_in_progress') === 'sp' ? '/onboarding-user' :
        '/setting?tab=accounts';
      rememberAddAccountError(dest, "Failed to connect the seller account. Please try again.");
      sessionStorage.removeItem('add_account_oauth_in_progress');
      sessionStorage.removeItem('onboarding_oauth_in_progress');
      navigate(dest, { replace: true });
    }
  };

  useEffect(() => {
    if (location.pathname.includes("/callbacksp")) {
      localStorage.setItem("token_type", "");
      if (contextValue?.data?.user_type == 2) {
        if (localStorage.getItem("sub_user_list")) {
          NextApiCall();
        } else {
          setLoading(false);
          DisplayNotification("error", "Error", "User not found");
        }
      } else {
        NextApiCall();
      }
    }
  }, [location.pathname, location.search, contextValue?.data?.selected_sub_user]);

  const NextApiCall = () => {
    if (location?.search) {
      const { selling_partner_id, spapi_oauth_code, state } =
        urlDecode(location);
      const dataView = {
        spapi_oauth_code: spapi_oauth_code,
        selling_partner_id: selling_partner_id,
        seller_name: state?.split("!!")?.[1] || "",
        marketplace_id: state?.split("!!")?.[2] || "",
      };
      setConnecting(true);
      message.destroy();
      message.loading("Loading...");
      GenerateSPRefreshToken(dataView);
    } else {
      getList("SP-API");
    }
  };

  const deleteCredential = (record) => {
    Modal.confirm({
      title: "Remove Seller Account",
      icon: <ExclamationCircleFilled style={{ color: "#E5484D" }} />,
      content: `Are you sure you want to remove this seller account? All scheduled data fetching for this marketplace will be stopped.`,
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
          getList("SP-API");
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
    <div
      className="row mt-0 gy-7 g-xl-7 settings-account-page"
      data-select2-id="select2-data-10-18hq"
    >
      <div className="col-xxl-12" data-select2-id="select2-data-9-e17g">
        <div className="card card-xxl-stretch mb-5 mb-xl-8">
          <div className="card-header border-bottom-dashed">
            <div className="card-title m-0">
              <h3 className="fw-bold m-0 ">Seller Account Details</h3>
            </div>
            <div className="card-toolbar" data-select2-id="select2-data-8-sylk">
              {!connecting && (
                <span
                  onClick={() => {
                    setIsOpenLwaModal(true);
                  }}
                  className="btn btn-warning fs-7 fw-bolder text-dark"
                >
                  <i className="fab fa-amazon text-dark fs-2" /> Connect to Seller Account
                </span>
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
                    // width: d?.title?.length * 13,
                  }))}
                  sticky={{
                    offsetHeader: "10px",
                  }}
                  scroll={{
                    x: "max-content",
                    y: "calc(100vh - 430px)",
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
        message="One Seller account is allowed per marketplace. Connect the Seller and Advertising accounts for the SAME marketplace and seller so your data links correctly. A second account on a marketplace that already has one is not permitted."
        className="mb-5"
      />
      {isOpenLwaModal && (
        <SpApiLwaModal
          cred={cred}
          show={isOpenLwaModal}
          onHide={() => {
            setIsOpenLwaModal(false);
          }}
          connectedList={list}
        />
      )}
    </div>
  );
};

export default SpApi;
