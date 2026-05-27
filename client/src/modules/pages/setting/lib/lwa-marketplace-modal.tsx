import { Select } from "antd";
import React, { useEffect, useState } from "react";
import { Modal } from "react-bootstrap";
import { DisplayNotification } from "../../../../config";
import { MakeApiCall } from "../../../../apis/make-api-call";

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
              <label className="fw-bold fs-5 mb-1 text-dark">Marketplace</label>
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
              <i className="fab fa-amazon text-dark fs-2" /> Connect to Ads Account
            </button>
          ) : (
            <a
              onClick={() => {
                const clientId = cred?.advertising_client_id;
                const redirectUrl = cred?.advertising_return_url;
                const sellerName =
                  JSON.parse(contextValue?.data?.user_data)?.name || "";
                if (!clientId || !redirectUrl) {
                  DisplayNotification(
                    "error",
                    "Error",
                    "Advertising OAuth configuration is missing."
                  );
                  return;
                }

                const statePayload = {
                  marketplace_id: selectedMarketplace,
                  seller_name: sellerName,
                  ts: Date.now(),
                };
                const encodedState = btoa(
                  unescape(encodeURIComponent(JSON.stringify(statePayload)))
                )
                  .replace(/\+/g, "-")
                  .replace(/\//g, "_")
                  .replace(/=+$/, "");

                const amazonAdsAuthUrl = new URL("https://www.amazon.com/ap/oa");
                amazonAdsAuthUrl.searchParams.append("client_id", clientId);
                amazonAdsAuthUrl.searchParams.append("redirect_uri", redirectUrl);
                amazonAdsAuthUrl.searchParams.append("response_type", "code");
                amazonAdsAuthUrl.searchParams.append(
                  "scope",
                  "advertising::campaign_management"
                );
                amazonAdsAuthUrl.searchParams.append("state", encodedState);
                window.location.href = amazonAdsAuthUrl.toString();
              }}
              className="btn btn-warning fs-7 fw-bolder text-dark"
            >
              <i className="fab fa-amazon text-dark fs-2" /> Connect to Ads Account
            </a>
          )}
        </Modal.Footer>
      </Modal>
    </>
  );
}
