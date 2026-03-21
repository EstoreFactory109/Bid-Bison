import { Checkbox, Input, Radio, Select, Upload, message } from "antd";
import React, { useEffect, useState } from "react";
import { Modal } from "react-bootstrap";
import { DisplayNotification } from "../../../../config";
import { MakeApiCall } from "../../../../apis/make-api-call";

const MARKETPLACE_SDK_REGION = {
  // North America → na
  'A2Q3Y263D00KWC': 'na', // Brazil
  'A2EUQ1WTGCTBG2': 'na', // Canada
  'A1AM78C64UM0Y8': 'na', // Mexico
  'ATVPDKIKX0DER':  'na', // USA
  // Europe → eu
  'A2VIGQ35RCS4UG': 'eu', // UAE
  'A1PA6795UKMFR9': 'eu', // Germany
  'A1RKKUPIHCS9HS': 'eu', // Spain
  'A13V1IB3VIYZZH': 'eu', // France
  'AMEN7PMS3EDWL':  'eu', // Belgium
  'A1F83G8C2ARO7P': 'eu', // UK
  'A21TJRUUN4KGV':  'eu', // India
  'APJ6JRA9NG5V4':  'eu', // Italy
  'A1805IZSGTT6HS': 'eu', // Netherlands
  'A2NODRKZP88ZB9': 'eu', // Sweden
  'AE08WJ6YKNBMC':  'eu', // South Africa
  'A1C3SOZRARQ6R3': 'eu', // Poland
  'ARBP9OOSHTCHU':  'eu', // Egypt
  'A17E79C6D8DWNP': 'eu', // Saudi Arabia
  'A33AVAJ2PDY3EV': 'eu', // Turkey
  // Far East → fe
  'A19VAU5U5O7RUS': 'fe', // Singapore
  'A39IBJ37TRP1C6': 'fe', // Australia
  'A1VC38T7YXB528': 'fe', // Japan
};

export default function ({ show, onHide, cred, contextValue }) {
  const [loading, setLoading] = useState(true);
  const [list, setList] = useState([]);
  const [selectedMarketplace, setSelectedMarketplace] = useState(null);
  useEffect(() => {
    GetMarketplaceIds();
  }, []);

  const GetMarketplaceIds = async () => {
    const response = await MakeApiCall(
      `marketplaces/get-marketplace-by-region`,
      "get",
      null,
      true
    );
    if (response?.status) {
      setList(response?.data);
      setLoading(false);
      // DisplayNotification("success", "Success", response?.message);
    } else {
      setLoading(false);
      DisplayNotification("error", "Error", response?.message);
    }
  };

  return (
    <>
      <Modal show={show} onHide={onHide} size="md" centered backdrop="static">
        <Modal.Header closeButton>
          <Modal.Title>Login with amazon</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          <div className="row">
            <div className="col-12 col-md-8">
              <label className="fw-bold fs-5 mb-1">Marketplace</label>
              <Select
                style={{ width: "100%" }}
                size="large"
                placeholder="Select Marketplace"
                allowClear
                options={list?.map((ml, i) => {
                  return {
                    label: <span>{ml?.name}</span>,
                    title: `${ml?.name}`,
                    options: Object.entries(ml?.marketplace_list)?.map((d) => {
                      return {
                        label: (
                          <>
                            <img
                              src={`/assets/media/domainImage/${d?.[0]}.png`}
                              style={{ height: "20px" }}
                              loading="lazy"
                              className="me-3"
                              onError={(e) => {
                                e.target.src =
                                  "/assets/media/domainImage/red-flag.png";
                              }}
                            />
                            {d?.[1]}
                          </>
                        ),
                        value: d?.[0],
                      };
                    }),
                  };
                })}
                value={selectedMarketplace}
                onChange={(e) => {
                  setSelectedMarketplace(e);
                }}
                loading={loading}
                getPopupContainer={(triggerNode) => triggerNode.parentNode}
              />
            </div>
          </div>
        </Modal.Body>
        <Modal.Footer>
          <button
            type="button"
            class="btn btn-light-danger fs-7"
            onClick={onHide}
          >
            Close
          </button>
          {!selectedMarketplace ? (
            <button
              className="btn btn-warning fs-7 fw-bolder text-dark"
              disabled={!selectedMarketplace}
            >
              <i className="fab fa-amazon text-dark fs-2" /> Login with Amazon
            </button>
          ) : (
            <a
              onClick={() => {
                const sdkRegion =
                  MARKETPLACE_SDK_REGION[selectedMarketplace] || "na";
                window.onAmazonLoginReady = function () {
                  window.amazon.Login.setClientId(cred?.advertising_client_id);
                };
                // Remove any previously loaded SDK script to allow region switch
                const existingSdk = document.getElementById("amazon-login-sdk");
                if (existingSdk) existingSdk.remove();
                let a = document.createElement("script");
                a.type = "text/javascript";
                a.async = true;
                a.id = "amazon-login-sdk";
                a.src = `https://assets.loginwithamazon.com/sdk/${sdkRegion}/login1.js`;
                const getRoot = document.getElementById("amazon-root");
                getRoot.appendChild(a);

                setTimeout(() => {
                  let options = {};
                  options.scope = "advertising::campaign_management";
                  options.response_type = "code";
                  window.amazon.Login.authorize(
                    options,
                    `${
                      cred?.advertising_return_url
                    }?marketplace_id=${selectedMarketplace}&seller_name=${
                      JSON.parse(contextValue?.data?.user_data)?.name || ""
                    }`
                  );
                }, 2000);
              }}
              className="btn btn-warning fs-7 fw-bolder text-dark"
            >
              <i className="fab fa-amazon text-dark fs-2" /> Login with Amazon
            </a>
          )}
        </Modal.Footer>
      </Modal>
    </>
  );
}
