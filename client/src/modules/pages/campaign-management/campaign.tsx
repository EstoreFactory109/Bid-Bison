import { Radio } from "antd";
import React, { useState } from "react";
import CampaignList from "./campaign-list/campaign-list";
import CampaignCreation from "./campaign-creation/campaign-creation";
import PortfolioList from "./portfolio/portfolio-list";

export default function (props) {
  const { setSelctedCampaignData } = props;
  // ?create=sp (the "products with no campaign" popup) opens straight on campaign creation.
  const [mode, setMode] = useState(() =>
    new URLSearchParams(window.location.search).get("create") ? "campaign-creation" : "campaign-list"
  );
  // Slot in the tab row that CampaignList portals its action buttons
  // (Filters, Export, Column Config, Sync) into, so they sit beside the tabs.
  const [actionsSlot, setActionsSlot] = useState(null);
  // const handleModeChange = (e) => {
  //   setMode(e.target.value);
  // };

  const [selected_marketplace, set_selected_marketplace] = useState(null);
  const [marketplace_list, set_marketplace_list] = useState([]);
  const [currency_list, set_currency_list] = useState({});
  const [selected_currency_sign, set_selected_currency_sign] = useState("");

  return (
    <div className="container-fluid" id="kt_content_container">
      <div className="row mb-8 px-0 mx-0">
        <div
          className="col-12 px-0 mx-0 d-flex align-items-end justify-content-between flex-wrap"
          style={{ borderBottom: "1px solid #E5484D" }}
        >
          <div className="d-flex align-items-center">
          <button
            className="btn btn-sm mx-2 px-7 fs-6"
            style={{
              background: "rgba(229, 72, 77, 0.06)",
              borderRadius: " 20px 20px 0px 0px",
              color: "#E5484D",
              borderColor:
                mode === "campaign-list"
                  ? "rgba(229, 72, 77, 0.76)"
                  : "rgba(229, 72, 77, 0.12)",
              borderStyle: "solid",
              borderWidth: "1px 1px 0px 1px",
            }}
            onClick={() => {
              setMode("campaign-list");
            }}
          >
            Campaign List
          </button>
          <button
            className="btn btn-sm mx-2 px-7 fs-6"
            style={{
              background: "rgba(229, 72, 77, 0.06)",
              borderRadius: "20px 20px 0px 0px",
              color: "#E5484D",
              borderColor:
                mode === "campaign-creation"
                  ? "rgba(229, 72, 77, 0.76)"
                  : "rgba(229, 72, 77, 0.12)",
              borderStyle: "solid",
              borderWidth: "1px 1px 0px 1px",
            }}
            // style={{
            //   background:
            //     mode === "campaign-creation"
            //       ? "#E5484D"
            //       : "rgb(230 51 42 / 9%)",
            //   color: mode === "campaign-creation" ? "#fff" : "#E5484D",
            //   border: "1px dashed #E5484D59",
            // }}
            onClick={() => {
              setMode("campaign-creation");
            }}
          >
            Campaign Creation
          </button>
          </div>
          {/* Action buttons (Filters, Export, Column Config, Sync) render here
              via portal from CampaignList when in campaign-list mode. */}
          <div
            ref={setActionsSlot}
            className="d-flex align-items-center flex-wrap pb-2 pe-2"
          />
          {/* <button
            className="btn btn-sm mx-2 px-7 fs-6"
            style={{
              background: "rgba(229, 72, 77, 0.06)",
              borderRadius: "20px 20px 0px 0px",
              color: "#E5484D",
              borderColor:
                mode === "portfolio" ? "rgba(229, 72, 77, 0.76)" : "rgba(229, 72, 77, 0.12)",
              borderStyle: "solid",
              borderWidth: "1px 1px 0px 1px",
            }}
            // style={{
            //   background:
            //     mode === "portfolio"
            //       ? "#E5484D"
            //       : "rgb(230 51 42 / 9%)",
            //   color: mode === "portfolio" ? "#fff" : "#E5484D",
            //   border: "1px dashed #E5484D59",
            // }}
            onClick={() => {
              setMode("portfolio");
            }}
          >
            Portfolio
          </button> */}
          {/* <Radio.Group
            onChange={handleModeChange}
            value={mode}
            style={{
              marginBottom: 8,
            }}
          >
            <Radio.Button value="campaign-list">Campaign List</Radio.Button>
            <Radio.Button value="campaign-creation">
              Campaign Creation
            </Radio.Button>
          </Radio.Group> */}
        </div>
      </div>
      <div className="row">
        {mode === "campaign-list" && (
          <CampaignList
            selected_marketplace={selected_marketplace}
            set_selected_marketplace={set_selected_marketplace}
            marketplace_list={marketplace_list}
            set_marketplace_list={set_marketplace_list}
            currency_list={currency_list}
            set_currency_list={set_currency_list}
            selected_currency_sign={selected_currency_sign}
            set_selected_currency_sign={set_selected_currency_sign}
            setSelctedCampaignData={setSelctedCampaignData}
            actionsSlot={actionsSlot}
            {...props}
          />
        )}
      </div>
      <div>
        {mode === "campaign-creation" && (
          <CampaignCreation
            selected_marketplace={selected_marketplace}
            selected_currency_sign={selected_currency_sign}
            setMode={setMode}
          />
        )}
      </div>
      {/* <div>{mode === "portfolio" && <PortfolioList setMode={setMode} />}</div> */}
    </div>
  );
}
