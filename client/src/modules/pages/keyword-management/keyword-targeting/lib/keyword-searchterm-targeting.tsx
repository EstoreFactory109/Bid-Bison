import React from "react";
import HarvestTable from "./harvest-table";

// "Search term as keyword" tab — promote profitable customer search terms into new
// enabled keywords. UI is the shared table (see harvest-table.tsx).
const KeywordSearchTerm = (props) => {
  return <HarvestTable {...props} mode="harvest" />;
};

export default KeywordSearchTerm;
