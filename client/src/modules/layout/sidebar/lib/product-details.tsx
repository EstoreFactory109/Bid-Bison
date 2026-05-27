// import Icons from "../../../../components/icons";
import { GetLinks } from "../../../../core";

export default [
  {
    key: "/product-details",
    icon: (
      <span className="menu-icon">
        <i className="ki-outline ki-cube-2  fs-1"></i>
      </span>
    ),
    label: GetLinks("/product-details", "Product Details"),
    admin: true,
  },
];
