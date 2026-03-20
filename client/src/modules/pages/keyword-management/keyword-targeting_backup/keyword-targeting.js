import React, { useEffect, useState } from "react";
import CampaignList from "./kt-campaign-list/kt-campaign-list";
import SearcTermList from "./search-term-list/searc-term-list";
import AddKeyword from "./add-keyword/add-keyword";
import { MakeApiCall } from "../../../../apis/make-api-call";
import { DisplayNotification } from "../../../../config";
import { Steps } from "antd";

const KeywordTargeting = () => {
  const [enable_page, set_enable_page] = useState(1);
  const [selectedCampaign, setSelectedCampaign] = useState([]);
  const [selectedKeyword, setSelectedKeyword] = useState([]);
  const [selectedAdGroupList, setSelectedAdGroupList] = useState([]);
  const [searchTermList, setSearchTermList] = useState([]);
  const [isCheckAllCampaignList, setIsCheckAllCampaignList] =
    useState("manual_campaign");
  const [campaign_not_used_list, set_campaign_not_used_list] = useState([]);

  useEffect(() => {
    if (enable_page == 2) {
      GetAdGroupList();
    }
  }, [enable_page]);
  const GetAdGroupList = async () => {
    const data = {
      marketplace_id: "ATVPDKIKX0DER",
      listing_type: isCheckAllCampaignList,
      campaign_list:
        isCheckAllCampaignList == "manual_campaign"
          ? selectedCampaign?.map((d) => {
              return {
                campaign_id: d?.selected_campaign_id,
                campaign_type: d?.campaign_type,
              };
            })
          : [],
      campaign_not_used_list: campaign_not_used_list,
    };
    const response = await MakeApiCall(
      `advertising/get-ad-group-list`,
      `post`,
      data,
      true
    );
    if (response?.status) {
      setSelectedAdGroupList(response?.data || []);
    } else {
      DisplayNotification("error", "Error", response?.message);
    }
  };
  return (
    <div className="container-fluid" id="kt_content_container">
      <div
        className="row my-5 mx-0"
        style={{
          border: "1px solid #d8d8d8",
          padding: "14px",
          borderRadius: "7px",
          background: "#fff",
        }}
      >
        <div className="col-12">
          <Steps
            current={enable_page - 1}
            items={[
              {
                title: "Campaign List",
              },
              {
                title: "Search Term List",
              },
              {
                title: "Add Keyword",
              },
            ]}
          />
        </div>
      </div>
      {enable_page == 1 && (
        <CampaignList
          enable_page={enable_page}
          set_enable_page={set_enable_page}
          selectedCampaign={selectedCampaign}
          setSelectedCampaign={setSelectedCampaign}
          isCheckAllCampaignList={isCheckAllCampaignList}
          setIsCheckAllCampaignList={setIsCheckAllCampaignList}
          campaign_not_used_list={campaign_not_used_list}
          set_campaign_not_used_list={set_campaign_not_used_list}
        />
      )}
      {enable_page == 2 && (
        <SearcTermList
          enable_page={enable_page}
          set_enable_page={set_enable_page}
          selectedKeyword={selectedKeyword}
          setSelectedKeyword={setSelectedKeyword}
          selectedCampaign={selectedCampaign}
          selectedAdGroupList={selectedAdGroupList}
          list={searchTermList}
          setList={setSearchTermList}
          isCheckAllCampaignList={isCheckAllCampaignList}
          campaign_not_used_list={campaign_not_used_list}
        />
      )}
      {enable_page == 3 && (
        <AddKeyword
          enable_page={enable_page}
          set_enable_page={set_enable_page}
          selectedKeyword={selectedKeyword}
          setSelectedKeyword={setSelectedKeyword}
          selectedCampaign={selectedCampaign}
          setSelectedCampaign={setSelectedCampaign}
          selectedAdGroupList={selectedAdGroupList}
          setSelectedAdGroupList={setSelectedAdGroupList}
          setSearchTermList={setSearchTermList}
        />
      )}
    </div>
  );
};

export default KeywordTargeting;
