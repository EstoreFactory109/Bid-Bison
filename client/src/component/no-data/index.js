import React, { useEffect } from "react";
import { Link } from "react-router-dom";
import { NoDataWrapper } from "./style";

const NoData = (props) => {
  const {
    message,
    showNew = false,
    opacities,
    isLink = false,
    addNewTitle,
    height,
    type,
    customWidth,
    customFontSize,
    ...rest
  } = props;
  const checkHeight = () => {
    return window.innerHeight;
  };
  useEffect(() => {
    window.addEventListener("resize", (e) => {
      checkHeight();
    });
    return () => {
      window.removeEventListener("resize", () => {});
    };
  }, []);

  return type === "new" ? (
    <div
      className
      style={{
        // width: "1250px",
        position: "sticky",
        left: "0px",
        overflow: "hidden",
      }}
    >
      <div style={{ height: height || "400px" }}>
        <div>
          <div
            style={{
              transform: "translate(-50%, -50%)",
              top: "50%",
              left: "50%",
              position: "absolute",
              textAlign: "center",
            }}
          >
            <span>
              <img
                src="/assets/media/no-data-found.png"
                style={{ width: customWidth || "350px" }}
                alt=""
              />
              {/* <img
                src="/assets/media/no-data-found.png"
                style={{ width: "250px" }}
                alt=""
              /> */}
            </span>
            <div
              className="mb-10"
              style={{
                fontSize: customFontSize || "25px",
                color: "rgb(108 111 119)",
                opacity: 1,
                paddingTop: "23px",
                letterSpacing: "-0.36px",
              }}
            >
              No Record Found
            </div>
          </div>
        </div>
      </div>
    </div>
  ) : (
    <NoDataWrapper
      style={{
        ...props.style,
        height: height || `calc(${checkHeight()}px - 180px)`,
      }}
    >
      <div>
        <div
          style={{
            transform: "translate(-50%, -50%)",
            top: "50%",
            left: "50%",
            position: "absolute",
            textAlign: "center",
          }}
        >
          <div
            style={{
              fontSize: "14px",
              color: "#363a3e",
              opacity: "0.51",
              paddingTop: "3px",
              fontWeight: "bold",
              letterSpacing: "-0.36px",
            }}
          >
            {message || "Nothing to see here !"}
          </div>
          {showNew ? (
            <div
              {...rest}
              className="lineHover"
              style={{
                fontSize: "13.5px",
                color: "#ef7db2",
                paddingTop: "3px",
                fontWeight: "normal",
                letterSpacing: "-0.36px",
                display: "flex",
                justifyContent: "center",
                opacity: opacities,
                cursor: "pointer",
              }}
            >
              <span
                style={{
                  color: "#ef7db2",
                  marginRight: "5px",
                  marginBottom: "2px",
                }}
              >
                {addNewTitle || "Add new"}
              </span>
              <span className="pluseIconStyle">+</span>
            </div>
          ) : null}
          {isLink ? (
            <div
              {...rest}
              style={{
                fontSize: "13.5px",
                paddingTop: "3px",
                fontWeight: "normal",
                letterSpacing: "-0.36px",
                display: "flex",
                justifyContent: "center",
              }}
            >
              <Link
                style={{
                  color: "#007bff",
                  cursor: "pointer",
                  marginRight: "15px",
                }}
                target="_blank"
                to={{ pathname: isLink }}
              >
                {addNewTitle || "Add new"}
              </Link>{" "}
              <span
                className="plusButton"
                style={{
                  position: "relative",
                  fontSize: "22.5px",
                  top: "-5px",
                  color: "#007bff",
                  cursor: "default",
                }}
              >
                +
              </span>
            </div>
          ) : null}
        </div>
      </div>
    </NoDataWrapper>
  );
};

export default NoData;
