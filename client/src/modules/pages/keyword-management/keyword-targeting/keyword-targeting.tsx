import React, { useContext, useEffect, useState } from "react";
import KeywordSearchTerm from "./lib/keyword-searchterm-targeting";
import NegativeKeywordTargeting from "./lib/negative-keyword-targeting";
import ManageNegatives from "./lib/manage-negatives";
import { GlobalContext } from "../../../../commonContext";
import {
  DisplayNotification,
  GetMarketplaceDropdown,
  getPreferredMarketplaceId,
  GetMarketplaceList,
} from "../../../../config";
import { Select } from "antd";

const KeywordTargeting = (props) => {
  const [mode, setMode] = useState("keyword-targeting");
  const contextValue = useContext(GlobalContext);
  const [loading, setLoading] = useState(true);
  const [selected_marketplace, set_selected_marketplace] = useState(null);
  const [marketplace_list, set_marketplace_list] = useState([]);
  const [currency_list, set_currency_list] = useState({});
  const [selected_currency_sign, set_selected_currency_sign] = useState("");
  const [allowApi, setAllowApi] = useState(false);

  useEffect(() => {
    localStorage.setItem("token_type", "");
    const userDataRaw = localStorage.getItem("user_data");
    const userData = userDataRaw ? JSON.parse(userDataRaw) : null;
    const stripeStatus = userData?.stripe_status;
    const isAllowed =
      stripeStatus === "trialing" ||
      stripeStatus === "active" ||
      stripeStatus === "canceling";

    setAllowApi(isAllowed);
    if (!isAllowed) {
      setLoading(false);
      return; // Do not call any API on this page
    }
    if (isAllowed) {
      if (contextValue?.data?.user_type == 2) {
        if (localStorage.getItem("sub_user_list")) {
          GetMarketplace();
        } else {
          setLoading(false);
          DisplayNotification("error", "Error", "User not found");
        }
      } else {
        GetMarketplace();
      }
    }
  }, [contextValue?.data?.selected_sub_user, (contextValue as any)?.data?.selected_account]);

  const GetMarketplace = async () => {
    const marketplace = await GetMarketplaceDropdown();
    if (marketplace?.marketplace_list?.length > 0) {
      set_marketplace_list(marketplace?.marketplace_list);
      set_selected_marketplace(
        getPreferredMarketplaceId(marketplace?.marketplace_list)
      );
      set_currency_list(marketplace?.currency_list);
      set_selected_currency_sign(
        marketplace?.currency_list[
          getPreferredMarketplaceId(marketplace?.marketplace_list)
        ]
      );
    } else {
      setLoading(false);
    }
  };
  return (
    <div className="container-fluid" id="kt_content_container">
      <div className="row mb-8 px-0 mx-0">
        <div
          className="col-12 col-md-8 px-0 mx-0"
          style={{ borderBottom: "1px solid #E5484D" }}
        >
          <button
            className="btn btn-sm mx-2 px-7 fs-6"
            style={{
              background: "rgba(229, 72, 77, 0.06)",
              borderRadius: " 20px 20px 0px 0px",
              color: "#E5484D",
              borderColor:
                mode === "keyword-targeting"
                  ? "rgba(229, 72, 77, 0.76)"
                  : "rgba(229, 72, 77, 0.12)",
              borderStyle: "solid",
              borderWidth: "1px 1px 0px 1px",
            }}
            onClick={() => {
              setMode("keyword-targeting");
            }}
          >
            Search term as keyword
          </button>
          <button
            className="btn btn-sm mx-2 px-7 fs-6"
            style={{
              background: "rgba(229, 72, 77, 0.06)",
              borderRadius: "20px 20px 0px 0px",
              color: "#E5484D",
              borderColor:
                mode === "negative-keyword-targeting"
                  ? "rgba(229, 72, 77, 0.76)"
                  : "rgba(229, 72, 77, 0.12)",
              borderStyle: "solid",
              borderWidth: "1px 1px 0px 1px",
            }}
            onClick={() => {
              setMode("negative-keyword-targeting");
            }}
          >
            Negative keyword targeting
          </button>
          {/* The two tabs above ADD negatives (they list search-term candidates). This one
              lists the negatives that already exist on Amazon — the only place they can be
              removed. */}
          <button
            className="btn btn-sm mx-2 px-7 fs-6"
            style={{
              background: "rgba(229, 72, 77, 0.06)",
              borderRadius: "20px 20px 0px 0px",
              color: "#E5484D",
              borderColor:
                mode === "manage-negatives"
                  ? "rgba(229, 72, 77, 0.76)"
                  : "rgba(229, 72, 77, 0.12)",
              borderStyle: "solid",
              borderWidth: "1px 1px 0px 1px",
            }}
            onClick={() => {
              setMode("manage-negatives");
            }}
          >
            Manage negatives
          </button>
        </div>
        <div className="col-12 col-md-4 d-flex justify-content-end">
          <div className="position-relative me-2">
            <Select
              className="w-200px"
              size="large"
              placeholder="Select Marketplace"
              options={GetMarketplaceList(marketplace_list)}
              value={selected_marketplace}
              open={false}
              suffixIcon={null}
              style={{ pointerEvents: 'none' }}
            />
          </div>
        </div>
      </div>
      <div className="row">
        {mode === "keyword-targeting" && (
          <KeywordSearchTerm
            loading={loading}
            setLoading={setLoading}
            selected_marketplace={selected_marketplace}
            marketplace_list={marketplace_list}
            set_selected_marketplace={set_selected_marketplace}
            currency={selected_currency_sign}
            {...props}
          />
        )}
      </div>
      <div className="row">
        {mode === "negative-keyword-targeting" && (
          <NegativeKeywordTargeting
            loading={loading}
            setLoading={setLoading}
            selected_marketplace={selected_marketplace}
            marketplace_list={marketplace_list}
            currency={selected_currency_sign}
            {...props}
          />
        )}
      </div>
      <div className="row">
        {mode === "manage-negatives" && (
          <ManageNegatives
            selected_marketplace={selected_marketplace}
            marketplace_list={marketplace_list}
            {...props}
          />
        )}
      </div>
    </div>
  );
};

export default KeywordTargeting;
