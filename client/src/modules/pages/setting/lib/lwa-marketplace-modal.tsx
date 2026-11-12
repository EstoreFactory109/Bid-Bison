import { Select } from "antd";
import React, { useEffect, useState } from "react";
import { Modal } from "react-bootstrap";
import { DisplayNotification, safeJsonParse } from "../../../../config";
import { MakeApiCall } from "../../../../apis/make-api-call";

export default function ({ show, onHide, cred, contextValue, connectedList = [] }) {
  const [loading, setLoading] = useState(true);
  const [list, setList] = useState([]);
  const [selectedMarketplace, setSelectedMarketplace] = useState(null);

  const connectedMarketplaceIds = new Set(
    (connectedList as { marketplace_id?: string }[]).map((c) => c.marketplace_id).filter(Boolean)
  );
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
      const respBody = response?.data as any;
      setList(Array.isArray(respBody) ? respBody : (respBody?.data ?? respBody?.records ?? []));
      setLoading(false);
      // DisplayNotification("success", "Success", response?.message);
    } else {
      setLoading(false);
      DisplayNotification("error", "Error", response?.message);
    }
  };

  return (
    <>
      <Modal
        show={show}
        onHide={onHide}
        size="md"
        centered
        backdrop="static"
        className="ads-connect-modal"
      >
        <Modal.Header closeButton>
          <Modal.Title className="text-dark">Login with amazon</Modal.Title>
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
                options={list?.map((ml) => {
                  const regionOptions = Object.entries(ml?.marketplace_list ?? {})
                    .filter(([id]) => !connectedMarketplaceIds.has(id))
                    .map((d) => ({
                      label: (
                        <>
                          <img
                            src={`/assets/media/domainImage/${d?.[0]}.png`}
                            style={{ height: "20px" }}
                            loading="lazy"
                            className="me-3"
                            onError={(e) => {
                              (e.target as HTMLImageElement).src =
                                "/assets/media/domainImage/red-flag.png";
                            }}
                          />
                          {d?.[1]}
                        </>
                      ),
                      value: d?.[0],
                    }));
                  return regionOptions.length
                    ? { label: <span>{ml?.name}</span>, title: `${ml?.name}`, options: regionOptions }
                    : null;
                }).filter(Boolean)}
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
            className="btn btn-light-danger fs-7"
            onClick={onHide}
          >
            Close
          </button>
          <button
            type="button"
            className="btn btn-warning fs-7 fw-bolder text-dark"
            disabled={!selectedMarketplace || loading}
            onClick={() => {
              if (!selectedMarketplace) return;
              const clientId = cred?.advertising_client_id;
              const redirectUrl = cred?.advertising_return_url;
              const sellerName =
                safeJsonParse(contextValue?.data?.user_data)?.name || "";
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
          >
            <i className="fab fa-amazon text-dark fs-2" /> Connect to Ads Account
          </button>
        </Modal.Footer>
      </Modal>
    </>
  );
}
