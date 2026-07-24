import React from "react";
import HarvestTable from "./harvest-table";

// "Negative keyword targeting" tab — block wasteful customer search terms as negative
// keywords. UI is the shared table (see harvest-table.tsx).
const NegativeKeywordTargeting = (props) => {
  return <HarvestTable {...props} mode="negative" />;
};

export default NegativeKeywordTargeting;
