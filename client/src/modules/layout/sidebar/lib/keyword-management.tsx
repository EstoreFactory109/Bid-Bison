import { Tag } from "antd";
import { GetLinks } from "../../../../core";

export default [
  {
    key: "/ketword-management",
    icon: (
      <span className="menu-icon">
        <i className="ki-outline ki-book fs-1"></i>
      </span>
    ),
    label: "Keyword Management",
    children: [
      {
        key: "/keyword-management/keyword-targeting",
        icon: (
          <span className="menu-bullet">
            <span className="bullet bullet-dot" />
          </span>
        ),
        label: GetLinks(
          "/keyword-management/keyword-targeting",
          <span>
            Keyword Harvesting
            <Tag color="orange" className="ms-2" style={{ lineHeight: "16px", fontSize: 10, padding: "0 5px" }}>
              Beta
            </Tag>
          </span>
        ),
      },
      // {
      //   key: "/keyword-management/keyword",
      //   icon: (
      //     <span className="menu-bullet">
      //       <span className="bullet bullet-dot" />
      //     </span>
      //   ),
      //   label: GetLinks("/keyword-management/keyword", "Keywords"),
      // },
    ],
  },
];
