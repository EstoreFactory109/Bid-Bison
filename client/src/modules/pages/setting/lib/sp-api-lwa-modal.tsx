import { Checkbox, Input, Radio, Select, Upload, message } from "antd";
import React, { useEffect, useState } from "react";
import { Modal } from "react-bootstrap";
import { DisplayNotification } from "../../../../config";
import { MakeApiCall } from "../../../../apis/make-api-call";
import { getUserData } from "../../../../core/auth/tokenStorage";

const SELLER_CENTRAL_URLS = {
  // North America
  'A2Q3Y263D00KWC': 'https://sellercentral.amazon.com.br',    // Brazil
  'A2EUQ1WTGCTBG2': 'https://sellercentral.amazon.ca',        // Canada
  'A1AM78C64UM0Y8': 'https://sellercentral.amazon.com.mx',    // Mexico
  'ATVPDKIKX0DER':  'https://sellercentral.amazon.com',       // USA
  // Europe
  'A2VIGQ35RCS4UG': 'https://sellercentral.amazon.ae',        // UAE
  'A1PA6795UKMFR9': 'https://sellercentral-europe.amazon.com',// Germany
  'A1RKKUPIHCS9HS': 'https://sellercentral-europe.amazon.com',// Spain
  'A13V1IB3VIYZZH': 'https://sellercentral-europe.amazon.com',// France
  'AMEN7PMS3EDWL':  'https://sellercentral-europe.amazon.com',// Belgium
  'A1F83G8C2ARO7P': 'https://sellercentral-europe.amazon.com',// UK
  'A21TJRUUN4KGV':  'https://sellercentral.amazon.in',        // India
  'APJ6JRA9NG5V4':  'https://sellercentral-europe.amazon.com',// Italy
  'A1805IZSGTT6HS': 'https://sellercentral.amazon.nl',        // Netherlands
  'A2NODRKZP88ZB9': 'https://sellercentral.amazon.se',        // Sweden
  'AE08WJ6YKNBMC':  'https://sellercentral-europe.amazon.com',// South Africa
  'A1C3SOZRARQ6R3': 'https://sellercentral.amazon.pl',        // Poland
  'ARBP9OOSHTCHU':  'https://sellercentral.amazon.eg',        // Egypt
  'A17E79C6D8DWNP': 'https://sellercentral.amazon.com.sa',    // Saudi Arabia
  'A33AVAJ2PDY3EV': 'https://sellercentral.amazon.com.tr',    // Turkey
  // Far East
  'A19VAU5U5O7RUS': 'https://sellercentral.amazon.sg',        // Singapore
  'A39IBJ37TRP1C6': 'https://sellercentral.amazon.com.au',    // Australia
  'A1VC38T7YXB528': 'https://sellercentral.amazon.co.jp',     // Japan
};

export default function (props) {
  const { show, onHide, cred, connectedList = [] } = props;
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
      //   DisplayNotification("success", "Success", response?.message);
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
        className="seller-connect-modal"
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
              const appId = cred?.lwa_application_id;
              const returnUrl =
                cred?.lwa_return_url ||
                `${import.meta.env.VITE_APP_URL ?? "https://members.bidbison.com"}/callbacksp`;
              if (!appId) {
                DisplayNotification(
                  "error",
                  "Error",
                  "Seller Central application ID is not configured. Set lwa_application_id in app configuration or LWA_APPLICATION_ID for this environment."
                );
                return;
              }
              const sellerCentralBase =
                SELLER_CENTRAL_URLS[selectedMarketplace] ||
                "https://sellercentral.amazon.com";
              const redirectUri = encodeURIComponent(returnUrl);
              const storedUser = getUserData<Record<string, any>>();
              window?.open(
                `${sellerCentralBase}/apps/authorize/consent?application_id=${appId}&state=${
                  storedUser?.email
                }!!${String(storedUser?.name ?? "").replace(
                  /\s/g,
                  ""
                )}!!${selectedMarketplace}&version=beta&redirect_uri=${redirectUri}`
              );
            }}
          >
            <i className="fab fa-amazon text-dark fs-2" /> Connect to Seller Account
          </button>
        </Modal.Footer>
      </Modal>
    </>
  );
}
